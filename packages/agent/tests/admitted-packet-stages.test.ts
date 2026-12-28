import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadRuntimeConfig, runtimeConfigDigest } from '../src/config/runtime-config.ts';
import { buildAdmittedDevelopmentPacket } from '../src/orchestration/admitted-development-packet.ts';
import { withTempRoot } from './helpers/temp-root.ts';
import { writeLegacyConfigurationFixture } from './helpers/legacy-configuration-fixture.ts';
import {
  config,
  controlledPacketSnapshot,
  packetLedgerSnapshot,
  packetObservation,
  packetSessionRequest,
  requiredValue,
  root,
} from './helpers/admitted-development-packet-snapshot.ts';

test('repeated task summaries preserve order but cannot replace another configured stage', () => {
  withTempRoot('packet-stages-', (repositoryRoot) => {
    const project = requiredValue(config.projects[0], 'fixture project').project_id;
    mkdirSync(path.join(repositoryRoot, 'packages/agent'), { recursive: true });

    const fixture = writeLegacyConfigurationFixture({
      projectRoot: repositoryRoot,
      repository: config.repository.repository_id,
      projectMappings: [project + '=packages/agent'],
    });

    const workflow = requiredValue(fixture.config.workflows.task_execution, 'task workflow');

    const entry = requiredValue(
      workflow.stages.find((stage) => stage.id === workflow.entry_stage),
      'task entry',
    );

    const first = { ...entry, id: 'synthesize_initial' };

    const expanded = {
      ...workflow,
      entry_stage: first.id,
      stages: [
        first,
        ...workflow.stages.map((stage) => (stage === entry ? { ...entry, required_after: [first.id] } : stage)),
      ],
      edges: [[first.id, entry.id], ...workflow.edges],
    };

    writeFileSync(
      fixture.configPath,
      JSON.stringify({ ...fixture.config, workflows: { ...fixture.config.workflows, task_execution: expanded } }),
    );
    const loaded = loadRuntimeConfig(repositoryRoot);
    const input = controlledPacketSnapshot('task_execution', 'medium', runtimeConfigDigest(loaded));
    const { scope, acceptance } = input.host.work.contracts;

    for (const relative of [scope.path, acceptance.path, 'packages/agent/TESTING.md']) {
      const target = path.join(repositoryRoot, relative);
      mkdirSync(path.dirname(target), { recursive: true });
      copyFileSync(path.join(root, relative), target);
    }

    const summaryItem = (stage: string, action: string, summary: string) => {
      const issue = randomUUID();
      const binding = input.host.work.binding;

      return {
        request: packetSessionRequest(
          stage,
          input.selection.intent,
          binding.work_source_revision,
          binding.config_digest,
          action,
        ),
        issue_id: issue,
        observation: packetObservation(issue, action, summary),
      };
    };

    const repeat = summaryItem(entry.id, 'b'.repeat(64), 'Follow-up summary');
    const initial = summaryItem(first.id, 'c'.repeat(64), 'Initial summary');
    const repeated = [...input.ledger.state.completed, { step_id: entry.id, items: [repeat] }];

    const build = (completed: typeof input.ledger.state.completed) =>
      buildAdmittedDevelopmentPacket({
        ...input,
        repositoryRoot,
        config: loaded,
        ledger: packetLedgerSnapshot(input.ledger, { ...input.ledger.state, completed }, 2),
      });

    const packet = build([{ step_id: first.id, items: [initial] }, ...repeated]);
    expect(
      packet.implementation_constraints
        .filter((line) => line.startsWith('Observed task synthesis '))
        .map((line) => line.split(': ').at(-1)),
    ).toEqual(['Initial summary', 'Baseline task synthesis summary for the admitted fixture.', 'Follow-up summary']);
    expect(() => build(repeated)).toThrow(/one current observed summary per configured stage/);
  });
});
