import { invokeUntrusted } from './untrusted-call.ts';
import {
  mutableCoordinationLedger,
  mutableFrontierFixture,
  useNormalConfigEndpointProof,
  normalConfigEndpointProof,
  bindConfiguredFrontierCurrentRuntimeEndpoint,
  seedFrontierHostFixture,
  configuredFrontierRepairHostRoot,
  type MutableCoordinationLedger,
} from './configured-frontier-host-fixture.ts';
import { prewriterProjectionFixture, configuredFrontierRepairFixture } from './configured-frontier-fixture.ts';
import { expect } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { assertCommittedSourceChanges } from '../../bin/runtime-code-rebind.ts';
import type { WorkState } from '../../src/host-state.ts';
import type { MastraSessionLedgerState } from '../../src/orchestration/persistent-session-handoff.ts';
import type { SessionBridgeSnapshot } from '../../src/orchestration/mastra-session-bridge.ts';
import { canonicalJson, canonicalJsonDigest, isPlainRecord } from '../../src/contracts/public-ingress.ts';
import { runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import type { ScopedSourceChange } from '../../src/orchestration/scoped-source-snapshot.ts';
import { assertAdmittedRuntimeCodeCurrent } from '../../src/orchestration/admitted-session-execution.ts';
import * as continuationProjection from '../../src/orchestration/delivered-work-continuation.ts';
import {
  continuationFixture,
  fixtureWorkspace,
  requestFixture,
  continuationFixtureConfig,
  sourceScope,
  trackContinuationFixtureRoot,
  retainContinuationFixtureRoot,
} from './delivered-work-continuation-fixture.ts';
import {
  projectConfiguredFrontierContinuationAction,
  validateClosedConfigTransitionProof,
  validateCurrentSourceScopeBridge,
  validateDeliveredWorkContinuationRequest,
} from '../../src/orchestration/delivered-work-continuation.ts';
import * as continuationRepair from '../../bin/repair-delivered-work-continuation.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { requireFixtureValue } from './continuation-case-checks.ts';
import { expectVerifiedEndpointSchema } from './continuation-case-handoff.ts';

const releasedCustody = () => {
  const input = configuredFrontierRepairFixture(true),
    work = input.receipt.prior_work,
    ledger = mutableCoordinationLedger(input.receipt.prior_ledger),
    identity = input.receipt.request.identity,
    owner = input.receipt.request.nativeSessionHandle;

  const release = requireFixtureValue(ledger.operations.at(-1), 'released coordination operation'),
    releaseTicketId = release.ticket_id;

  if (!isStringValue(releaseTicketId)) throw new Error('Fixture release lacks its ticket identity');

  const ticket = requireFixtureValue(
      ledger.tickets.find((entry) => entry.ticket_id === releaseTicketId),
      'released coordination ticket',
    ),
    claim = requireFixtureValue(
      ledger.claims.find((entry) => entry.ticket_id === ticket.ticket_id),
      'released coordination claim',
    );

  const resources = [
    'execution:' + identity.work_id,
    ...work.binding.implementation_paths.map((path) => 'file:' + path),
  ].sort();

  ticket.exclusive_resources = resources;
  claim.resources = resources;
  release.resources = resources;
  release.decision_pointer = 'owner:original-release-disposition';
  ledger.revision += 1;

  const validateRelease = (candidate: MutableCoordinationLedger) =>
    continuationProjection.validateConfiguredFrontierOwnerRelease({
      work,
      ledger: candidate,
      identity,
      nativeSessionHandle: owner,
    });

  const joined = validateRelease(ledger);

  expect(joined.ticket).toEqual(ticket);
  expect(joined.claim).toEqual(claim);
  expect(joined.release).toEqual(release);

  const invalid = (mutate: (value: MutableCoordinationLedger) => void) => {
    const changed = mutableCoordinationLedger(ledger);
    mutate(changed);
    expect(() => validateRelease(changed)).toThrow();
  };

  invalid((value) =>
    requireFixtureValue(value.tickets.at(-1), 'ticket to mutate').exclusive_resources.push('file:foreign.ts'),
  );
  invalid(
    (value) =>
      (requireFixtureValue(value.claims.at(-1), 'claim to mutate').resources = ['execution:' + identity.work_id]),
  );
  invalid(
    (value) =>
      (requireFixtureValue(value.operations.at(-1), 'operation to mutate').to_ledger_revision = value.revision + 1),
  );
  invalid((value) => value.tickets.push({ ...ticket, ticket_id: 'tied-owner-ticket' }));
  invalid((value) => (requireFixtureValue(value.operations.at(-1), 'operation to mutate').operation_id = ''));
  invalid((value) => value.operations.push({ ...release, ticket_id: 'unrelated-ticket' }));
  invalid(
    (value) => (requireFixtureValue(value.operations.at(-1), 'operation to mutate').operation_id = 'x'.repeat(2049)),
  );
  invalid((value) => (requireFixtureValue(value.operations.at(-1), 'operation to mutate').decision_pointer = ''));
  invalid((value) =>
    value.operations.push({
      ...requireFixtureValue(value.operations.at(-1), 'operation to copy'),
      operation_id: 'new-owner-op',
      kind: 'acquire',
      from_ledger_revision: value.revision - 1,
      to_ledger_revision: value.revision,
    }),
  );
  invalid((value) =>
    value.tickets.push({
      ...ticket,
      ticket_id: 'foreign-active',
      work_id: 'foreign',
      thread_id: 'foreign',
      status: 'active',
    }),
  );
};

const suspendedPhase = (phase: 'implementation' | 'awaiting_followup') => {
  const input = configuredFrontierRepairFixture(true, false, undefined, phase);
  expect(() => continuationRepair.validateConfiguredFrontierReceiptStructure(input)).not.toThrow();
  expect(input.receipt.prior_work.execution.phase).toBe(phase);
  const other = configuredFrontierRepairFixture(true, false, undefined, 'review');
  expect(() => continuationRepair.validateConfiguredFrontierReceiptStructure(other)).toThrow();
};

const regularBlobs = () => {
  const root = mkdtempSync(path.join(tmpdir(), 'frontier-commit-proof-'));
  trackContinuationFixtureRoot(root);

  const git = (args: string[], input?: string): string => {
    const spawnOptions = {
      cwd: root,
      windowsHide: true,
      encoding: 'utf8' as const,
    };

    if (input !== undefined) Object.assign(spawnOptions, { input });
    const result = spawnSync('git', args, spawnOptions);

    expect(result.status, result.stderr).toBe(0);

    return result.stdout.trim();
  };

  git(['init', '--quiet']);
  writeFileSync(path.join(root, 'literal[one].ts'), 'actual committed bytes');
  git(['add', '--', 'literal[one].ts']);

  const commitFixture = (message: string) => {
    git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', message]);

    return git(['rev-parse', 'HEAD']);
  };

  const commit = commitFixture('fixture Source');

  const after = {
    path: 'literal[one].ts',
    exists: true,
    bytes: Buffer.byteLength('actual committed bytes'),
    sha256: createHash('sha256').update('actual committed bytes').digest('hex'),
  };

  const change = {
    path: after.path,
    kind: 'appeared',
    before: { path: after.path, exists: false, bytes: null, sha256: null },
    after,
  };

  expect(assertCommittedSourceChanges(root, commit, [change])).toMatchObject({
    checked_paths: 1,
    remote_publication_verified: false,
  });
  expect(() =>
    assertCommittedSourceChanges(root, commit, [{ ...change, after: { ...after, sha256: '0'.repeat(64) } }]),
  ).toThrow();
  expect(() => assertCommittedSourceChanges(root, '0'.repeat(40), [change])).toThrow();
  expect(() =>
    assertCommittedSourceChanges(root, commit, [{ ...change, after: { ...after, bytes: after.bytes + 1 } }]),
  ).toThrow();
  const blob = git(['hash-object', '-w', '--stdin'], 'literal[one].ts');
  git(['update-index', '--add', '--cacheinfo', '120000,' + blob + ',link.ts']);
  const linkedCommit = commitFixture('fixture link');

  const linkedAfter = {
    path: 'link.ts',
    exists: true,
    bytes: Buffer.byteLength('literal[one].ts'),
    sha256: createHash('sha256').update('literal[one].ts').digest('hex'),
  };

  const linkedChange = { path: linkedAfter.path, after: linkedAfter };
  expect(() => assertCommittedSourceChanges(root, linkedCommit, [linkedChange])).toThrow(/regular/);
};

const endpointRepair = () => {
  const input = useNormalConfigEndpointProof(mutableFrontierFixture(configuredFrontierRepairFixture(true)));
  expect(() => continuationRepair.validateConfiguredFrontierReceiptStructure(input)).not.toThrow();

  const request = {
    ...input.receipt.request,
    expectedMaintenanceGeneration: input.receipt.request.expectedMaintenanceGeneration + 1,
  };

  const receipt = {
    ...input.receipt,
    request,
    request_digest: canonicalJsonDigest(request),
    authorization: { ...input.receipt.authorization, request_digest: canonicalJsonDigest(request) },
  };

  expect(() => continuationRepair.validateConfiguredFrontierReceiptStructure({ ...input, receipt })).not.toThrow();
};

const separateAcceptance = () => {
  const originalWork = configuredFrontierRepairFixture(true).receipt.prior_work;

  const work: WorkState = {
    ...originalWork,
    binding: { ...originalWork.binding, implementation_paths: ['src/code.ts'] },
    lifecycle: {
      ...originalWork.lifecycle,
      scope: {
        ...originalWork.lifecycle.scope,
        allowed_paths: ['src/code.ts', 'docs/state.md', 'reference.txt'],
        documentation_paths: ['docs/state.md'],
      },
    },
  };

  const change = (path: string): ScopedSourceChange => ({
    path,
    kind: 'appeared',
    before: { path, exists: false, bytes: null, sha256: null },
    after: { path, exists: true, bytes: 1, sha256: 'a'.repeat(64) },
  });

  expect(() =>
    continuationProjection.validateContinuationSourceChangePaths(work, [
      change('src/code.ts'),
      change('docs/state.md'),
    ]),
  ).not.toThrow();
  expect(() => continuationProjection.validateContinuationSourceChangePaths(work, [change('reference.txt')])).toThrow();
  expect(() => continuationProjection.validateContinuationSourceChangePaths(work, [change('foreign.ts')])).toThrow();

  const changedDocumentationWork: WorkState = {
    ...work,
    lifecycle: {
      ...work.lifecycle,
      scope: { ...work.lifecycle.scope, documentation_paths: ['reference.txt', 'not-accepted.md'] },
    },
  };

  expect(() =>
    continuationProjection.validateContinuationSourceChangePaths(changedDocumentationWork, [change('not-accepted.md')]),
  ).toThrow();
};

const endpointProof = () => {
  const input = configuredFrontierRepairFixture(true);
  const original = input.receipt.request;
  const proof = normalConfigEndpointProof(original);

  const request = {
    ...original,
    expectedMaintenanceGeneration: original.expectedMaintenanceGeneration + 1,
    sourceTransition: proof,
  };

  expect(validateDeliveredWorkContinuationRequest(request)).toEqual(request);
  expect(() => validateClosedConfigTransitionProof(proof)).toThrow();
  const historical = requestFixture();
  expect(() => validateDeliveredWorkContinuationRequest({ ...historical, sourceTransition: proof })).toThrow();

  for (const patch of [
    { workspace_id: 'bad' },
    { project_ids: [...proof.transition.project_ids, ...proof.transition.project_ids] },
    { parent_manifest_ref: '../outside.json' },
    { operation_sha256: 'bad' },
    { extra: true },
    { runtime_accepted: true },
    { target_schema_digest: '1'.repeat(64) },
    { target_runtime_code_digest: '2'.repeat(64) },
    { system_update_operation_id: 'unrelated' },
    { repository_id: 'foreign' },
  ]) {
    const malformedRequest = {
      ...request,
      sourceTransition: {
        ...proof,
        transition: { ...proof.transition, ...patch },
        transition_digest: canonicalJsonDigest({ ...proof.transition, ...patch }),
      },
    };

    expect(() => invokeUntrusted(validateDeliveredWorkContinuationRequest, [malformedRequest])).toThrow();
  }

  expect(() =>
    validateDeliveredWorkContinuationRequest({
      ...request,
      sourceTransition: { ...proof, transition_digest: '0'.repeat(64) },
    }),
  ).toThrow();
};

const admittedRuntime = async () => {
  const { root, config, workspaceId, input, intakePath } = configuredFrontierRepairHostRoot('normal');

  try {
    const endpoint = bindConfiguredFrontierCurrentRuntimeEndpoint(input, {
      root,
      config,
      intakePath,
    });

    const { request, sourceTransition, transition } = endpoint;
    const databasePath = path.join(root, config.control.work_root, 'session-handoff.v1.sqlite');
    mkdirSync(path.dirname(databasePath), { recursive: true });

    const f = await continuationFixture({
      root,
      config,
      workspaceId,
      databasePath,
      repositoryRoot: root,
      identity: request.identity,
    });

    seedFrontierHostFixture(f, input);
    const before = readFileSync(path.join(root, intakePath));
    expectVerifiedEndpointSchema(f, root, endpoint);
    expect(readFileSync(path.join(root, intakePath))).toEqual(before);

    const row: unknown = f.db
      .query('SELECT payload,digest FROM agent_host_delivered_work_continuation WHERE workspace_id=?')
      .get(workspaceId);

    if (!isPlainRecord(row) || !isStringValue(row.payload) || !isStringValue(row.digest))
      throw new Error('Fixture continuation row is missing its payload or digest');

    for (const patch of [
      { original_intake_sha256: '0'.repeat(64) },
      { original_intake_ref: '.agent/work/foreign/intake.json' },
      { target_runtime_code_digest: '0'.repeat(64) },
    ]) {
      const badTransition = { ...transition, ...patch };

      const badRequest = {
        ...request,
        sourceTransition: {
          ...sourceTransition,
          transition: badTransition,
          transition_digest: canonicalJsonDigest(badTransition),
        },
      };

      const badReceipt = {
        ...input.receipt,
        request: badRequest,
        request_digest: canonicalJsonDigest(badRequest),
        authorization: {
          ...input.receipt.authorization,
          request_digest: canonicalJsonDigest(badRequest),
          transition_digest: badRequest.sourceTransition.transition_digest,
        },
        continuation_id: canonicalJsonDigest({
          identity: badRequest.identity,
          attempt: badRequest.attempt,
          action_id: badRequest.action.request.action_id,
          transition_digest: badRequest.sourceTransition.transition_digest,
        }),
      };

      f.db
        .query('UPDATE agent_host_delivered_work_continuation SET payload=?,digest=? WHERE workspace_id=?')
        .run(canonicalJson(badReceipt), canonicalJsonDigest(badReceipt), workspaceId);
      expect(() => assertAdmittedRuntimeCodeCurrent(root, f.store, f.identity)).toThrow();
    }

    f.db
      .query('UPDATE agent_host_delivered_work_continuation SET payload=?,digest=? WHERE workspace_id=?')
      .run(row.payload, row.digest, workspaceId);
    writeFileSync(path.join(root, intakePath), '{}');
    expect(() => assertAdmittedRuntimeCodeCurrent(root, f.store, f.identity)).toThrow(/intake changed/);
  } catch (error) {
    retainContinuationFixtureRoot(root);
    throw error;
  }
};

const projection = () => {
  const { binding, engine, journal, source, context, waveIndex, developerIndex, oldRequest } =
    prewriterProjectionFixture();

  const before = structuredClone({ engine, journal });
  const requests = continuationProjection.projectConfiguredPrewriterContinuationRequests(binding);
  expect(requests.map((request) => request.role).sort()).toEqual(['security-prewriter', 'source-planner']);
  expect(
    requests.every(
      (request) =>
        request.run_id === engine.run_id &&
        request.wave_index === waveIndex &&
        request.stage_id === 'review_source_prewrite' &&
        request.config_digest === runtimeConfigDigest(continuationFixtureConfig()),
    ),
  ).toBe(true);
  expect(new Set(requests.map((request) => request.action_id)).size).toBe(2);
  expect({ engine, journal }).toEqual(before);

  const changedScope = sourceScope(
    source.entries.map((entry) => ({
      ...entry,
      bytes: requireFixtureValue(entry.bytes, `byte count for ${entry.path}`) + 1,
      sha256: '7'.repeat(64),
    })),
  );

  const changedBinding = {
    ...binding,
    currentSourceScope: changedScope,
    context: { ...context, scope_digest: changedScope.digest },
  };

  const changedRequests = continuationProjection.projectConfiguredPrewriterContinuationRequests(changedBinding);
  expect(changedRequests.every((request) => request.scope_digest === changedScope.digest)).toBe(true);
  expect(
    projectConfiguredFrontierContinuationAction({
      engine,
      journal,
      targetConfigDigest: runtimeConfigDigest(continuationFixtureConfig()),
      currentSourceScope: changedScope,
    }),
  ).toMatchObject({ source_scope_digest: changedScope.digest, request: oldRequest });
  expect({ engine, journal }).toEqual(before);

  const malformedBindings: readonly unknown[] = [
    { ...binding, journal: { ...journal, items: [{ ...journal.items[0], issue_id: 'already-issued' }] } },
    { ...binding, engine: { ...engine, observations: [] } },
    { ...binding, context: { ...context, work_id: 'another-work' } },
    {
      ...binding,
      engine: { ...engine, step_id: 'wave-' + developerIndex },
      journal: { ...journal, step_id: 'wave-' + developerIndex },
    },
    { ...binding, journal: { ...journal, research_wave_exposure: 'possible' } },
  ];

  for (const changed of malformedBindings)
    expect(() =>
      invokeUntrusted(continuationProjection.projectConfiguredPrewriterContinuationRequests, [changed]),
    ).toThrow();
};

const frontierOffer = () => {
  const fixture = requestFixture();

  const request = fixture.action.request,
    engine: SessionBridgeSnapshot = {
      run_id: 'run-1',
      status: 'suspended',
      step_id: 'validate_parallel',
      requests: [request],
      observations: [],
    },
    journal: MastraSessionLedgerState = {
      schema: 'MastraSessionLedger/v1',
      workspace_id: fixtureWorkspace,
      work_id: fixture.identity.work_id,
      attempt: fixture.attempt,
      run_id: 'run-1',
      step_id: 'validate_parallel',
      items: [{ request, issue_id: null, observation: null }],
      completed: [],
    },
    currentSourceScope = fixture.currentSourceScope;

  const frontier = { engine, targetConfigDigest: '6'.repeat(64), currentSourceScope };
  expect(projectConfiguredFrontierContinuationAction({ ...frontier, journal })).toMatchObject({
    kind: 'configured_frontier',
    request,
  });

  for (const changed of [
    { ...journal.items[0], issue_id: 'issued-once' },
    { ...journal.items[0], observation: { status: 'reported_failed' } },
    { ...journal.items[0], host_reservation: { issued: true } },
    { ...journal.items[0], research_activation: { issued: true } },
  ]) {
    expect(() =>
      invokeUntrusted(projectConfiguredFrontierContinuationAction, [
        { ...frontier, journal: { ...journal, items: [changed] } },
      ]),
    ).toThrow();
  }

  expect(() =>
    projectConfiguredFrontierContinuationAction({
      ...frontier,
      journal: {
        ...journal,
        items: [
          requireFixtureValue(journal.items[0], 'fixture journal action'),
          requireFixtureValue(journal.items[0], 'fixture journal action'),
        ],
      },
    }),
  ).toThrow(/one exact unissued journal action/);
};

const sourceBridge = () => {
  const original = sourceScope([
      { path: 'packages/agent/src/work.ts', exists: true, bytes: 4, sha256: '1'.repeat(64) },
      { path: 'packages/agent/tests/work.test.mjs', exists: true, bytes: 3, sha256: '2'.repeat(64) },
    ]),
    current = sourceScope([
      { path: 'packages/agent/src/work.ts', exists: true, bytes: 5, sha256: '3'.repeat(64) },
      { path: 'packages/agent/tests/work.test.mjs', exists: true, bytes: 3, sha256: '2'.repeat(64) },
    ]);

  const originalWorkEntry = requireFixtureValue(original.entries[0], 'first original Source entry'),
    originalTestEntry = requireFixtureValue(original.entries[1], 'second original Source entry'),
    currentWorkEntry = requireFixtureValue(current.entries[0], 'first current Source entry');

  const authorizedChanges: ScopedSourceChange[] = [
    {
      path: 'packages/agent/src/work.ts',
      kind: 'changed',
      before: originalWorkEntry,
      after: currentWorkEntry,
    },
  ];

  expect(validateCurrentSourceScopeBridge({ original, current, authorizedChanges })).toEqual(current);
  let readAuthorizedEntry = false;

  const accessorChange: ScopedSourceChange = {
    path: 'packages/agent/src/work.ts',
    kind: 'changed',
    before: originalWorkEntry,
    get after() {
      readAuthorizedEntry = true;

      return currentWorkEntry;
    },
  };

  expect(() => validateCurrentSourceScopeBridge({ original, current, authorizedChanges: [accessorChange] })).toThrow(
    /non-canonical property descriptor/,
  );
  expect(readAuthorizedEntry).toBe(false);

  expect(() =>
    validateCurrentSourceScopeBridge({
      original,
      current,
      authorizedChanges: [
        ...authorizedChanges,
        {
          path: originalTestEntry.path,
          kind: 'changed',
          before: originalTestEntry,
          after: { ...originalTestEntry, bytes: 4, sha256: '8'.repeat(64) },
        },
      ],
    }),
  ).toThrow();
  expect(() => validateCurrentSourceScopeBridge({ original, current, authorizedChanges: [] })).toThrow(
    /outside the accepted beforeimage bridge/,
  );
  expect(() =>
    validateCurrentSourceScopeBridge({
      original,
      current: sourceScope([
        { path: 'packages/agent/src/work.ts', exists: true, bytes: 5, sha256: '3'.repeat(64) },
        { path: 'packages/agent/tests/work.test.mjs', exists: true, bytes: 4, sha256: '4'.repeat(64) },
      ]),
      authorizedChanges,
    }),
  ).toThrow(/outside the accepted beforeimage bridge/);
  expect(() =>
    validateCurrentSourceScopeBridge({
      original,
      current: sourceScope([{ path: 'packages/agent/src/work.ts', exists: true, bytes: 5, sha256: '3'.repeat(64) }]),
      authorizedChanges,
    }),
  ).toThrow(/different scope/);
};

export {
  releasedCustody,
  suspendedPhase,
  regularBlobs,
  endpointRepair,
  separateAcceptance,
  endpointProof,
  admittedRuntime,
  projection,
  frontierOffer,
  sourceBridge,
};
