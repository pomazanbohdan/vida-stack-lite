import { expect, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { HostStateStore } from '../../src/host-state.ts';
import { existsSync, linkSync, lstatSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRecovery, type Recovery } from './run-entrypoint-unprepared-recovery-fixture.ts';
import { requireTypedFunction, runSuccessfully } from './run-entrypoint-shared.ts';
import { loadRuntimeConfig } from '../../src/index.ts';
import path from 'node:path';
import { run } from '../../bin/run.ts';
import { inspectLocalSession } from '../../src/orchestration/inspect-local-session.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { requireRecord } from './run-entrypoint-test-support.ts';
import { isPlainRecord, rfc3339TimestampMilliseconds } from '../../src/contracts/public-ingress.ts';
import { isNumberValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';

function recoveryResult<T>(value: T) {
  const record = requireRecord(value, 'unprepared recovery result');

  if (
    (record.status !== 'unprepared_recovery_inspected' && record.status !== 'unprepared_execution_released') ||
    record.rights_granted !== false ||
    record.runtime_acceptance !== false
  )
    throw Error('unprepared recovery result identity is invalid');

  if (record.status === 'unprepared_recovery_inspected') {
    if (record.next_operation !== 'release_unprepared_work' || !isPlainRecord(record.request))
      throw Error('unprepared recovery inspection result is invalid');
  } else {
    const version = <V>(candidate: V): boolean =>
      isPlainRecord(candidate) &&
      isNumberValue(candidate.revision) &&
      Number.isSafeInteger(candidate.revision) &&
      candidate.revision > 0 &&
      isStringValue(candidate.digest) &&
      /^[a-f0-9]{64}$/u.test(candidate.digest);

    if (
      record.next_operation !== null ||
      !isStringValue(record.gap) ||
      !version(record.work_version) ||
      !version(record.ledger_version)
    )
      throw Error('unprepared recovery release result is invalid');
  }

  return record;
}

function inspectArgs(f: Recovery) {
  const base = {
    identity: f.identity,
    attempt: 1,
    baselinePath: 'baseline.yaml',
    decisionPointer: f.input.decisionPointer,
  };

  writeFileSync(path.join(f.root, 'inspect.json'), JSON.stringify(base));

  return [
    '--recover-unprepared-work',
    'true',
    '--mode',
    'inspect',
    '--project-root',
    f.root,
    '--native-session-handle',
    f.input.operatorHandle,
    '--request',
    'inspect.json',
  ];
}

function applyArgs(args: string[]) {
  return args.map((value, index) =>
    args[index - 1] === '--mode' ? 'apply' : args[index - 1] === '--request' ? 'apply.json' : value,
  );
}

function observeInspection(f: Recovery, onInspection: () => void) {
  const originalInspect: unknown = Object.getOwnPropertyDescriptor(
    HostStateStore.prototype,
    'inspectUnpreparedWorkRecovery',
  )?.value;

  requireTypedFunction<HostStateStore['inspectUnpreparedWorkRecovery']>(
    originalInspect,
    'inspectUnpreparedWorkRecovery method is unavailable',
  );

  return spyOn(HostStateStore.prototype, 'inspectUnpreparedWorkRecovery').mockImplementation(function (
    this: HostStateStore,
    ...parameters: Parameters<HostStateStore['inspectUnpreparedWorkRecovery']>
  ) {
    const result = originalInspect.call(this, ...parameters);

    if (this !== f.store && parameters[0].identity.work_id === f.identity.work_id) onInspection();

    return result;
  });
}

function observeClose(f: Recovery, link: () => void) {
  const originalClose: unknown = Object.getOwnPropertyDescriptor(Database.prototype, 'close')?.value;

  requireTypedFunction<Database['close']>(originalClose, 'SQLite close method is unavailable');

  return spyOn(Database.prototype, 'close').mockImplementation(function (
    this: Database,
    ...parameters: Parameters<Database['close']>
  ) {
    const file = path.resolve(this.filename);
    originalClose.call(this, ...parameters);

    if (this !== f.db && file === path.resolve(f.file)) link();
  });
}

function cleanupFor(f: Recovery) {
  const clean = (action: () => void): undefined => {
    try {
      action();

      return undefined;
    } catch (error) {
      f.fail(error);
      throw error;
    }
  };

  return clean;
}

export async function hardLinks() {
  const deadline = performance.now() + 5_000;
  const f = createRecovery(deadline);
  const alias = path.join(f.root, 'host-link-fixture');
  let restoreInspect: (() => void) | undefined;
  let restoreClose: (() => void) | undefined;
  let primaryFailure: { error: unknown } | undefined;
  let hostIdentity: { dev: number; ino: number } | undefined;
  let inspectionCompleted = false;
  let linked = false;

  const requireTime = () => {
    if (performance.now() >= deadline) throw Error('Unprepared recovery Host identity test deadline expired');
  };

  const removeOwnedLink = () => {
    if (!linked) return;
    const current = lstatSync(alias);

    if (!hostIdentity || current.dev !== hostIdentity.dev || current.ino !== hostIdentity.ino)
      throw Error('Unprepared recovery test link identity changed');
    unlinkSync(alias);
    linked = false;
  };

  const clean = cleanupFor(f);

  try {
    requireTime();

    const args = inspectArgs(f);
    requireTime();
    expect(recoveryResult(await run(args)).status).toBe('unprepared_recovery_inspected');
    const before = f.observed();
    const hostBytes = readFileSync(f.file);
    const originalIdentity = lstatSync(f.file);
    hostIdentity = { dev: originalIdentity.dev, ino: originalIdentity.ino };
    expect(originalIdentity.nlink).toBe(1);
    requireTime();
    linkSync(f.file, alias);
    linked = true;
    requireTime();
    await Promise.resolve(expect(run(args)).rejects.toThrow('Unprepared recovery Host path unsafe'));
    removeOwnedLink();
    expect(readFileSync(f.file)).toEqual(hostBytes);
    expect(f.observed()).toEqual(before);
    requireTime();

    const inspectSpy = observeInspection(f, () => {
      inspectionCompleted = true;
    });

    restoreInspect = () => inspectSpy.mockRestore();

    const closeSpy = observeClose(f, () => {
      if (inspectionCompleted && !linked) {
        linkSync(f.file, alias);
        linked = true;
      }
    });

    restoreClose = () => closeSpy.mockRestore();
    requireTime();
    await Promise.resolve(expect(run(args)).rejects.toThrow('Unprepared recovery Host substituted'));
    expect(inspectionCompleted).toBe(true);
    expect(linked).toBe(true);
    const linkedHost = lstatSync(f.file);
    const linkedAlias = lstatSync(alias);
    expect([linkedAlias.dev, linkedAlias.ino, linkedHost.nlink]).toEqual([linkedHost.dev, linkedHost.ino, 2]);
    restoreClose();
    restoreClose = undefined;
    restoreInspect();
    restoreInspect = undefined;
    removeOwnedLink();
    const after = lstatSync(f.file);
    expect([after.dev, after.ino, after.nlink]).toEqual([originalIdentity.dev, originalIdentity.ino, 1]);
    expect(readFileSync(f.file)).toEqual(hostBytes);
    expect(f.observed()).toEqual(before);
    requireTime();
    f.complete();
  } catch (error) {
    primaryFailure = { error };
    f.fail(error);
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => clean(() => restoreClose?.()),
        () => clean(() => restoreInspect?.()),
        () => clean(removeOwnedLink),
        () => clean(requireTime),
        () =>
          clean(() => {
            f.close();
            requireTime();
          }),
      ],
      primaryFailure,
    );
  }
}

type Phase = (name: string) => void;

function diagnose(f: Recovery, phase: Phase) {
  const beforeDiagnosis = f.observed();
  phase('diagnosis-before-observed');

  const diagnosis = inspectLocalSession({
    repositoryRoot: f.root,
    config: f.config,
    projectIds: f.identity.project_ids,
    integrationsDigest: f.identity.integrations_digest,
    workId: f.identity.work_id,
    attempt: 1,
  });

  phase('diagnosis-returned');
  expect(diagnosis).toMatchObject({
    diagnosis: {
      reason: 'preparation_incomplete',
      evidence: {
        journal_version: diagnosis.journal_version,
        work_version: diagnosis.work_version,
        ledger_version: diagnosis.ledger_version,
      },
      advisory_routes: ['recover-unprepared-work'],
      rights_granted: false,
    },
  });
  expect(diagnosis.journal_version).toBeNull();
  expect(diagnosis.work_version).not.toBeNull();
  expect(diagnosis.lease).not.toBeNull();
  const diagnosedState = f.observed();
  expect(diagnosedState).toEqual(beforeDiagnosis);
  phase('diagnosis-complete');
  const baseline = readFileSync(path.join(f.root, 'baseline.yaml'));
  const delivered = baseline.toString('utf8').replace('config_revision: 1', 'config_revision: 2');
  writeFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), delivered);
  expect(loadRuntimeConfig(f.root).config_revision).toBe(2);
  expect(f.config.config_revision).toBe(1);
  const before = diagnosedState;
  const originalWork = before.work[0];
  const originalTicket = before.ledger?.tickets[0];

  if (!originalWork || !originalTicket || !before.ledger || !before.ledger_version)
    throw Error('seeded recovery work or ledger is missing');
  expect(before.work).toHaveLength(1);
  expect(before.ledger.tickets).toHaveLength(1);
  expect(before.ledger.claims).toHaveLength(1);
  expect(
    f.db.query('SELECT COUNT(*) AS count FROM agent_host_maintenance WHERE workspace_id=?').get(f.workspace),
  ).toEqual({ count: 0 });

  const expectedRequest = {
    identity: f.identity,
    attempt: 1,
    operatorHandle: f.input.operatorHandle,
    decisionPointer: f.input.decisionPointer,
    expectedWork: originalWork.version,
    expectedLedger: before.ledger_version,
    expectedMaintenanceGeneration: 0,
    originalWork: originalWork.state,
    originalTicket,
    originalClaims: before.ledger.claims,
  };

  return { before, baseline, delivered, expectedRequest };
}

export async function release(f: Recovery, phase: Phase) {
  phase('fixture-created');
  const { before, baseline, delivered, expectedRequest } = diagnose(f, phase);
  const args = inspectArgs(f);
  const inspectedResult = await runSuccessfully(args);
  phase('public-inspect-returned');
  const inspected = recoveryResult(inspectedResult);
  const inspectedEnvelope = requireRecord(inspected.request, 'unprepared recovery request envelope');

  if (
    inspected.next_operation !== 'release_unprepared_work' ||
    inspected.rights_granted !== false ||
    !isPlainRecord(inspectedEnvelope.request)
  )
    throw Error('unprepared recovery inspection result is invalid');
  const inspectedRequest = inspectedEnvelope.request;
  expect(inspectedRequest).toEqual(expectedRequest);
  expect(f.observed()).toEqual(before);
  phase('inspect-complete');
  const apply = applyArgs(args);
  const applyFile = path.join(f.root, 'apply.json');
  writeFileSync(
    applyFile,
    JSON.stringify({ ...inspectedEnvelope, request: { ...inspectedRequest, originalClaims: {} } }),
  );
  await Promise.resolve(expect(run(apply)).rejects.toThrow('Unprepared recovery retained request shape differs'));
  expect(f.observed()).toEqual(before);
  writeFileSync(applyFile, JSON.stringify(inspectedEnvelope));
  const releasedResult = await runSuccessfully(apply);
  phase('public-apply-returned');
  const released = recoveryResult(releasedResult);

  if (released.status !== 'unprepared_execution_released' || released.rights_granted !== false)
    throw Error('unprepared recovery release result is invalid');
  const after = f.observed();
  const matchingWork = after.work.find((row) => row.identity.work_id === f.identity.work_id);

  if (!matchingWork?.state || !after.ledger) throw Error('released work or ledger is missing');
  const state = matchingWork.state;
  const beforeWork = before.work[0];

  if (!beforeWork) throw Error('before work snapshot is missing');
  expect(state.lease).toBeNull();
  expect(state.execution.status).toBe('suspended');
  expect(state.artifacts).toEqual(beforeWork.state.artifacts);
  expect(state.binding).toEqual(beforeWork.state.binding);
  expect(state.execution.run_id).toBe(beforeWork.state.execution.run_id);
  expect(after.journals).toEqual(before.journals);
  phase('apply-complete');

  const operation = after.ledger.operations.find(
    (item) => item.kind === 'release' && item.ticket_id === expectedRequest.originalTicket.ticket_id,
  );

  if (!operation || !isStringValue(operation.created_at)) throw Error('release operation is missing');
  expect(rfc3339TimestampMilliseconds(operation.created_at)).not.toBeNull();
  const releasedClaims = after.ledger.claims.filter((item) => item.ticket_id === operation.ticket_id);
  expect(releasedClaims.length).toBe(expectedRequest.originalClaims.length);

  for (const claim of releasedClaims) {
    expect(claim.status).toBe('released');
    expect(claim.renewed_at).toBe(operation.created_at);
  }

  f.reopen();
  const retriedResult = await runSuccessfully(apply);
  phase('public-retry-returned');
  const retried = recoveryResult(retriedResult);
  expect(retried.work_version).toEqual(released.work_version);
  expect(retried.ledger_version).toEqual(released.ledger_version);
  expect(f.observed()).toEqual(after);
  phase('retry-complete');
  expect(readFileSync(path.join(f.root, 'baseline.yaml'))).toEqual(baseline);
  expect(readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), 'utf8')).toBe(delivered);
  writeFileSync(
    path.join(f.root, 'changed.json'),
    JSON.stringify({ ...inspectedEnvelope, decisionPointer: 'user:changed' }),
  );
  await Promise.resolve(
    expect(
      run(apply.map((value, index) => (apply[index - 1] === '--request' ? 'changed.json' : value))),
    ).rejects.toThrow(),
  );
  phase('changed-request-rejected');
  expect(f.observed()).toEqual(after);
  phase('changed-request-denied');
}

export async function drift(f: Recovery, fault: 'project' | 'integration' | 'storage') {
  const args = inspectArgs(f);
  const inspected = recoveryResult(await run(args));
  const inspectedEnvelope = requireRecord(inspected.request, 'unprepared recovery request envelope');

  if (!isPlainRecord(inspectedEnvelope.request)) throw Error('unprepared recovery inspection request is invalid');
  const currentRequest = f.store.inspectUnpreparedWorkRecovery(f.input);
  expect(inspectedEnvelope.request).toEqual({ ...currentRequest });
  writeFileSync(path.join(f.root, 'apply.json'), JSON.stringify(inspectedEnvelope));
  const baseline = readFileSync(path.join(f.root, 'baseline.yaml'));
  const current = baseline.toString('utf8').replace('config_revision: 1', 'config_revision: 2');

  const delivered =
    fault === 'project'
      ? current.replaceAll("'project'", "'other'")
      : fault === 'integration'
        ? current.replace('tenant_id: local', 'tenant_id: changed')
        : current.replaceAll('work_root: .agent/work', 'work_root: .agent/other');

  writeFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), delivered);
  expect(loadRuntimeConfig(f.root).config_revision).toBe(2);

  const before = f.observed(),
    engine = readFileSync(f.engineFile);

  expect(() => f.store.releaseUnpreparedWork(f.input, currentRequest)).toThrow();
  expect(f.observed()).toEqual(before);

  const apply = applyArgs(args);
  await Promise.resolve(expect(run(apply)).rejects.toThrow());
  expect(f.observed()).toEqual(before);
  expect(readFileSync(f.engineFile)).toEqual(engine);
  expect(readFileSync(path.join(f.root, 'baseline.yaml'))).toEqual(baseline);
  expect(readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), 'utf8')).toBe(delivered);
  expect(existsSync(path.join(f.root, '.agent/other/session-handoff.v1.sqlite'))).toBe(false);
}
