import { expect, test } from 'bun:test';
import { expectAsyncReturned, expectReturned, expectRejection } from './helpers/expect-rejection.ts';
import { completeOwnedCleanup } from '../tooling/owned-cleanup-completion.ts';
import { Database } from 'bun:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { canonicalJsonDigest, isPlainRecord } from '../src/contracts/public-ingress.ts';
import { openConfiguredMastraSessionLedger } from '../src/orchestration/persistent-session-handoff.ts';

import { z } from 'zod';
import {
  at,
  entrypoints,
  namespace,
  prepareSession,
  type Session,
  type StateVersion,
} from './helpers/paused-replacement-launcher.ts';
import { record } from './helpers/paused-replacement-fixture.ts';
import { owner, type SessionLedger, type Owner } from './helpers/paused-replacement-owner.ts';

test('launcher module namespaces require callable named exports', async () => {
  const mainUrl = 'data:text/javascript,export const run = async () => undefined';
  const reconcileUrl = 'data:text/javascript,export const runReconcileArtifacts = async () => undefined';
  const invalidUrl = 'data:text/javascript,export const run = "not a launcher"';
  const main = namespace.parse(await import(mainUrl));
  const reconcile = namespace.parse(await import(reconcileUrl));
  const launchers = entrypoints.parse({ main, reconcile });
  expect(main.run).toBe(launchers.run);
  expect(reconcile.runReconcileArtifacts).toBe(launchers.runReconcileArtifacts);
  const invalid: unknown = await import(invalidUrl);
  expect(() => entrypoints.parse({ main: invalid, reconcile })).toThrow('Fixture launchers are unavailable.');
});

test('runtime-code rebind rejects malformed public arguments before reading project state', async () => {
  const { runRuntimeCodeRebind } = await import('../bin/runtime-code-rebind.ts');
  const root = path.join(tmpdir(), 'vida-runtime-code-argument-' + randomUUID());
  await expectRejection(
    runRuntimeCodeRebind(['--kind', 'runtime-code', '--mode', 'inspect', '--project-root', root]),
    'kind, mode, root or repair ID invalid',
  );
  await expectRejection(
    runRuntimeCodeRebind([
      '--kind',
      'runtime-code',
      '--kind',
      'runtime-code',
      '--mode',
      'inspect',
      '--project-root',
      root,
      '--repair-id',
      'argument-check',
    ]),
    'arguments invalid',
  );

  const frontier = [
    '--kind',
    'runtime-code',
    '--basis',
    'initial-source-frontier',
    '--project-root',
    root,
    '--repair-id',
    'argument-check',
  ];

  await expectRejection(
    runRuntimeCodeRebind([...frontier, '--mode', 'refresh']),
    'kind, mode, root or repair ID invalid',
  );
  await expectRejection(
    runRuntimeCodeRebind([...frontier, '--mode', 'apply', '--action-id', 'a'.repeat(64)]),
    'missing or unexpected arguments',
  );
  expect(existsSync(path.join(root, 'agent-runtime.config.v1.yaml'))).toBe(false);
});

type Action = Session['prepared']['issued_actions'][number];

function repairArgs(
  root: string,
  workId: string,
  action: Action,
  kind: string,
  id: string,
  issueId: string,
  timestamp: string,
) {
  return [
    '--kind',
    kind,
    '--project-root',
    root,
    '--repair-id',
    id,
    '--actor',
    'fixture-owner',
    '--timestamp',
    timestamp,
    '--projects',
    'mutation-project',
    '--work-id',
    workId,
    '--attempt',
    '1',
    '--action-id',
    action.request.action_id,
    '--issue-id',
    issueId,
    '--native-handle',
    'fixture-native-session',
  ];
}

async function replace(session: Session, host: Owner, action: Action) {
  const { workId, root, runReconcileArtifacts } = session;
  const { activeLedger, pauseFixtureOwner, readOwnerSnapshot, journalVersion, resume } = host;
  const now = new Date().toISOString();
  pauseFixtureOwner('original');
  const repair = repairArgs(root, workId, action, 'readonly-dispatch', 'fixture-replacement', action.issue_id, now);
  expect((await runReconcileArtifacts(['--mode', 'plan', ...repair])).status).toBe('planned');
  expect((await runReconcileArtifacts(['--mode', 'apply', ...repair.slice(0, 6)])).status).toBe('prepared');

  const switched = activeLedger.activateReadOnlyReplacement(workId, 1, journalVersion(), action.request.action_id);
  expect(at(switched.snapshot.state.items, 1, 'replacement state item').issue_id).toBe(switched.dispatch.issue_id);
  const switchedOwner = readOwnerSnapshot();
  expect(switchedOwner.work.lease).toBeNull();

  const pausedVersion = switched.snapshot.version;

  if (pausedVersion === null) throw new Error('Replacement journal version is missing.');
  const resumed = resume(readOwnerSnapshot(), pausedVersion, switched.snapshot.state.source_scope);
  expect(resumed.status).toBe('resumed');

  return { pausedVersion, issueId: switched.dispatch.issue_id, ticket: resumed.ticket_id };
}

type Replacement = Awaited<ReturnType<typeof replace>>;

async function install(session: Session, host: Owner, { issueId, pausedVersion }: Replacement, action: Action) {
  const {
    root,
    workId,
    canonicalRuntimePaths,
    canonicalRuntimeAccess,
    runtimePath,
    runtimeFile,
    canonicalRuntimeBytes,
    forwardReviewProof,
    wave,
    runReconcileArtifacts,
  } = session;

  const { readOwnerSnapshot, journalVersion } = host;
  // The raw intake listed only bin/run; omitted engine files still bind freshness.

  const canonicalIntake = readOwnerSnapshot().work.artifacts.find((ref) => ref.artifact_id === 'local-session-intake');

  if (canonicalIntake === undefined) throw new Error('Canonical fixture intake is missing.');
  const intakeValue: unknown = JSON.parse(readFileSync(path.join(root, canonicalIntake.path), 'utf8'));

  const runtimePaths = z.object({ runtime_code_paths: z.array(z.string()) }).parse(intakeValue).runtime_code_paths;
  expect(runtimePaths).toEqual(canonicalRuntimePaths);

  const files = (resolve: (relative: string) => string) =>
    runtimePaths.map((relative) => {
      const bytes = readFileSync(resolve(relative));

      return { path: relative, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
    });

  const manifestFiles = () => files((relative) => path.join(root, relative));
  const parentManifest = { schema: 'VidaAgentPreparedPayload/v1', files: manifestFiles() };
  writeFileSync(runtimeFile, canonicalRuntimeBytes);
  const newBytes = readFileSync(runtimeFile);
  expect(newBytes).toEqual(canonicalRuntimeBytes);
  const successorManifest = { schema: 'VidaAgentPreparedPayload/v1', files: manifestFiles() };

  const canonicalManifestFiles = files((relative) =>
    path.join(canonicalRuntimeAccess.repository_root, relative.slice('vida-agent/'.length)),
  );

  expect(parentManifest.files.map((entry) => entry.path)).toEqual(canonicalRuntimePaths);
  expect(successorManifest.files).toEqual(canonicalManifestFiles);
  const oldRuntimeManifestEntry = parentManifest.files.find((entry) => entry.path === runtimePath);
  const newRuntimeManifestEntry = successorManifest.files.find((entry) => entry.path === runtimePath);
  expect(oldRuntimeManifestEntry).toBeDefined();
  expect(newRuntimeManifestEntry).toBeDefined();
  expect(oldRuntimeManifestEntry?.sha256).not.toBe(newRuntimeManifestEntry?.sha256);
  const forwardId = 'fixture-runtime-code-forward';
  const forwardDir = path.join(root, '.agent', 'cutover', forwardId);
  const manifestSha = (value: typeof parentManifest) => createHash('sha256').update(record(value)).digest('hex');
  const beforeDenied = readOwnerSnapshot();

  await expectRejection(wave(pausedVersion), 'Admitted runtime code changed');
  expect(journalVersion()).toEqual(pausedVersion);
  expect(readOwnerSnapshot().workVersion).toEqual(beforeDenied.workVersion);
  expect(readOwnerSnapshot().ledgerVersion).toEqual(beforeDenied.ledgerVersion);
  mkdirSync(forwardDir, { recursive: true });
  writeFileSync(path.join(forwardDir, 'parent-payload.manifest.v1.json'), record(parentManifest));
  writeFileSync(path.join(forwardDir, 'successor-payload.manifest.v1.json'), record(successorManifest));
  writeFileSync(
    path.join(forwardDir, 'forward-intent.v1.json'),
    record({
      schema: 'VidaForwardUpdateMaintenance/v1',
      operation_id: forwardId,
      old_payload_manifest_sha256: manifestSha(parentManifest),
      new_payload_manifest_sha256: manifestSha(successorManifest),
    }),
  );
  expect(() => forwardReviewProof.verifyForwardReviewSet(root, forwardId, manifestSha(successorManifest), [])).toThrow(
    'forward review set invalid',
  );
  writeFileSync(
    path.join(root, '.agent', 'active-runtime-selector.v1.json'),
    record({
      payload_manifest_sha256: manifestSha(successorManifest),
    }),
  );

  const rebind = [
    ...repairArgs(
      root,
      workId,
      action,
      'runtime-code',
      'fixture-runtime-code-rebind',
      issueId,
      new Date().toISOString(),
    ),
    '--forward-operation-id',
    forwardId,
    '--owner-no-call-ref',
    'fixture-owner-attests-no-native-call',
  ];

  const selectorFile = path.join(root, '.agent', 'active-runtime-selector.v1.json');
  writeFileSync(selectorFile, record({ payload_manifest_sha256: '0'.repeat(64) }));
  await expectRejection(
    runReconcileArtifacts(['--mode', 'inspect', ...rebind]),
    'installed forward lineage or selector differs',
  );
  writeFileSync(selectorFile, record({ payload_manifest_sha256: manifestSha(successorManifest) }));

  return { selectorFile, forwardDir, rebind, newBytes };
}

async function rejectTamper(session: Session, host: Owner, action: Action, apply: string[]) {
  const { root, workId, runReconcileArtifacts } = session;
  const before = host.checkpoint();
  const db = new Database(path.join(root, host.config.control.work_root, 'session-handoff.v1.sqlite'));

  try {
    const key = [workId, action.request.action_id] as const;
    const table = 'agent_host_readonly_dispatch_repair';
    const where = ' WHERE work_id=? AND logical_action_id=?';
    const row = z.object({ payload: z.string(), digest: z.string() });
    const read = () => row.parse(db.query('SELECT payload,digest FROM ' + table + where).get(...key));

    const write = (payload: string, digest: string) => {
      const updated = db.query('UPDATE ' + table + ' SET payload=?,digest=?' + where).run(payload, digest, ...key);
      expect(updated.changes).toBe(1);
      const stored = read();
      expect(stored.payload).toBe(payload);
      expect(stored.digest).toBe(digest);

      return stored;
    };

    const { payload, digest } = read();
    const forged: unknown = JSON.parse(payload);

    if (!isPlainRecord(forged)) throw new Error('Malformed repair payload');
    expect(z.string().parse(forged.prior_issue_id)).not.toBe('forged-prior-issue');
    forged.prior_issue_id = 'forged-prior-issue';
    const { digest: _priorDigest, ...forgedBody } = forged;
    const forgedDigest = canonicalJsonDigest(forgedBody);
    forged.digest = forgedDigest;
    const persisted = write(record(forged), forgedDigest);
    expect(z.object({ prior_issue_id: z.string() }).parse(JSON.parse(persisted.payload)).prior_issue_id).toBe(
      'forged-prior-issue',
    );
    await expectRejection(runReconcileArtifacts(apply), 'current owner, journal or issued replacement differs');
    host.unchanged(before);
    write(payload, digest);
  } finally {
    db.close();
  }
}

async function rebindRuntime(
  session: Session,
  host: Owner,
  replacement: Replacement,
  action: Action,
  simulateCrashAfterResume: boolean,
) {
  const { runReconcileArtifacts, launchers, runtimeFile } = session;
  const { pauseFixtureOwner, readOwnerSnapshot, checkpoint, unchanged, resumeJournal } = host;
  const { selectorFile, forwardDir, rebind, newBytes } = await install(session, host, replacement, action);
  pauseFixtureOwner('after-forward');
  const pausedForInstall = readOwnerSnapshot();
  expect(pausedForInstall.work.execution.status).toBe('suspended');
  expect(pausedForInstall.work.lease).toBeNull();

  const beforePlan = checkpoint();
  const wrongIssue = rebind.map((value, index) => (rebind[index - 1] === '--issue-id' ? 'different-issue' : value));
  await expectRejection(
    runReconcileArtifacts(['--mode', 'plan', ...wrongIssue]),
    'current owner, journal or issued replacement differs',
  );
  expect(
    existsSync(path.join(session.root, '.agent/work/fixture-runtime-code-rebind/runtime-code-rebind-plan.v1.json')),
  ).toBe(false);
  unchanged(beforePlan);
  const plannedCodeRebind = await expectAsyncReturned(() => runReconcileArtifacts(['--mode', 'plan', ...rebind]));
  expect(plannedCodeRebind.status).toBe('planned');

  unchanged(beforePlan, true);
  const apply = ['--mode', 'apply', ...rebind.slice(0, 6)];
  await rejectTamper(session, host, action, apply);
  const beforeDrift = checkpoint();
  writeFileSync(runtimeFile, Buffer.concat([newBytes, Buffer.from('// unplanned drift\n')]));
  await expectRejection(launchers.runReconcileArtifacts(apply), 'runtime-code digests differ from forward manifests');

  unchanged(beforeDrift);
  writeFileSync(runtimeFile, newBytes);

  if (simulateCrashAfterResume)
    expect(resumeJournal(pausedForInstall, replacement.pausedVersion).status).toBe('resumed');
  const rebound = await expectAsyncReturned(() => runReconcileArtifacts(apply));
  expect(rebound.status).toBe('rebound');
  const resumedForRebind = readOwnerSnapshot();
  expect(resumedForRebind.work.execution.status).toBe('active');
  expect(resumedForRebind.work.lease?.ticket_id).not.toBe(replacement.ticket);
  expect(resumedForRebind.ledgerVersion.revision).toBe(pausedForInstall.ledgerVersion.revision + 1);
  expect(rebound.retained_issue_id).toBe(replacement.issueId);

  const beforeReplay = checkpoint();

  const rebindReplay = await expectAsyncReturned(() =>
    runReconcileArtifacts(['--mode', 'resume', ...rebind.slice(0, 6)]),
  );

  expect(rebindReplay.status).toBe('already_rebound');
  expect(rebindReplay.retained_issue_id).toBe(replacement.issueId);

  unchanged(beforeReplay, true);
  expect(
    readOwnerSnapshot()
      .work.lifecycle.references.filter((reference) => reference.kind === 'execution_approval')
      .every((reference) => reference.disposition === 'retired'),
  ).toBe(true);
  rmSync(selectorFile);
  rmSync(forwardDir, { recursive: true });
}

async function retrieve(
  session: Session,
  host: Owner,
  action: Action,
  pausedVersion: StateVersion,
  simulateCrashAfterResume: boolean,
) {
  const { root, workId, wave, run, runPublicCli, continuing, report } = session;
  const { activeLedger, readOwnerSnapshot, config } = host;
  const current = await wave(pausedVersion);
  expect(current.status).toBe('wave_retrieved');
  const replacementDispatch = activeLedger.replacementDispatch(workId, 1, action.request.action_id);

  if (replacementDispatch === null || replacementDispatch === undefined)
    throw new Error('Replacement dispatch is missing.');
  expect(at(current.issued_actions, 0, 'replacement action').issue_id).toBe(replacementDispatch.issue_id);
  expect(current.issued_actions.length).toBe(1);
  const replacementAction = at(current.issued_actions, 0, 'replacement action');
  expect(replacementAction.issue_id).not.toBe(action.issue_id);
  expect(replacementAction.request.stage_id).toBe(action.request.stage_id);
  const activation = replacementAction.instruction_activation;

  if (activation === undefined) throw new Error('Replacement action has no instruction activation.');
  const bindings = replacementAction.instruction_bindings;

  if (bindings === undefined) throw new Error('Replacement action has no instruction bindings.');
  expect(activation.use_id).toContain(replacementAction.issue_id);
  expect(bindings.length).toBeGreaterThan(0);

  const historyPath = path.join(
    root,
    config.research_decision.paths.activation_history,
    workId,
    'instruction-activation-history.jsonl',
  );

  const historyBeforeReplay = readFileSync(historyPath, 'utf8');

  await expectRejection(report(current.state_version, action, 1));
  expect(host.journalVersion()).toEqual(current.state_version);
  const reissued = await wave(current.state_version);
  const retriedAction = at(reissued.issued_actions, 0, 'retried action');
  expect(retriedAction.issue_id).toBe(at(current.issued_actions, 0, 'replacement action').issue_id);
  expect(readFileSync(historyPath, 'utf8')).toBe(historyBeforeReplay);

  const activationIds = historyBeforeReplay
    .trim()
    .split('\n')
    .map((line) => z.object({ use_id: z.string() }).parse(JSON.parse(line)).use_id);

  expect(new Set(activationIds).size).toBe(activationIds.length);
  expect(activationIds.at(-1)).toContain(retriedAction.issue_id);

  const observed = await report(reissued.state_version, retriedAction, 1);
  expect(observed.status).toBe('replacement_observed');

  const next = simulateCrashAfterResume
    ? await expectAsyncReturned(() => run(continuing))
    : expectReturned(() => runPublicCli(continuing));

  expect(next.resume_status).not.toBe('issued_outcome_uncertain');
  expect(readOwnerSnapshot().work.lifecycle.phase).toBe('INTAKE');
}

test.each([false, true])(
  'public launcher replaces paused implementation research after install (crash after lease resume: %s)',
  async (simulateCrashAfterResume: boolean) => {
    const root = mkdtempSync(path.join(tmpdir(), 'vida-replacement-positive-'));
    let ledger: SessionLedger | undefined;
    let testFailure: { value: unknown } | undefined;
    let retainFixtureRoot = false;

    try {
      const session = await prepareSession(root, () => {
        retainFixtureRoot = true;
      });

      const { workId, prepared, report, wave } = session;
      const issued = await wave(prepared.state_version);
      const original = issued.issued_actions;
      expect(original.length).toBe(3);
      const first = await report(issued.state_version, at(original, 0, 'original action'), 0);
      await report(first.state_version, at(original, 2, 'original action'), 2);
      ledger = openConfiguredMastraSessionLedger(root);
      const host = owner(root, workId, ledger);
      const action = at(original, 1, 'original action');
      const replacement = await replace(session, host, action);
      await rebindRuntime(session, host, replacement, action, simulateCrashAfterResume);
      await retrieve(session, host, action, replacement.pausedVersion, simulateCrashAfterResume);
    } catch (error) {
      testFailure = { value: error };
    } finally {
      let closed = false;
      completeOwnedCleanup(
        [
          () => {
            ledger?.close();
            closed = true;
          },
          () => {
            if (closed && testFailure === undefined && !retainFixtureRoot)
              rmSync(root, { recursive: true, force: true });
            else console.error(`Preserved paused replacement fixture root: ${root}`);
          },
        ],
        testFailure === undefined ? undefined : { error: testFailure.value },
      );
    }

    if (testFailure !== undefined) throw testFailure.value;
  },
  180_000,
);
