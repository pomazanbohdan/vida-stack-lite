import { expect, spyOn } from 'bun:test';
import { main } from '../../bin/run.ts';
import assert from 'node:assert/strict';
import { sessionBridgeDatabaseRelativePath } from '../../src/config/project-paths.ts';
import { readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { canonicalJson } from '../../src/contracts/public-ingress.ts';
import { validateLifecycleReferencePreservation } from '../../src/lifecycle/lifecycle-state.ts';
import type { StateVersion } from '../../src/host-state.ts';
import type { FinalAssuranceReport } from '../../src/orchestration/final-assurance.ts';
import { mastraLedgerStatus } from '../../src/orchestration/persistent-session-handoff.ts';
import { finalAssuranceReceiptReferences, prepareFinalAssurance } from '../../src/orchestration/final-assurance.ts';
import { z } from 'zod';
import { expectReturned } from './expect-rejection.ts';
import { nativeDatabaseSnapshotReader } from './native-database-snapshot.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { bundle, currentWork, listed, withRestoration } from './final-assurance-public-fixture.ts';
import { prepareHistory } from './final-assurance-public-history.ts';

const publicRunResultSchema = z
  .object({
    schema: z.literal('VidaAgentRunResult/v1'),
    status: z.enum([
      'assurance_resumed',
      'assurance_wave_issued',
      'assurance_report_retrieved',
      'assurance_reported',
      'delivery',
    ]),
    assurance_status: z.enum(['ready', 'issued_outcome_uncertain', 'blocked', 'reviewed']),
    runtime_acceptance: z.literal('pending_attributable_user_testing'),
    delivery_gap: z.string().nullable(),
    state_version: z.object({ revision: z.number().int(), digest: z.string() }),
    next_actions: z.array(z.unknown()),
    issued_actions: z.array(
      z.object({
        action_id: z.string(),
        issue_id: z.string(),
        perspective: z.enum(['correctness', 'security', 'assurance']),
        packet: z.object({
          packet_id: z.string(),
          role: z.string(),
          generation: z.number(),
          implementation_fingerprint: z.string(),
          scope_id: z.string(),
        }),
      }),
    ),
    delivery_manifest: z.object({ path: z.string() }).passthrough().nullable(),
  })
  .passthrough();

type PublicRunResult = z.infer<typeof publicRunResultSchema>;

const deniedRunResultSchema = z.object({ status: z.literal('blocked') }).passthrough();

// Keep fresh processes for preparation, denial, the first issue and final delivery.
// Intermediate waves still cross the CLI parser, CAS checks and JSON output boundary.
async function advanceAssurance(args: string[]): Promise<PublicRunResult> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const exit: Partial<Pick<NodeJS.Process, 'exitCode'>> = {};

  await main({
    isMain: true,
    args,
    exit,
    io: { log: (line: string) => stdout.push(line), error: (line: string) => stderr.push(line) },
  });
  expect(stderr).toEqual([]);
  expect(exit.exitCode).toBeUndefined();
  expect(stdout).toHaveLength(1);
  const line = listed(stdout, 0);
  expect(line).toBeTypeOf('string');
  const output: unknown = JSON.parse(line);

  return publicRunResultSchema.parse(output);
}

export async function verifyPublicAssurance(fixture: Parameters<typeof prepareHistory>[0]) {
  const { f, id, identity, runId, args, originalVersion, preparationPath, preparation, clear } =
    prepareHistory(fixture);

  const invoke = (args: string[]) =>
    spawnSync(
      process.execPath,
      [
        '--no-env-file',
        '--no-install',
        '--config=' + path.join(bundle, 'bunfig.toml'),
        path.join(bundle, 'bin/run.ts'),
        ...args,
      ],
      { cwd: bundle, encoding: 'utf8', windowsHide: true, timeout: 30000 },
    );

  const publicRun = (args: string[]) => {
    const result = expectReturned(() => invoke(args));
    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBeTypeOf('string');

    if (!isStringValue(result.stdout)) throw new Error('Public run succeeded without string stdout.');
    const output: unknown = JSON.parse(result.stdout);

    return publicRunResultSchema.parse(output);
  };

  const denied = (args: string[]) => {
    const result = invoke(args);
    expect(result.status).toBe(1);
    expect(result.error).toBeUndefined();

    const lines = result.stderr
      .trim()
      .split(/\r?\n/u)
      .filter((line) => line.startsWith('{"schema":"VidaAgentRunResult/v1"'));

    expect(lines).toHaveLength(1);
    const line = lines[0];

    if (line === undefined) throw new Error('Public denial result line is absent.');
    const output: unknown = JSON.parse(line);
    expect(deniedRunResultSchema.parse(output).status).toBe('blocked');
  };

  const withVersion = (version: StateVersion, ...tail: string[]) => [
    ...args,
    ...tail,
    '--expected-revision',
    String(version.revision),
    '--expected-digest',
    version.digest,
  ];

  const sourceFile = path.join(f.root, 'AGENT.sidecar.md'),
    originalSource = readFileSync(sourceFile);

  writeFileSync(sourceFile, 'Synthetic source drift');
  const beforeDriftDenial = f.store.readHostStateSnapshot(identity);
  const beforeDriftAssurance = f.store.readFinalAssurance(identity, 1);
  const nativeRows = nativeDatabaseSnapshotReader(f.database);
  const beforeDriftRows = nativeRows();
  denied(withVersion(originalVersion, '--prepare-assurance', preparation));
  const afterDriftDenial = f.store.readHostStateSnapshot(identity);
  expect(afterDriftDenial).toEqual(beforeDriftDenial);
  expect(f.store.readFinalAssurance(identity, 1)).toEqual(beforeDriftAssurance);
  expect(nativeRows()).toEqual(beforeDriftRows);
  writeFileSync(sourceFile, originalSource);

  const engine = path.join(f.root, sessionBridgeDatabaseRelativePath(f.config));
  const held = engine + '.held';
  const workFiles = () => readdirSync(path.dirname(preparation)).sort();
  const beforeMissingEngine = workFiles();
  renameSync(engine, held);
  withRestoration(
    () => {
      denied(withVersion(originalVersion, '--prepare-assurance', preparation));
      expect(() =>
        prepareFinalAssurance({
          root: f.root,
          config: f.config,
          store: f.store,
          identity,
          journal: f.journal,
          preparationPath,
        }),
      ).toThrow('persisted engine and Journal do not prove the same success');
      expect(workFiles()).toEqual(beforeMissingEngine);
      expect(nativeRows()).toEqual(beforeDriftRows);
      expect(f.store.readFinalAssurance(identity, 1)).toBeNull();
    },
    () => renameSync(held, engine),
  );

  const retainedReferences = currentWork(f.store.readHostStateSnapshot(identity)).lifecycle.references;
  let response = publicRun(withVersion(originalVersion, '--prepare-assurance', preparation));
  expect(response.status).toBe('assurance_resumed');
  const preparedReferences = currentWork(f.store.readHostStateSnapshot(identity)).lifecycle.references;
  expect(preparedReferences.length).toBeGreaterThan(retainedReferences.length);
  expect(() => validateLifecycleReferencePreservation(retainedReferences, preparedReferences)).not.toThrow();
  expect(response.assurance_status).toBe('ready');

  const directHostBefore = f.store.readHostStateSnapshot(identity),
    directJournal = f.store.readWorkSessionJournal(identity),
    existingAssurance = f.store.readFinalAssurance(identity, 1);

  if (!directJournal || !existingAssurance || !directHostBefore.workVersion || !directHostBefore.ledgerVersion)
    throw new Error('Expected persisted public preparation state before direct retry.');

  const directInput = {
    root: f.root,
    config: f.config,
    store: f.store,
    identity,
    journal: { ...directJournal, resume_status: mastraLedgerStatus(directJournal.state) },
    preparationPath,
  };

  const packetReference = currentWork(directHostBefore).lifecycle.references.find(
    (reference) => reference.kind === 'review_packet' && reference.disposition === 'current',
  );

  if (!packetReference) throw new Error('Expected the current public assurance packet reference.');

  const packetFile = path.join(f.root, packetReference.path),
    packetBefore = readFileSync(packetFile),
    directRetry = expectReturned(() => prepareFinalAssurance(directInput));

  expect(directRetry.version).toEqual(response.state_version);
  expect(directRetry).toEqual(existingAssurance);
  const alternatePreparationPath = preparationPath + '.alias.json';
  writeFileSync(path.join(f.root, alternatePreparationPath), readFileSync(path.join(f.root, preparationPath)));
  expect(readFileSync(path.join(f.root, alternatePreparationPath))).toEqual(
    readFileSync(path.join(f.root, preparationPath)),
  );
  // A stale initial read models publication becoming visible only at the
  // second read. Reuse must preserve the same binding at either boundary.

  for (const selectedPreparation of [preparationPath, alternatePreparationPath]) {
    const staleAssurance = spyOn(f.store, 'readFinalAssurance').mockReturnValueOnce(null);
    withRestoration(
      () => {
        const retry = () => prepareFinalAssurance({ ...directInput, preparationPath: selectedPreparation });

        if (selectedPreparation === preparationPath) expect(expectReturned(retry)).toEqual(existingAssurance);
        else expect(retry).toThrow('existing assurance requires normal correction/revalidation');
        expect(staleAssurance).toHaveBeenCalledTimes(2);
      },
      () => staleAssurance.mockRestore(),
    );
  }

  expect(f.store.readWorkSessionJournal(identity)).toEqual(directJournal);
  const packetValue: unknown = JSON.parse(packetBefore.toString('utf8'));
  assert.equal(canonicalJson(packetValue), canonicalJson(directRetry.state.packet));
  expect(readFileSync(packetFile)).toEqual(packetBefore);
  const directHostAfter = f.store.readHostStateSnapshot(identity);
  expect(directHostAfter.work).toEqual(directHostBefore.work);
  expect(directHostAfter.ledger).toEqual(directHostBefore.ledger);
  expect(directHostAfter.workVersion).toEqual(directHostBefore.workVersion);
  expect(directHostAfter.ledgerVersion).toEqual(directHostBefore.ledgerVersion);

  writeFileSync(sourceFile, 'Synthetic source drift after assurance publication');
  withRestoration(
    () => {
      expect(() => prepareFinalAssurance(directInput)).toThrow(
        'GAP-FINAL-ASSURANCE-001: current source differs from accepted focused evidence',
      );
    },
    () => writeFileSync(sourceFile, originalSource),
  );

  expect(readFileSync(sourceFile)).toEqual(originalSource);
  const directHostAfterDrift = f.store.readHostStateSnapshot(identity);
  expect(directHostAfterDrift.work).toEqual(directHostBefore.work);
  expect(directHostAfterDrift.ledger).toEqual(directHostBefore.ledger);
  expect(directHostAfterDrift.workVersion).toEqual(directHostBefore.workVersion);
  expect(directHostAfterDrift.ledgerVersion).toEqual(directHostBefore.ledgerVersion);
  expect(readFileSync(packetFile)).toEqual(packetBefore);
  expect(response.next_actions).toHaveLength(3);
  expect(
    currentWork(f.store.readHostStateSnapshot(identity)).lifecycle.references.filter(
      (item) => item.kind === 'validation_receipt',
    ),
  ).toHaveLength(2);
  response = publicRun(withVersion(response.state_version, '--issue-wave', 'true'));
  expect(response.status).toBe('assurance_wave_issued');
  expect(response.issued_actions).toHaveLength(3);

  const initialAssuranceVersion = response.state_version,
    packet = listed(response.issued_actions, 0).packet,
    reviews: Array<Extract<FinalAssuranceReport, { schema: 'FinalAssuranceReview/v1' }>> = [];

  expect(packet.role).toBe('correctness-validator');

  const checks = {
    scope_and_trace: 'pass',
    tests_security_rollback: 'pass',
    evidence_invalidation_binding: 'pass',
  } satisfies Extract<FinalAssuranceReport, { schema: 'FinalAssuranceReview/v1' }>['checks'];

  const reportFile = path.join(f.root, '.agent/work/' + id + '/synthetic-assurance-report.json');

  const reportArgs = (value: FinalAssuranceReport, version: StateVersion = response.state_version) => {
    writeFileSync(reportFile, JSON.stringify(value));

    return withVersion(version, '--report', reportFile);
  };

  for (const [index, action] of (response.issued_actions ?? []).entries())
    reviews.push({
      schema: 'FinalAssuranceReview/v1',
      work_id: id,
      attempt: 1,
      packet_id: packet.packet_id,
      action_id: action.action_id,
      issue_id: action.issue_id,
      generation: packet.generation,
      implementation_fingerprint: packet.implementation_fingerprint,
      scope_id: packet.scope_id,
      agent_id: 'synthetic-reviewer-' + index,
      history_id: 'synthetic-isolated-history-' + index,
      tool_call_ref: 'local:synthetic-review-' + index,
      verdict: 'pass',
      evidence_refs: ['local://synthetic-fixture/review-' + index],
      perspective: action.perspective,
      findings: [],
      checks,
    });
  const firstReview = listed(reviews, 0);
  writeFileSync(reportFile, JSON.stringify({ ...firstReview, attempt: 2 }));
  denied(withVersion(response.state_version, '--report', reportFile));
  response = await advanceAssurance(reportArgs(firstReview));
  expect(response.status).toBe('assurance_reported');
  expect(response.assurance_status).toBe('issued_outcome_uncertain');
  const beforeReplay = f.store.readHostStateSnapshot(identity);
  const replayed = await advanceAssurance(reportArgs(firstReview, initialAssuranceVersion));
  const afterReplay = f.store.readHostStateSnapshot(identity);
  expect(replayed.status).toBe('assurance_report_retrieved');
  expect(replayed.assurance_status).toBe('issued_outcome_uncertain');
  expect(replayed.state_version).toEqual(response.state_version);
  expect(afterReplay.work).toEqual(beforeReplay.work);
  expect(afterReplay.ledger).toEqual(beforeReplay.ledger);
  expect(afterReplay.workVersion).toEqual(beforeReplay.workVersion);
  expect(afterReplay.ledgerVersion).toEqual(beforeReplay.ledgerVersion);
  const secondReview = listed(reviews, 1);
  writeFileSync(reportFile, JSON.stringify(secondReview));
  const beforeStaleReportDenial = f.store.readHostStateSnapshot(identity);
  denied(withVersion(initialAssuranceVersion, '--report', reportFile));
  const afterStaleReportDenial = f.store.readHostStateSnapshot(identity);
  expect(afterStaleReportDenial.work).toEqual(beforeStaleReportDenial.work);
  expect(afterStaleReportDenial.ledger).toEqual(beforeStaleReportDenial.ledger);
  expect(afterStaleReportDenial.workVersion).toEqual(beforeStaleReportDenial.workVersion);
  expect(afterStaleReportDenial.ledgerVersion).toEqual(beforeStaleReportDenial.ledgerVersion);
  response = await advanceAssurance(reportArgs(secondReview));
  expect(response.status).toBe('assurance_reported');
  expect(currentWork(f.store.readHostStateSnapshot(identity)).lifecycle.phase).toBe('VERIFY');
  response = await advanceAssurance(reportArgs(listed(reviews, 2)));
  expect(response.status).toBe('assurance_reported');
  response = await advanceAssurance(withVersion(response.state_version, '--issue-wave', 'true'));
  expect(response.status).toBe('assurance_wave_issued');
  expect(response.issued_actions).toHaveLength(3);
  const reverseActions = response.issued_actions;

  if (!reverseActions) throw new Error('Public reverse action list is absent.');

  const reverses = reverseActions.map<FinalAssuranceReport>((action) => {
    const prior = reviews.find((review) => review.perspective === action.perspective);

    if (!prior) throw new Error('Public reverse action has no matching review.');
    const { schema: _schema, perspective: _perspective, findings: _findings, ...binding } = prior;

    return {
      ...binding,
      schema: 'FinalAssuranceReverse/v1',
      action_id: action.action_id,
      issue_id: action.issue_id,
      tool_call_ref: 'local:synthetic-reverse-' + prior.perspective,
      evidence_refs: ['local://synthetic-fixture/reverse-' + prior.perspective],
      review_action_id: prior.action_id,
      review_issue_id: prior.issue_id,
    };
  });

  for (const reverse of reverses.slice(0, 2)) {
    response = await advanceAssurance(reportArgs(reverse));
    expect(response.status).toBe('assurance_reported');
    expect(currentWork(f.store.readHostStateSnapshot(identity)).lifecycle.phase).toBe('VERIFY');
  }
  // A changed CLEAR artifact cannot publish DELIVERY. The six reports stay durable.

  const clearFile = path.join(f.root, clear.path),
    clearBytes = readFileSync(clearFile),
    clearValue: unknown = JSON.parse(clearBytes.toString('utf8')),
    badClear = z.object({ work_id: z.string() }).passthrough().parse(clearValue);

  badClear.work_id = 'synthetic-foreign-work';
  writeFileSync(clearFile, JSON.stringify(badClear));
  const finalReverse = listed(reverses, 2);
  const beforeRefusal = workFiles();
  response = await advanceAssurance(reportArgs(finalReverse));
  expect(response.status).toBe('assurance_reported');
  expect(response.assurance_status).toBe('reviewed');
  expect(response.delivery_gap).toBeTruthy();
  expect(workFiles()).toEqual(beforeRefusal);
  expect(currentWork(f.store.readHostStateSnapshot(identity)).lifecycle.phase).toBe('VERIFY');
  expect(
    currentWork(f.store.readHostStateSnapshot(identity)).lifecycle.references.filter(
      (ref) =>
        ref.disposition === 'current' &&
        ['review_receipt', 'reverse_validation', 'documentation_clear', 'delivery_manifest'].includes(ref.kind),
    ),
  ).toHaveLength(0);
  writeFileSync(clearFile, clearBytes);
  response = publicRun(reportArgs(finalReverse));
  expect(response.status).toBe('delivery');
  expect(response.runtime_acceptance).toBe('pending_attributable_user_testing');
  expect(response.delivery_gap).toBeNull();

  const deliveredHost = f.store.readHostStateSnapshot(identity),
    final = currentWork(deliveredHost),
    current = final.lifecycle.references.filter((ref) => ref.disposition === 'current');

  expect(final.lifecycle.phase).toBe('DELIVERY');
  expect(final.execution.run_id).toBe(runId);

  const eight = current.filter((ref) =>
    ['review_receipt', 'reverse_validation', 'documentation_clear', 'delivery_manifest'].includes(ref.kind),
  );

  expect(eight).toHaveLength(8);

  const published = eight.map((reference) => {
    const file = path.join(f.root, reference.path),
      bytes = readFileSync(file);

    expect(createHash('sha256').update(bytes).digest('hex')).toBe(reference.sha256);

    return { file, bytes };
  });

  const reviewedAssurance = f.store.readFinalAssurance(identity, 1);

  if (!reviewedAssurance) throw new Error('Expected persisted reviewed final assurance.');

  const sourceReferences = expectReturned(() =>
    finalAssuranceReceiptReferences(f.root, final, reviewedAssurance.state),
  );

  assert.equal(canonicalJson(eight), canonicalJson(sourceReferences));

  for (const { file, bytes } of published) expect(readFileSync(file)).toEqual(bytes);
  const afterReferences = f.store.readHostStateSnapshot(identity);
  expect(afterReferences.work).toEqual(deliveredHost.work);
  expect(afterReferences.ledger).toEqual(deliveredHost.ledger);
  expect(afterReferences.workVersion).toEqual(deliveredHost.workVersion);
  expect(afterReferences.ledgerVersion).toEqual(deliveredHost.ledgerVersion);
  expect(f.store.readFinalAssurance(identity, 1)).toEqual(reviewedAssurance);
  expect(eight.every((ref) => ref.generation === packet.generation || ref.kind === 'delivery_manifest')).toBe(true);
  expect(response.delivery_manifest?.path).toBe('.agent/work/' + id + '/delivery.json');
}
