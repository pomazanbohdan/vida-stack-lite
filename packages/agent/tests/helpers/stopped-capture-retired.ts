import { expectRejection } from './expect-rejection.ts';
import { expect } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { canonicalJson } from '../../src/contracts/canonical-json-core.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { createHistoricalResearchFixture } from './historical-research-fixture.ts';
import { fixture } from './stopped-capture-fixture.ts';
import {
  type LedgerSnapshot,
  currentJournal,
  required,
  at,
  writeJson,
  publicRun,
  completeHost,
  workflowReservation,
  isRetiredTurnArtifact,
} from './stopped-capture-contracts.ts';
import { activeConsumerRoots } from './stopped-capture-custody.ts';
import {
  retireWithEarlierPeers,
  checkHistoricalSource,
  captureAfterRollback,
  retiredCaptureArgs,
  refuseMalformedRetirement,
  checkOverlappingWriter,
  retireUncertainAttempt,
} from './stopped-capture-setup.ts';

function assertMalformedSiblingRefusals(
  f: Pick<Awaited<ReturnType<typeof fixture>>, 'ledger' | 'workspace' | 'identity' | 'ddl'>,
  actionId: string,
  capture: (version: LedgerSnapshot['version'], fault?: () => never) => void,
  message: string,
  kind: 'stopped' | 'retired',
): void {
  const db = f.ledger.sessionProducerBinding().database;
  const journal = currentJournal(f.ledger, f.identity.work_id, 1);

  const readRow = () =>
    required(
      db
        .query<{ revision: number; payload: string; digest: string }, [string, string]>(
          'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=1',
        )
        .get(f.workspace, f.identity.work_id),
      'Original capture Journal row',
    );

  const original = readRow();
  expect({ revision: original.revision, digest: original.digest }).toEqual(journal.version);

  const target = required(
    journal.state.items.find((item) => item.request.action_id === actionId),
    'Original issued capture item',
  );

  expect(target.issue_id).not.toBeNull();
  expect(target.observation).toBeNull();
  expect(target.host_reservation).toBeDefined();
  const research = createHistoricalResearchFixture({ onRoot: (root) => activeConsumerRoots.push(root) });

  const observed = required(
    journal.state.completed
      .flatMap((wave) => wave.items)
      .find((item) => item.observation !== null && item.request.action_id !== actionId),
    'Completed native capture preparation',
  );

  const blank = { request: target.request, issue_id: null, observation: null };
  const distinctBlank = { ...blank, request: observed.request };

  const variants: {
    sibling: LedgerSnapshot['state']['items'][number];
    message: string;
    abortAfterProjection?: boolean;
    moveTargetToCompleted?: boolean;
  }[] = [
    { sibling: target, message },
    { sibling: { ...target, issue_id: null }, message },
    {
      sibling: { ...blank, research_activation: { use: research.activationUse, plan: research.activationPlan } },
      message,
    },
    { sibling: { ...blank, research_normalization: research.plan }, message },
    { sibling: blank, message: 'terminal writer journal transition differs from completed host outcome' },
    { sibling: distinctBlank, message: 'controlled sibling projection rollback', abortAfterProjection: true },
  ];

  if (kind === 'stopped') variants.push({ sibling: { ...observed, issue_id: null }, message });
  else
    variants.push({
      sibling: distinctBlank,
      message: 'controlled sibling projection rollback',
      abortAfterProjection: true,
      moveTargetToCompleted: true,
    });
  const hostRows = () => db.query('SELECT * FROM agent_host_state ORDER BY workspace_id,kind,id').all();

  const beforeHost = hostRows(),
    beforeDdl = f.ddl();

  const replace = db.query(
    'UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=1 AND revision=? AND payload=? AND digest=?',
  );

  for (const variant of variants) {
    const completedWave = at(journal.state.completed, 0, 'Original completed preparation wave');

    const state = variant.moveTargetToCompleted
      ? {
          ...journal.state,
          items: [variant.sibling],
          completed: [
            { ...completedWave, items: [...completedWave.items, target] },
            ...journal.state.completed.slice(1),
          ],
        }
      : { ...journal.state, items: [...journal.state.items, variant.sibling] };

    const corrupted = {
      revision: original.revision + 1,
      payload: canonicalJson(state),
      digest: canonicalJsonDigest(state),
    };

    let replaced = false;
    let primaryFailure: { error: unknown } | undefined;

    try {
      replaced =
        replace.run(
          corrupted.revision,
          corrupted.payload,
          corrupted.digest,
          f.workspace,
          f.identity.work_id,
          original.revision,
          original.payload,
          original.digest,
        ).changes === 1;
      expect(replaced).toBe(true);
      let projectionFaultCalls = 0;

      const fault = variant.abortAfterProjection
        ? () => {
            projectionFaultCalls += 1;
            throw new Error('controlled sibling projection rollback');
          }
        : undefined;

      expect(() => capture({ revision: corrupted.revision, digest: corrupted.digest }, fault)).toThrow(variant.message);
      expect(projectionFaultCalls).toBe(variant.abortAfterProjection ? 1 : 0);
      expect(db.inTransaction).toBe(false);
      expect(hostRows()).toEqual(beforeHost);
      expect(readRow()).toEqual(corrupted);
      expect(f.ddl()).toEqual(beforeDdl);
    } catch (error) {
      primaryFailure = { error };
      throw error;
    } finally {
      completeOwnedCleanup(
        [
          () => {
            if (replaced)
              expect(
                replace.run(
                  original.revision,
                  original.payload,
                  original.digest,
                  f.workspace,
                  f.identity.work_id,
                  corrupted.revision,
                  corrupted.payload,
                  corrupted.digest,
                ).changes,
              ).toBe(1);
            expect(readRow()).toEqual(original);
          },
        ],
        primaryFailure,
      );
    }
  }

  expect(currentJournal(f.ledger, f.identity.work_id, 1)).toEqual(journal);
}

const settleRetired = async () => {
  const f = await fixture({
    earlierDisjointPeers: true,
    readonlyHostPreparation: true,
    unissuedNoEffectPreparation: true,
  });

  let bodyFailure: { error: unknown } | undefined;

  try {
    const { retirement, noEffectAttempt, readonlyPreparation } = retireWithEarlierPeers(f);
    checkHistoricalSource(f);
    const c = captureAfterRollback(f, retirement);
    const requestRef = '.agent/work/stopped/retired-source-capture.json';
    writeJson(f.root, requestRef, { workspace_id: f.workspace, ...c.operation });

    const args = retiredCaptureArgs(f, requestRef);

    const result = await publicRun(args);
    expect(result).toMatchObject({
      schema: 'RetiredSourceCapture/v1',
      status: 'captured_original_partial_source_failure',
      rights_granted: false,
      canonical_acceptance: false,
      runtime_acceptance: false,
    });

    const after = completeHost(f.store.readHostStateSnapshot(f.identity)),
      journal = currentJournal(f.ledger, 'stopped', 1);

    expect(after.work.lease).toBeNull();
    expect(after.work.execution.status).toBe('suspended');
    expect(
      after.work.execution.assignment_attempts.filter(
        (entry) => entry.attempt_id !== retirement.attempt_receipt.attempt.attempt_id,
      ),
    ).toEqual([noEffectAttempt, readonlyPreparation.attempt]);
    expect(
      after.work.execution.assignment_attempts.find(
        (entry) => entry.attempt_id === retirement.attempt_receipt.attempt.attempt_id,
      ),
    ).toMatchObject({
      status: 'completed',
      result: c.operation.observation,
    });
    expect(at(journal.state.items, 0, 'Captured journal item').observation).toEqual(c.operation.observation);
    expect(journal.state.source_scope).toEqual(f.source);
    expect(
      after.ledger.tickets.find(
        (entry) => entry.ticket_id === workflowReservation(f.reservation).receipt.attempt.lease.ticket_id,
      )?.status,
    ).toBe('released');
    const retried = await publicRun(args);
    expect(retried.work_version).toEqual(result.work_version);
    expect(f.store.readHostStateSnapshot(f.identity)).toEqual(after);
    writeJson(f.root, requestRef, {
      workspace_id: f.workspace,
      ...c.operation,
      terminalEvidence: { ...c.operation.terminalEvidence, source_turn_id: 'synthetic-changed-turn' },
    });
    await expectRejection(publicRun(args), 'original thread or interrupted turn differs');
  } catch (error) {
    bodyFailure = { error };
    throw error;
  } finally {
    try {
      await f.close();
    } catch (error) {
      completeOwnedCleanup(
        [
          () => {
            throw error;
          },
        ],
        bodyFailure,
      );
    }
  }
};

const refuseRetired = async () => {
  const f = await fixture();

  try {
    const retirement = await refuseMalformedRetirement(f);
    await checkOverlappingWriter(f, retirement);
  } finally {
    await f.close();
  }
};

const verifyPatch = async () => {
  const f = await fixture();

  try {
    const retirement = retireUncertainAttempt(f);

    const c = f.retiredCaptureInput(retirement),
      before = f.inspect(),
      artifactPath = path.join(f.root, c.operation.nativeTurnEvidenceRef),
      retainedArtifactValue: unknown = JSON.parse(readFileSync(artifactPath, 'utf8')),
      requestRef = '.agent/work/stopped/retired-command-capture.json',
      args = retiredCaptureArgs(f, requestRef);

    const event = {
      type: 'commandExecution',
      id: 'synthetic-command-patch',
      status: 'failed',
      exitCode: 1,
      command: "git apply '.tmp/original.patch'",
      output: { text: '', truncated: false },
    };

    if (!isRetiredTurnArtifact(retainedArtifactValue)) throw new Error('Retained native turn artifact is invalid.');
    const artifact = { schema: 'RetiredSourceTurnRead/v1', data: retainedArtifactValue.data };
    at(artifact.data.turns, 0, 'Retired source turn').items.push(event);
    writeJson(f.root, c.operation.nativeTurnEvidenceRef, artifact);
    writeJson(f.root, requestRef, { workspace_id: f.workspace, ...c.operation });
    await expectRejection(publicRun(args), 'patch outcome is unresolved');
    expect(f.inspect()).toEqual(before);
    mkdirSync(path.join(f.root, '.tmp'), { recursive: true });
    writeFileSync(
      path.join(f.root, '.tmp/original.patch'),
      'diff --git a/AGENT.sidecar.md b/AGENT.sidecar.md\n--- a/AGENT.sidecar.md\n+++ b/AGENT.sidecar.md\n@@ -1 +1 @@\n-old\n+new\n' +
        'diff --git a/outside-source.txt b/outside-source.txt\n--- a/outside-source.txt\n+++ b/outside-source.txt\n@@ -1 +1 @@\n-old\n+new\n',
    );
    event.status = 'completed';
    event.exitCode = 0;
    event.command =
      "git apply --check '.tmp/not-retained.patch'; git apply --exclude='outside-source.txt' '.tmp/original.patch'";

    const standalone = {
      type: 'commandExecution',
      id: 'synthetic-unscoped-write',
      status: 'completed',
      exitCode: 0,
      command: "Path('packages/agent/src/outside.ts').write_text('unexpected')",
      output: { text: '', truncated: false },
    };

    at(artifact.data.turns, 0, 'Retired source turn').items.push(standalone);

    for (const command of [standalone.command, "with Path('docs/outside.md').open('a') as f: f.write('unexpected')"]) {
      standalone.command = command;
      writeJson(f.root, c.operation.nativeTurnEvidenceRef, artifact);
      await expectRejection(publicRun(args), 'outside the original scope');
      expect(f.inspect()).toEqual(before);
    }

    at(artifact.data.turns, 0, 'Retired source turn').items.pop();
    writeJson(f.root, c.operation.nativeTurnEvidenceRef, artifact);
    assertMalformedSiblingRefusals(
      f,
      c.operation.actionId,
      (expectedJournal, fault) => {
        const request = {
          ...c.operation,
          expectedJournal,
          verifyCurrent: c.verifyCurrent,
        };

        if (fault) Object.assign(request, { fault });

        return f.store.captureRetiredSourceObservation(request);
      },
      'retired-source pending issue, protected reservation or scope differs',
      'retired',
    );
    expect(await publicRun(args)).toMatchObject({
      status: 'captured_original_partial_source_failure',
      rights_granted: false,
    });
    expect(
      at(currentJournal(f.ledger, 'stopped', 1).state.items, 0, 'Captured retired journal item').observation
        ?.changed_paths,
    ).toEqual(['AGENT.sidecar.md']);
    expect(completeHost(f.store.readHostStateSnapshot(f.identity)).work.execution.status).toBe('suspended');
  } finally {
    await f.close();
  }
};

const directCapture = async () => {
  const f = await fixture();

  try {
    const c = f.captureInput({ containedReviews: false }),
      beforeJournal = currentJournal(f.ledger, 'stopped', 1);

    expect(Object.hasOwn(c.operation, 'nextWork')).toBe(false);
    expect(Object.hasOwn(c.operation, 'nextLedger')).toBe(false);

    const settled = completeHost(
        f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent }),
      ),
      afterJournal = currentJournal(f.ledger, 'stopped', 1),
      expectedJournal = {
        ...beforeJournal.state,
        items: beforeJournal.state.items.map((item, index) =>
          index === 0 ? { ...item, observation: c.operation.observation } : item,
        ),
      };

    expect(settled.work.lease).toBeNull();
    expect(settled.work.execution.status).toBe('suspended');
    expect(at(settled.work.execution.assignment_attempts, 0, 'Settled attempt')).toMatchObject({
      status: 'completed',
      result: { status: 'reported_failed', changed_paths: ['AGENT.sidecar.md'] },
    });
    expect(
      settled.ledger.tickets.find(
        (entry) => entry.ticket_id === workflowReservation(f.reservation).receipt.attempt.lease.ticket_id,
      )?.status,
    ).toBe('released');
    expect(afterJournal.state).toEqual(expectedJournal);
    expect(afterJournal.state.source_scope).toEqual(f.source);
    expect(f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent })).toEqual(
      settled,
    );
    expect(currentJournal(f.ledger, 'stopped', 1).state).toEqual(afterJournal.state);
  } finally {
    await f.close();
  }
};

export { settleRetired, refuseRetired, verifyPatch, directCapture, assertMalformedSiblingRefusals };
