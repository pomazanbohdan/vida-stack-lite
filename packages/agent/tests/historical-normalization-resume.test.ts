import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { lifecycleFor } from './helpers/delivered-work-continuation-fixture.ts';
import { test } from 'bun:test';
import { canonicalJson, canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import {
  HostStateStore,
  openHostStateDatabase,
  type StateVersion,
  type HostStateSnapshot,
  type WorkIdentity,
  type WorkState,
} from '../src/host-state.ts';
import type { CoordinationClaim, CoordinationLedger, CoordinationTicket } from '../src/contracts/envelopes.ts';
import type { MastraSessionLedgerState } from '../src/orchestration/persistent-session-handoff.ts';
import {
  prepareObservedResearchRecord,
  readObservedResearchResult,
  resumeHistoricalObservedResearchResult,
} from '../src/research-decision.ts';
import { deriveWorkspaceId } from '../src/workspace-identity.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../src/config/storage-read-admission.ts';
import { createHistoricalResearchFixture } from './helpers/historical-research-fixture.ts';

type HistoricalFixture = ReturnType<typeof createHistoricalResearchFixture>;

type HistoricalInput = Parameters<typeof resumeHistoricalObservedResearchResult>[0];

type HistoricalOverrides = Partial<Pick<HistoricalInput, 'result' | 'observation' | 'binding' | 'plan'>>;

type HostMutationFixture = ReturnType<typeof createHostMutationFixture>;

function input(f: HistoricalFixture, host: HostMutationFixture, overrides: HistoricalOverrides = {}): HistoricalInput {
  return {
    root: f.root,
    feature: f.feature,
    result: f.result,
    observation: f.observation,
    binding: f.binding,
    activation_use: f.activationUse,
    activation_plan: f.activationPlan,
    plan: f.plan,
    host_state: host.store,
    identity: host.identity,
    ...host.expected,
    ...overrides,
  };
}

function requireVersion(version: StateVersion | null): StateVersion {
  if (version === null) throw new Error('historical mutation fixture did not publish an initial Host version');

  return version;
}

function createHostMutationFixture(f: HistoricalFixture) {
  const identity: WorkIdentity = {
    repository_id: 'synthetic-repository',
    project_ids: ['synthetic-project'],
    integrations_digest: 'e'.repeat(64),
    work_id: f.binding.work_id,
  };

  const workspaceId = deriveWorkspaceId(identity.repository_id, f.root);
  const database = openHostStateDatabase(f.root, 'host-state.sqlite', workspaceId);
  const store = new HostStateStore(database, workspaceId, undefined, undefined, undefined, undefined, f.root);

  const binding = {
    ...structuredClone(f.work.binding),
    repository_id: identity.repository_id,
    project_ids: [...identity.project_ids],
    integrations_digest: identity.integrations_digest,
    team_id: 'synthetic-team',
    workflow_id: 'bug_fix',
    provider_work_item_id: 'external-' + identity.work_id,
    work_item_digest: 'b'.repeat(64),
    scope_contract_digest: 'c'.repeat(64),
    acceptance_manifest_digest: 'd'.repeat(64),
    runtime_source_revision: 'synthetic-runtime',
    schema_digest: 'f'.repeat(64),
    runtime_code_digest: '0'.repeat(64),
  };

  const expiresAt = new Date(Date.now() + 60 * 60_000).toISOString();

  const lease = structuredClone(f.work.lease);
  assert.ok(lease);

  const claim: CoordinationClaim = {
    schema: 'WorkstreamClaim/v1',
    claim_id: 'claim-' + identity.work_id,
    ...lease,
    work_id: identity.work_id,
    resources: ['file:docs/research.md'],
    lease_expires_at: expiresAt,
    status: 'active',
    created_at: new Date().toISOString(),
    renewed_at: new Date().toISOString(),
  };

  const ticket: CoordinationTicket = {
    schema: 'CoordinationTicket/v1',
    ...lease,
    ...identity,
    project_ids: [...identity.project_ids],
    source_revision: f.binding.source_revision,
    sequence: 1,
    contour_keys: ['project:synthetic'],
    exclusive_resources: ['file:docs/research.md'],
    status: 'active',
    claim_ids: [claim.claim_id],
    expires_at: expiresAt,
    active_resources: ['file:docs/research.md'],
    blocked_resources: [],
    created_at: new Date().toISOString(),
  };

  const work: WorkState = {
    schema: 'WorkState/v1',
    workspace_id: workspaceId,
    revision: 1,
    binding,
    contracts: {
      scope: { schema: 'ImplementationScope/v1', path: '.agent/scope.json', sha256: binding.scope_contract_digest },
      acceptance: {
        schema: 'AcceptanceManifest/v1',
        path: '.agent/acceptance.json',
        sha256: binding.acceptance_manifest_digest,
      },
      decisions: [],
    },
    lease,
    execution: {
      run_id: 'run-' + identity.work_id,
      input_digest: '1'.repeat(64),
      phase: 'implementation',
      status: 'active',
      assignment_attempts: [],
    },
    lifecycle: {
      ...lifecycleFor(binding),
      next_action: 'Trace the accepted work request.',
      route: 'R1',
      risk: 'medium',
      scope: structuredClone(f.work.lifecycle.scope),
    },
    artifacts: [],
  };

  const ledger: CoordinationLedger = {
    schema: 'CoordinationLedger/v1',
    workspace_id: workspaceId,
    revision: 1,
    open_generation: 1,
    next_sequence: 2,
    tickets: [ticket],
    claims: [claim],
    notices: [],
    dispositions: [],
    contours: [],
    batches: [],
    rebinds: [],
    operations: [],
    retirements: [],
  };

  const state = store.compareAndSwapHostState({
    expectedWork: null,
    expectedLedger: null,
    nextWork: work,
    nextLedger: ledger,
  });

  const journal: MastraSessionLedgerState = {
    schema: 'MastraSessionLedger/v1',
    workspace_id: workspaceId,
    work_id: identity.work_id,
    attempt: 1,
    run_id: 'run-' + identity.work_id,
    step_id: null,
    items: [],
    completed: [],
  };

  database.exec(
    'CREATE TABLE agent_host_mastra_session_ledger (workspace_id TEXT NOT NULL,work_id TEXT NOT NULL,attempt INTEGER NOT NULL,revision INTEGER NOT NULL,payload TEXT NOT NULL,digest TEXT NOT NULL,PRIMARY KEY(workspace_id,work_id,attempt))',
  );
  const journalDigest = canonicalJsonDigest(journal);
  database
    .query('INSERT INTO agent_host_mastra_session_ledger VALUES (?,?,?,?,?,?)')
    .run(workspaceId, identity.work_id, 1, 1, canonicalJson(journal), journalDigest);

  return {
    identity,
    store,
    database,
    expected: {
      attempt: 1 as const,
      expectedWork: requireVersion(state.workVersion),
      expectedLedger: requireVersion(state.ledgerVersion),
      expectedJournal: { revision: 1, digest: journalDigest },
      expectedMaintenanceGeneration: state.maintenanceGeneration,
    },
    close: () => closeWorkspaceDatabaseWithAdmission(database),
  };
}

test('same Host connection rejects a reentrant writer until the historical mutation releases', async () => {
  const f = createHistoricalResearchFixture();
  const host = createHostMutationFixture(f);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();

  const admissionCount = () =>
    host.database.query<{ count: number }, []>('SELECT COUNT(*) AS count FROM agent_host_admission_attempt').get()
      ?.count;

  try {
    const publication = host.store.withHistoricalNormalizationMutation({
      repositoryRoot: f.root,
      identity: host.identity,
      ...host.expected,
      action: async () => {
        entered.resolve();
        await release.promise;
      },
      rollback: () => undefined,
    });

    await entered.promise;
    assert.throws(
      () => host.store.recordAdmissionAttempt('blocked-during-historical-publication', 1, { fixture: true }),
      /nested admission attempt transaction forbidden|reserved by a historical normalization mutation/,
    );
    assert.equal(admissionCount(), 0);
    release.resolve();
    await publication;
    host.store.recordAdmissionAttempt('after-historical-publication', 1, { fixture: true });
    assert.equal(admissionCount(), 1);
  } finally {
    release.resolve();
    host.close();
    f.dispose();
  }
});

function publicationFixture(start: 'empty' | 'published' = 'empty') {
  const f = createHistoricalResearchFixture();
  const host = createHostMutationFixture(f);

  const dispose = () => {
    host.close();
    f.dispose();
  };

  try {
    const record = pathFor(f, f.recordPath);
    const changelog = pathFor(f, f.changelogPath);

    if (start === 'empty') {
      for (const target of [record, changelog]) if (existsSync(target)) rmSync(target);
    }

    return {
      f,
      host,
      record,
      changelog,
      resume: (overrides?: HistoricalOverrides) => resumeHistoricalObservedResearchResult(input(f, host, overrides)),
      [Symbol.dispose]: dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

async function rejectAfterPublication(host: HostMutationFixture, candidate: HistoricalInput, message: string) {
  const original = host.store.withHistoricalNormalizationMutation.bind(host.store);

  try {
    host.store.withHistoricalNormalizationMutation = (mutation) =>
      original({
        ...mutation,
        action: async () => {
          await mutation.action();
          throw new Error(message);
        },
      });
    await assert.rejects(() => resumeHistoricalObservedResearchResult(candidate), { message });
  } finally {
    host.store.withHistoricalNormalizationMutation = original;
  }
}

function assertVersionsUnchanged(host: HostMutationFixture, before: HostStateSnapshot) {
  const after = host.store.readHostStateSnapshot(host.identity);
  assert.deepEqual(after.workVersion, before.workVersion);
  assert.deepEqual(after.ledgerVersion, before.ledgerVersion);
}

function pathFor(f: HistoricalFixture, relative: string): string {
  const target = path.join(f.root, ...relative.split('/'));
  mkdirSync(path.dirname(target), { recursive: true });

  return target;
}

test('historical normalization publishes and exactly replays the reserved pair', async () => {
  using publication = publicationFixture();
  const { f, record, changelog, resume } = publication;

  const published = await resume();
  assert.equal(published.recordSha256, f.plan.record_sha256);
  assert.equal(published.replay, false);
  assert.equal(readFileSync(record, 'utf8'), f.recordBytes);
  assert.equal(readFileSync(changelog, 'utf8'), f.changelogBytes);
  const replay = await resume();
  assert.equal(replay.replay, true);
  assert.equal(replay.changelogSha256, published.changelogSha256);
  const read = () => readObservedResearchResult({ ...input(f, publication.host), readCurrent: () => f.binding });
  assert.deepEqual(await read(), f.result);
  writeFileSync(changelog, Buffer.concat([Buffer.from(f.changelogBytes), Buffer.from([0xff])]));
  await assert.rejects(read, /exact UTF-8/);
});

test('historical normalization resumes an exact record-first partial publication', async () => {
  using publication = publicationFixture();
  const { f, record, changelog, resume } = publication;

  writeFileSync(record, f.recordBytes);
  const resumed = await resume();
  assert.equal(resumed.replay, false);
  assert.equal(readFileSync(changelog, 'utf8'), f.changelogBytes);
  assert.equal(readFileSync(record, 'utf8'), f.recordBytes);
});

test('historical normalization restores the exact record and changelog pair after a publication fault', async () => {
  using publication = publicationFixture();
  const { f, host, record, changelog, resume } = publication;

  await rejectAfterPublication(host, input(f, host), 'injected failure after both files were published');
  assert.equal(readFileSync(record, 'utf8'), f.recordBytes);
  assert.equal(readFileSync(changelog, 'utf8'), f.changelogBytes);

  const resumed = await resume();
  assert.equal(resumed.replay, true);
});

test('historical normalization restores an existing changelog beforeimage after publication failure', async () => {
  using publication = publicationFixture();
  const { f, host, record, changelog } = publication;

  writeFileSync(changelog, '');

  const { digest: _previousDigest, ...unsignedPlan } = {
    ...f.plan,
    changelog_pre_sha256: createHash('sha256').update('').digest('hex'),
  };

  const plan = { ...unsignedPlan, digest: canonicalJsonDigest(unsignedPlan) };
  const before = host.store.readHostStateSnapshot(host.identity);
  await rejectAfterPublication(host, input(f, host, { plan }), 'injected failure after existing changelog replacement');
  assert.equal(readFileSync(changelog, 'utf8'), '');
  assert.equal(readFileSync(record, 'utf8'), f.recordBytes);
  assertVersionsUnchanged(host, before);
});

test('historical normalization restores both existing beforeimages after an observed update fails', async () => {
  using publication = publicationFixture('published');
  const { f, host, record, changelog } = publication;

  const recordBefore = readFileSync(record);
  const changelogBefore = readFileSync(changelog);

  const { result, observation } = f.withRationale(
    'The second independently verified observation changes this rationale.',
  );

  const candidate = { ...input(f, host, { result, observation }), readCurrent: () => f.binding };
  const plan = await prepareObservedResearchRecord(candidate);
  assert.equal(plan.record_pre_sha256, createHash('sha256').update(recordBefore).digest('hex'));
  assert.equal(plan.before_digest, f.result.digest);
  assert.equal(plan.changelog_pre_sha256, createHash('sha256').update(changelogBefore).digest('hex'));
  const original = changelogBefore.toString('utf8');
  const atLimit = original.replace(/\n$/, '\r\n') + '\n'.repeat(4094);
  writeFileSync(changelog, atLimit);
  const lastSlot = await prepareObservedResearchRecord(candidate);
  assert.equal(lastSlot.changelog_pre_sha256, createHash('sha256').update(atLimit).digest('hex'));

  const pendingId = canonicalJsonDigest({
    work_item_id: result.work_item_id,
    logical_edit_id: 'ResearchResult/v1:' + plan.record_path,
    operation: 'finalize',
    before: plan.record_pre_sha256,
    after: plan.record_sha256,
  });

  const collision = original.replace(/documentation-event-[a-f0-9]{64}/, 'documentation-event-' + pendingId);
  assert.notEqual(collision, original);

  for (const [invalid, reason] of [
    [original.slice(0, -1), /changelog framing/],
    [original + '{}\n', /changelog event is invalid/],
    ['\n'.repeat(4096), /changelog exceeds bound/],
    [collision, /reserved event/],
  ] as const) {
    writeFileSync(changelog, invalid);
    await assert.rejects(() => prepareObservedResearchRecord(candidate), reason);
    assert.equal(readFileSync(changelog, 'utf8'), invalid);
    assert.deepEqual(readFileSync(record), recordBefore);
  }

  writeFileSync(changelog, Buffer.concat([changelogBefore, Buffer.from([0xff])]));
  await assert.rejects(() => prepareObservedResearchRecord(candidate), /exact UTF-8/);
  writeFileSync(changelog, changelogBefore);
  const before = host.store.readHostStateSnapshot(host.identity);
  await rejectAfterPublication(host, { ...candidate, plan }, 'injected failure after both existing replacements');
  assert.deepEqual(readFileSync(record), recordBefore);
  assert.deepEqual(readFileSync(changelog), changelogBefore);
  assertVersionsUnchanged(host, before);
});

test('historical normalization rejects invalid UTF-8 changelog bytes without rewriting them', async () => {
  using publication = publicationFixture();
  const { record, changelog, resume } = publication;
  const invalidBytes = Buffer.from([0xff, 0xfe, 0x7b]);
  writeFileSync(changelog, invalidBytes);
  await assert.rejects(() => resume(), /exact UTF-8/);
  assert.deepEqual(readFileSync(changelog), invalidBytes);
  assert.equal(existsSync(record), false);
});

test('historical normalization denies an existing-record and absent-changelog preimage before effects', async () => {
  using publication = publicationFixture();
  const { f, host, record, changelog, resume } = publication;

  const { digest: _previousDigest, ...unsignedPlan } = structuredClone(f.plan);

  const mixedPlanBody = {
    ...unsignedPlan,
    record_pre_sha256: '1'.repeat(64),
    before_digest: '2'.repeat(64),
  };

  const mixedPlan = { ...mixedPlanBody, digest: canonicalJsonDigest(mixedPlanBody) };
  const before = host.store.readHostStateSnapshot(host.identity);
  await assert.rejects(
    () => resume({ plan: mixedPlan }),
    /existing-record publication without a changelog beforeimage is unsupported/,
  );
  assert.equal(existsSync(record), false);
  assert.equal(existsSync(changelog), false);
  assertVersionsUnchanged(host, before);
});

test('historical normalization keeps its original scope binding when current source code has changed', async () => {
  using publication = publicationFixture();
  const { f, resume } = publication;

  const changedCurrentCode = pathFor(f, 'packages/agent/bin/scope.ts');
  writeFileSync(changedCurrentCode, 'Current code changed after the original reservation.\n');
  const result = await resume();
  assert.equal(result.recordSha256, f.plan.record_sha256);
  assert.equal(f.plan.binding.source_scope_digest, f.binding.source_scope_digest);
  assert.equal(readFileSync(changedCurrentCode, 'utf8'), 'Current code changed after the original reservation.\n');
});

test('historical normalization preserves foreign bytes and denies stale, foreign and event-only state', async () => {
  using publication = publicationFixture();
  const { f, record, changelog, resume } = publication;

  writeFileSync(record, '{"foreign":true}\n');
  await assert.rejects(() => resume());
  assert.equal(readFileSync(record, 'utf8'), '{"foreign":true}\n');

  rmSync(record);
  await assert.rejects(() => resume({ binding: { ...f.binding, scope_id: 'foreign-scope' } }));

  writeFileSync(record, f.recordBytes);
  const stalePlan = { ...f.plan, record_pre_sha256: '0'.repeat(64) };
  await assert.rejects(() => resume({ plan: stalePlan }));

  const { digest: _previousDigest, ...unsignedPlan } = structuredClone(f.plan);
  const changedScopeBinding = { ...unsignedPlan.binding, source_scope_digest: 'c'.repeat(64) };
  const changedScopeBody = { ...unsignedPlan, binding: changedScopeBinding };
  const changedScopePlan = { ...changedScopeBody, digest: canonicalJsonDigest(changedScopeBody) };
  await assert.rejects(() => resume({ plan: changedScopePlan }));
  await assert.rejects(() => resume({ result: { ...f.result, topic: 'tampered result' } }));

  rmSync(record);
  writeFileSync(changelog, f.changelogBytes);
  const eventOnly = readFileSync(changelog, 'utf8');
  await assert.rejects(() => resume());
  assert.equal(readFileSync(changelog, 'utf8'), eventOnly);
});
