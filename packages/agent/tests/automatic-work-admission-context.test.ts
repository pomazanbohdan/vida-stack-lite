import { test, expect, afterEach } from 'bun:test';
import {
  withAutomaticWorkAdmissionCase,
  retainPendingAutomaticWorkAdmissionCase,
} from './helpers/automatic-work-admission-fixture.js';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { loadRuntimeConfig, type AgentRuntimeConfig } from '../src/config/runtime-config.ts';
import { inspectHostWorkspaceDatabase } from '../src/host-state.ts';
import type { SessionBridgeObservation } from '../src/orchestration/mastra-session-bridge-contract.ts';
import { MastraSessionLedger } from '../src/orchestration/persistent-session-handoff.ts';
import { stringify as stringifyYaml } from 'yaml';
import { compileDevelopmentWorkflow } from '../src/orchestration/workflow-plan.ts';
import { readAdmittedSessionExecutionContext } from '../src/orchestration/admitted-session-execution.ts';
import {
  requireArrayItem,
  requireWorkspaceRows,
  assertCompleteWorkspaceSnapshot,
  parseAgentRuntimeConfigYaml,
  type PersistedAdmission,
  fixture,
  admitLocalSessionWork,
  requireWorkArtifact,
} from './helpers/automatic-work-absorption-support.ts';
import {
  withProducerBridge,
  producerBindsAdmittedRisk,
  admittedContextRejectsExpiredClaims,
} from './helpers/automatic-work-admission-context-cases.ts';

afterEach(retainPendingAutomaticWorkAdmissionCase);

for (const { risk, riskFlags, expectedRoles } of [
  { risk: 'high', riskFlags: [], expectedRoles: ['security-prewriter', 'source-planner'] },
  { risk: 'high', riskFlags: ['configuration_adoption'], expectedRoles: ['security-prewriter', 'source-planner'] },
  { risk: 'low', riskFlags: ['high'], expectedRoles: ['security-prewriter', 'source-planner'] },
  { risk: 'low', riskFlags: [], expectedRoles: ['source-planner'] },
] as const) {
  test(`producer reopens ${risk}-risk frontier with raw flags ${JSON.stringify(riskFlags)}`, async () => {
    await withAutomaticWorkAdmissionCase(async ({ createFixture }) => {
      const f = createFixture(true, true);
      const input = f.prepare('producer-risk-reopen', 'user:producer-risk-reopen');
      input.selection = { ...input.selection, kind: 'task', intent: 'task_execution', risk_flags: [...riskFlags] };
      input.workItem = {
        ...input.workItem,
        canonical_kind: 'task',
        intent: 'task_execution',
        provider_type: 'Task',
        risk_flags: [...riskFlags],
      };
      input.risk = risk;
      input.route = risk === 'high' ? 'R3' : 'R2';
      input.intakePath = '.agent/work/producer-risk-reopen/raw-intake.json';
      writeFileSync(
        path.join(f.root, input.intakePath),
        JSON.stringify({
          schema: 'VidaLocalSessionIntake/v1',
          work_item: input.workItem,
          native_session_handle: input.nativeSessionHandle,
          scope_path: input.scopePath,
          acceptance_path: input.acceptancePath,
          runtime_code_paths: input.runtimeCodePaths,
          route: input.route,
          risk: input.risk,
          change_kind: input.changeKind,
        }),
      );
      const admitted = admitLocalSessionWork(input);
      expect(admitted.host.work.lifecycle.risk).toBe(risk);
      const ledger = new MastraSessionLedger(f.database, f.store.workspaceId, f.config, f.root, f.store);

      const args = {
        repositoryRoot: f.root,
        config: f.config,
        ledger,
        projectIds: ['sample'],
        selection: input.selection,
        context: input.context,
        workflowId: 'task_execution',
        workspaceId: f.store.workspaceId,
        lifecycleRisk: risk,
      };

      await withProducerBridge(args, async (bridge) => {
        const started = await bridge.start(f.source);
        const journal = ledger.resume(input.context.work_id, 1);

        if (!journal || !started.step_id) throw new Error('Initial producer frontier is missing');
        const issued = ledger.issueWave(input.context.work_id, 1, journal.version);
        const item = requireArrayItem(issued.state.items, 0, 'issued task synthesis');

        if (!item.issue_id) throw new Error('Task synthesis issue is missing');
        expect(issued.state.items).toHaveLength(1);
        expect(item.request.role).toBe('research-synthesizer');
        const summary = 'Retain the protected lifecycle risk and unchanged raw packet flags.';

        const observation: SessionBridgeObservation = {
          schema: 'VidaSessionObservation/v1',
          action_id: item.request.action_id,
          issue_id: item.issue_id,
          agent_id: 'fixture:producer-risk',
          tool_call_ref: 'fixture:producer-risk-synthesis',
          status: 'reported_complete',
          summary,
          output_digest: canonicalJsonDigest(summary),
          evidence_refs: [],
        };

        ledger.report(input.context.work_id, 1, issued.version, observation, f.source);
        const frontier = await bridge.resume(started.step_id, [observation], f.source);
        expect(frontier.requests.map((request) => request.role).sort()).toEqual([...expectedRoles]);
      });
      const { identity } = readAdmittedSessionExecutionContext(f.root, f.store, 'sample', input.context.work_id);
      const before = f.store.readHostStateSnapshot(identity);
      const beforeJournal = ledger.resume(input.context.work_id, 1);
      const beforeIntake = readFileSync(path.join(f.root, input.intakePath));
      await withProducerBridge(args, async (bridge) => {
        const reopened = await bridge.snapshot();
        expect(reopened?.requests.map((request) => request.role).sort()).toEqual([...expectedRoles]);
      });
      expect(f.store.readHostStateSnapshot(identity)).toEqual(before);
      expect(ledger.resume(input.context.work_id, 1)).toEqual(beforeJournal);
      expect(readFileSync(path.join(f.root, input.intakePath))).toEqual(beforeIntake);
      expect(input.workItem.risk_flags).toEqual(riskFlags);
    });
  });
}

test(
  'producer binds original admitted risk and labels before initializing engine storage',
  () => producerBindsAdmittedRisk(),
  { timeout: 30_000 },
);

test('competing base attempt commits before the local Host call and cannot be reused by its loser', () => {
  const f = fixture();

  try {
    const loser = f.prepare('same-work', 'user:same-work');
    const admit = f.store.admitSuccessorWork.bind(f.store);
    let winner: PersistedAdmission | undefined;
    f.store.admitSuccessorWork = (request) => {
      f.store.admitSuccessorWork = admit;
      winner = admitLocalSessionWork({ ...loser, context: { ...loser.context, attempt: 2 } });

      return admit(request);
    };

    expect(() => admitLocalSessionWork(loser)).toThrow(/retry differs/);

    if (!winner) throw new Error('competing admission did not commit its winner');
    const committedRows = requireWorkspaceRows(f.store.readWorkspaceSnapshot());
    expect(committedRows).toHaveLength(1);
    expect(committedRows[0]?.work.execution.run_id).toBe(winner.host.work.execution.run_id);
    expect(requireWorkArtifact(winner.host.work, 'admission-source-snapshot').path).toContain('attempt-2');
    expect(admitLocalSessionWork({ ...loser, context: { ...loser.context, attempt: 2 } })).toEqual(winner);
  } finally {
    f.close();
  }
});

test('data-only admitted context rejects expired tickets, expired claims and absent active claims', () =>
  admittedContextRejectsExpiredClaims());

test('effective artifact producers reject risk omission and unsupported tester or delivery cardinality', () => {
  const f = fixture(),
    file = path.join(f.root, 'agent-runtime.config.v1.yaml'),
    original = readFileSync(file, 'utf8');

  try {
    for (const scenario of ['filtered-tester', 'multiple-testers', 'multiple-deliveries'] as const) {
      const config = parseAgentRuntimeConfigYaml(original),
        workflow = config.workflows.implementation_change;

      if (!workflow) throw new Error('fixture config has no implementation-change workflow');

      const targetKind = scenario === 'multiple-deliveries' ? 'deliver' : 'test',
        targetStage = workflow.stages.find((stage) => stage.kind === targetKind);

      if (!targetStage) throw new Error(`fixture workflow has no ${targetKind} stage`);
      const assignments = [...targetStage.assignments];

      if (scenario === 'filtered-tester') {
        const firstAssignment = assignments[0];

        if (!firstAssignment) throw new Error('fixture stage has no assignment');
        assignments[0] = { ...firstAssignment, risk_flags: ['security'] };
      } else {
        const firstAssignment = assignments[0];

        if (!firstAssignment) throw new Error('fixture stage has no assignment');
        assignments.push({ ...firstAssignment });
      }

      const changedConfig: AgentRuntimeConfig = {
        ...config,
        workflows: {
          ...config.workflows,
          implementation_change: {
            ...workflow,
            stages: workflow.stages.map((stage) => (stage.id === targetStage.id ? { ...stage, assignments } : stage)),
          },
        },
      };

      writeFileSync(file, stringifyYaml(changedConfig));
      expect(() =>
        compileDevelopmentWorkflow(loadRuntimeConfig(f.root), 'default-development', 'implementation_change', []),
      ).toThrow();
    }

    const config = parseAgentRuntimeConfigYaml(original),
      workflow = config.workflows.implementation_change;

    if (!workflow) throw new Error('fixture config has no implementation-change workflow');
    const research = workflow.stages[0];

    if (!research) throw new Error('fixture workflow has no research stage');
    const firstAssignment = research.assignments[0];

    if (!firstAssignment) throw new Error('fixture research stage has no assignment');

    const changedConfig: AgentRuntimeConfig = {
      ...config,
      workflows: {
        ...config.workflows,
        implementation_change: {
          ...workflow,
          stages: workflow.stages.map((stage, index) =>
            index === 0
              ? { ...stage, assignments: [{ ...firstAssignment, risk_flags: ['security'] }, ...stage.assignments] }
              : stage,
          ),
        },
      },
    };

    writeFileSync(file, stringifyYaml(changedConfig));

    const valid = compileDevelopmentWorkflow(
      loadRuntimeConfig(f.root),
      'default-development',
      'implementation_change',
      [],
    );

    const testStage = valid.waves.flat().find((stage) => stage.kind === 'test'),
      deliverStage = valid.waves.flat().find((stage) => stage.kind === 'deliver');

    if (!testStage || !deliverStage) throw new Error('compiled fixture workflow is missing a required stage');
    expect(testStage.assignments.filter((item) => item.role === 'tester')).toHaveLength(1);
    expect(deliverStage.assignments.filter((item) => item.role === 'delivery-agent')).toHaveLength(1);
  } finally {
    f.close();
  }
});

test('workspace projection bounds individual rows and includes its shared ledger only once', () => {
  const f = fixture();

  try {
    for (let index = 0; index < 12; index++) f.admit(f.prepare('parallel-' + index, 'user:parallel'));
    const current = f.store.readWorkspaceSnapshot();
    const rows = requireWorkspaceRows(current);
    assertCompleteWorkspaceSnapshot(current);
    expect(rows).toHaveLength(12);
    expect(rows.every((row) => !Object.hasOwn(row, 'ledger') && !Object.hasOwn(row, 'ledgerVersion'))).toBe(true);

    for (const row of rows) expect(row.workVersion.digest).toBe(canonicalJsonDigest(row.work));
    expect(current.ledger_version.digest).toBe(canonicalJsonDigest(current.ledger));
    const inspected = inspectHostWorkspaceDatabase(f.root, 'fixture.sqlite', f.store.workspaceId);
    expect(inspected.work).toHaveLength(12);
    expect(inspected.ledger_version).toEqual(current.ledger_version);
  } finally {
    f.close();
  }
}, 10000);
