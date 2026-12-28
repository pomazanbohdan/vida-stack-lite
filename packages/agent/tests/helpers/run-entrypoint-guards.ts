import { withTempRoot } from './temp-root.ts';
import assert from 'node:assert/strict';
import { expect } from 'bun:test';
import type { SessionBridgeRequest } from '../../src/orchestration/mastra-session-bridge-contract.ts';
import { symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  addObservationForAction,
  assertReadonlyReleaseObservedFrontier,
  checkedDirectory,
  compareStrings,
  describeIssuedAction,
  historicalConfiguredContexts,
  historicalReleaseInspection,
  isActiveRuntimeSelectorRecord,
  isHistoricalRunHistory,
  isPacketOnlyDevelopmentStage,
  isResearchSourceReference,
  isReadonlyReleasePlan,
  markUncertainResearchStatus,
  parseReadonlyReleaseArray,
  pathExists,
  recordField,
  requireNoCompletedReadonlyRelease,
  requireHistoricalItem,
  requireOneReadonlyReleaseMatch,
  requireRecoveryOperation,
  readonlyReleaseThreadId,
  run,
  isHistoricalScopedSnapshot,
} from '../../bin/run.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';

const checkCompletedRelease = () => {
  const workId = 'work-current';

  const matching = {
    schema: 'CoordinationOperation/v1',
    kind: 'release',
    work_id: workId,
    operation_id: 'completed-readonly-release-current',
  };

  const allowed: readonly [string, readonly unknown[] | undefined][] = [
    ['missing ledger', undefined],
    ['empty ledger', []],
    ['missing operation', [null]],
    ['non-record operation', [[]]],
    ['primitive operation', ['release']],
    ['foreign work', [{ ...matching, work_id: 'work-other' }]],
    ['other operation kind', [{ ...matching, kind: 'contour_assurance' }]],
    ['other release identity', [{ ...matching, operation_id: 'session-release-current' }]],
    ['non-string operation identity', [{ ...matching, operation_id: 42 }]],
  ];

  for (const [label, operations] of allowed)
    assert.doesNotThrow(() => requireNoCompletedReadonlyRelease(operations, workId), label);
  assert.throws(
    () => requireNoCompletedReadonlyRelease([matching], workId),
    (error: Error) => {
      expect(error).toMatchObject({
        code: 'GAP-VIDA-RUN-EXECUTION-001',
        message: 'Captured native completion remains normalization pending; ordinary execution cannot accept it.',
      });

      return true;
    },
  );
};

const checkResearchReference = () => {
  const arrayWithIdentifier: unknown = Object.assign([], { source_id: 'source-1' });

  const cases: readonly [string, unknown, boolean][] = [
    ['rich source reference', { source_id: 'source-1', claim: 'A bound source.' }, true],
    ['missing source reference', null, false],
    ['array with an identifier property', arrayWithIdentifier, false],
    ['primitive instead of record', 'source-1', false],
    ['missing identifier', { claim: 'No identifier.' }, false],
    ['numeric identifier', { source_id: 1 }, false],
    ['null identifier', { source_id: null }, false],
  ];

  for (const [label, value, expected] of cases) assert.equal(isResearchSourceReference(value), expected, label);
};

const checkRecoveryOperation = () => {
  const operation = Object.freeze({ operation_id: 'recovery-1' });
  assert.equal(requireRecoveryOperation(operation), operation);
  assert.throws(
    () => requireRecoveryOperation(null),
    (error: Error) => error instanceof Error && error.message === 'Recovery review operation is unavailable',
  );
};

const checkHistoricalRelease = () => {
  const current = {
    expectedWork: { revision: 1, digest: 'work-current' },
    expectedLedger: { revision: 2, digest: 'ledger-current' },
    expectedJournal: { revision: 3, digest: 'journal-current' },
    expectedMaintenanceGeneration: 4,
    baseline_binding: 'baseline-current',
    receipt_binding: 'receipt-current',
    current_config_binding: 'config-current',
    engine_binding: 'engine-current',
    request_binding: 'request-current',
    preimage_binding: null,
    nativeSessionHandle: 'session-current',
  };

  const supplied = { ...current, request_binding: 'request-supplied' };

  assert.equal(historicalReleaseInspection('apply', supplied, current), supplied);
  assert.equal(historicalReleaseInspection('inspect', supplied, current), current);
  assert.equal(historicalReleaseInspection('apply', undefined, current), current);
};

const checkActionContext = () => {
  const context = { schema: 'ConfiguredContext/v1', digest: 'context-digest', source: 'retained' };

  const arrayHistory: unknown = Object.assign([], {
    schema: 'VidaAgentRunResult/v1',
    next_actions: [],
  });

  const arrayContext: unknown = Object.assign([], { schema: 'ConfiguredContext/v1', digest: 'context-digest' });

  const historyCases: readonly [string, unknown, boolean][] = [
    ['run result record', { schema: 'VidaAgentRunResult/v1', next_actions: [] }, true],
    ['null history', null, false],
    ['array with run result fields', arrayHistory, false],
    ['wrong run-result schema', { schema: 'Other/v1', next_actions: [] }, false],
    ['missing action array', { schema: 'VidaAgentRunResult/v1', next_actions: null }, false],
  ];

  for (const [label, value, expected] of historyCases) assert.equal(isHistoricalRunHistory(value), expected, label);

  assert.deepEqual(
    historicalConfiguredContexts([
      null,
      {},
      { configured_context: null },
      { configured_context: arrayContext },
      { configured_context: { schema: 'Other/v1', digest: 'wrong-context' } },
      { configured_context: { schema: 'ConfiguredContext/v1', digest: 1 } },
      { configured_context: context },
    ]),
    [context],
  );
  assert.equal(requireHistoricalItem(context), context);
  assert.throws(() => requireHistoricalItem(undefined), {
    name: 'Error',
    message: 'Historical context history action differs',
  });
};

const checkScopedSnapshot = () => {
  const digest = 'a'.repeat(64);

  const present = (entryPath: string, bytes = 0, sha256: string | number = digest) => ({
    path: entryPath,
    exists: true,
    bytes,
    sha256,
  });

  const absent = (entryPath: string, bytes: number | null = null, sha256: string | null = null) => ({
    path: entryPath,
    exists: false,
    bytes,
    sha256,
  });

  const makeSnapshot = (entries: unknown[], snapshotDigest: string | number = 'snapshot-digest') => ({
    schema: 'ScopedSourceSnapshot/v1',
    entries,
    digest: snapshotDigest,
  });

  const relative = <T>(value: T): value is T & string =>
    isStringValue(value) && value.startsWith('src/') && !value.includes('\\');

  const valid = makeSnapshot([present('src/a.ts'), absent('src/b.ts')]);
  const arraySnapshot: unknown = Object.assign([], valid);

  const invalidSnapshots: readonly [string, unknown][] = [
    ['non-record snapshot', null],
    ['array with snapshot fields', arraySnapshot],
    ['snapshot extra key', { ...valid, extra: true }],
    ['wrong snapshot schema', { ...valid, schema: 'ScopedSourceSnapshot/v0' }],
    ['empty entries', makeSnapshot([])],
    ['entries over limit', makeSnapshot(Array(513).fill(null))],
    ['non-string snapshot digest', makeSnapshot([present('src/a.ts')], 1)],
    ['non-record entry', makeSnapshot([null])],
    ['entry extra key', makeSnapshot([{ ...present('src/a.ts'), extra: true }])],
    ['relative path refusal', makeSnapshot([present('/outside/file.ts')])],
    ['path over limit', makeSnapshot([present(`src/${'x'.repeat(509)}`)])],
    ['descending entry paths', makeSnapshot([present('src/b.ts'), absent('src/a.ts')])],
    ['entry existence type', makeSnapshot([{ ...present('src/a.ts'), exists: 1 }])],
    ['absent entry bytes must be null', makeSnapshot([absent('src/a.ts', 0)])],
    ['absent entry digest must be null', makeSnapshot([absent('src/a.ts', null, digest)])],
    ['present entry bytes must be a safe integer', makeSnapshot([present('src/a.ts', 1.5)])],
    ['present entry bytes must be nonnegative', makeSnapshot([present('src/a.ts', -1)])],
    ['present entry digest must be a string', makeSnapshot([present('src/a.ts', 0, 1)])],
    ['present entry digest must be lowercase hex', makeSnapshot([present('src/a.ts', 0, 'A'.repeat(64))])],
  ];

  assert.equal(isHistoricalScopedSnapshot(valid, relative), true);

  for (const [label, value] of invalidSnapshots)
    assert.equal(isHistoricalScopedSnapshot(value, relative), false, label);
  assert.equal(readonlyReleaseThreadId({ thread_id: 'thread-1' }), 'thread-1');
  assert.equal(readonlyReleaseThreadId({}), undefined);
  assert.equal(readonlyReleaseThreadId(null), undefined);
  assert.equal(readonlyReleaseThreadId(Object.assign([], { thread_id: 'thread-1' })), undefined);
};

const checkSelectors = () => {
  withTempRoot('vida-run-selector-guards-', (root) => {
    const file = path.join(root, 'regular-file'),
      link = path.join(root, 'directory-link'),
      missing = path.join(root, 'missing');

    writeFileSync(file, 'fixture');
    symlinkSync(root, link, process.platform === 'win32' ? 'junction' : 'dir');

    expect(() => checkedDirectory(root)).not.toThrow();
    expect(() => checkedDirectory(file)).toThrow('Cutover authority directory is unsafe.');
    expect(() => checkedDirectory(link)).toThrow('Cutover authority directory is unsafe.');
    expect(() => checkedDirectory(missing)).toThrow('Cutover authority directory is missing.');
    expect(pathExists(file)).toBe(true);
    expect(pathExists(missing)).toBe(false);
    const childOfFile = path.join(file, 'child');
    // Pinned Bun maps this lookup to ENOENT on Windows.

    if (process.platform === 'win32') expect(pathExists(childOfFile)).toBe(false);
    else assert.throws(() => pathExists(childOfFile), { code: 'ENOTDIR' });

    expect(compareStrings('a', 'b')).toBe(-1);
    expect(compareStrings('b', 'a')).toBe(1);
    expect(compareStrings('a', 'a')).toBe(0);

    const activeSelector = {
      schema: 'VidaActiveRuntimeSelector/v1',
      generation: 'generation-1',
      runtime: 'bun',
      bundle_root: '/bundle',
      config_path: '/config',
      archive_manifest_sha256: 'a'.repeat(64),
      plan_sha256: 'b'.repeat(64),
    };

    expect(isActiveRuntimeSelectorRecord(activeSelector)).toBe(true);
    expect(isActiveRuntimeSelectorRecord(null)).toBe(false);
    expect(() => recordField(null, 'schema')).toThrow('Cutover authority is invalid.');
  });
};

const checkReadonlyPlan = async () => {
  const plan = { schema: 'ReadonlyReleasePlan/v1', request_digest: 'c'.repeat(64) };
  expect(isReadonlyReleasePlan(plan)).toBe(true);
  expect(isReadonlyReleasePlan({ ...plan, schema: 1 })).toBe(false);
  expect(isReadonlyReleasePlan(null)).toBe(false);

  const match = { work_id: 'work-1' };
  expect(requireOneReadonlyReleaseMatch([match])).toBe(match);
  expect(() => requireOneReadonlyReleaseMatch([])).toThrow('Readonly release actual engine completion differs');
  expect(() => requireOneReadonlyReleaseMatch([match, match])).toThrow(
    'Readonly release actual engine completion differs',
  );
  expect(() => requireOneReadonlyReleaseMatch([undefined])).toThrow(
    'Readonly release actual engine completion differs',
  );

  const visited: unknown[] = [];
  expect(
    parseReadonlyReleaseArray(['inspect', 'apply'], (value) => {
      visited.push(value);

      return isStringValue(value) ? value.toUpperCase() : '';
    }),
  ).toEqual(['INSPECT', 'APPLY']);
  expect(visited).toEqual(['inspect', 'apply']);
  expect(() => parseReadonlyReleaseArray(null, (value) => value)).toThrow(
    'Readonly release actual engine completion differs',
  );

  const missingMode: string | undefined = undefined;

  const args: string[] = [
    '--release-completed-readonly',
    'true',
    '--mode',
    missingMode!,
    '--project-root',
    '/unused',
    '--request',
    'request.json',
  ];

  await assert.rejects(run(args), { message: 'Readonly release requires mode, exact root and request' });
};

type ObservedFrontierFixture = {
  expected: { action_id: string; binding: string }[];
  journal: {
    item: {
      issue_id: string | null;
      observation: unknown;
      host_reservation?: unknown;
      research_activation?: unknown;
      research_normalization?: unknown;
    };
    issued: { action_id: string; binding: string };
    observed: {
      status: string;
      action_id: string;
      issue_id: string;
      output_digest: string;
      summary: string;
    };
  }[];
  inertCount: number;
};

function observedFrontierFixture(): ObservedFrontierFixture {
  const expected = [
    { action_id: 'action-a', binding: 'request-a' },
    { action_id: 'action-b', binding: 'request-b' },
  ];

  const journal = expected.map((issued, index) => {
    const summary = `summary-${index}`;

    return {
      item: {
        issue_id: `issue-${index}`,
        observation: { status: 'reported_complete' },
      },
      issued: structuredClone(issued),
      observed: {
        status: 'reported_complete',
        action_id: issued.action_id,
        issue_id: `issue-${index}`,
        output_digest: `digest:${summary}`,
        summary,
      },
    };
  });

  return { expected, journal, inertCount: 0 };
}

const checkObservedFrontier = () => {
  const equal = <L, R>(left: L, right: R) => JSON.stringify(left) === JSON.stringify(right),
    digest = (summary: string) => `digest:${summary}`,
    verify = (fixture: ReturnType<typeof observedFrontierFixture>) =>
      assertReadonlyReleaseObservedFrontier(fixture.expected, fixture.journal, fixture.inertCount, equal, digest);

  const positive = observedFrontierFixture(),
    positiveBefore = structuredClone(positive);

  expect(() => verify(positive)).not.toThrow();
  expect(positive).toEqual(positiveBefore);
  const reordered = observedFrontierFixture();
  reordered.journal.reverse();
  expect(() => verify(reordered)).not.toThrow();

  const markFlag =
    (flag: 'host_reservation' | 'research_activation' | 'research_normalization') =>
    (fixture: ObservedFrontierFixture) => {
      fixture.journal[1]!.item[flag] = true;
    };

  const mutations: readonly [string, (fixture: ObservedFrontierFixture) => void][] = [
    [
      'duplicate issued issue ID',
      (fixture) => {
        fixture.journal[1]!.item.issue_id = fixture.journal[0]!.item.issue_id;
      },
    ],
    [
      'duplicate action ID',
      (fixture) => {
        fixture.journal[1]!.issued.action_id = fixture.journal[0]!.issued.action_id;
      },
    ],
    [
      'missing/null observation for current frontier item',
      (fixture) => {
        fixture.journal[1]!.item.observation = undefined;
      },
    ],
    [
      'reported_failed observation',
      (fixture) => {
        fixture.journal[1]!.observed.status = 'reported_failed';
      },
    ],
    [
      'missing frontier journal item',
      (fixture) => {
        fixture.journal.pop();
      },
    ],
    [
      'extra frontier journal item',
      (fixture) => {
        const extra = structuredClone(fixture.journal[1]!);
        extra.issued.action_id = 'action-extra';
        extra.item.issue_id = 'issue-extra';
        fixture.journal.push(extra);
      },
    ],
    ['host_reservation flag', markFlag('host_reservation')],
    ['research_activation flag', markFlag('research_activation')],
    ['research_normalization flag', markFlag('research_normalization')],
    [
      'mixed inert and observed current frontier',
      (fixture) => {
        fixture.inertCount = 1;
      },
    ],
    [
      'mismatched observation issue ID',
      (fixture) => {
        fixture.journal[1]!.observed.issue_id = 'issue-foreign';
      },
    ],
    [
      'mismatched observation output digest',
      (fixture) => {
        fixture.journal[1]!.observed.output_digest = 'digest:wrong';
      },
    ],
  ];

  expect(mutations).toHaveLength(12);
  expect(new Set(mutations.map(([name]) => name)).size).toBe(12);

  for (const [name, mutate] of mutations) {
    const fixture = observedFrontierFixture();
    mutate(fixture);
    const before = structuredClone(fixture);
    expect(() => verify(fixture), name).toThrow('Readonly release actual engine frontier differs');
    expect(fixture, `${name} preserves predicate input`).toEqual(before);
  }
};

const checkActionHelpers = () => {
  expect(isPacketOnlyDevelopmentStage({ consumes: ['DevelopmentTaskPacket/v1'] })).toBe(true);
  expect(isPacketOnlyDevelopmentStage({ consumes: ['DevelopmentTaskPacket/v1', 'ImplementationResult/v1'] })).toBe(
    false,
  );

  const item = { request: { action_id: 'delivery-action' }, status: 'issued' };
  const observation = { action_id: 'delivery-action', status: 'reported_complete' };
  expect(addObservationForAction(item, 'different-action', observation)).toBe(item);
  expect(addObservationForAction(item, 'delivery-action', observation)).toEqual({ ...item, observation });

  expect(
    markUncertainResearchStatus({ action_id: 'research-action', status: 'research_preparation_incomplete' }),
  ).toEqual({ action_id: 'research-action', status: 'issued_outcome_uncertain' });
  expect(markUncertainResearchStatus({ action_id: 'research-action', status: 'reported' })).toEqual({
    action_id: 'research-action',
    status: 'reported',
  });

  const activation = { schema: 'InstructionActivationUse/v1' };
  const bindings = [{ instruction_id: 'stage-instruction' }];

  const request: SessionBridgeRequest = {
    schema: 'VidaSessionRequest/v1',
    run_id: 'development-run',
    workflow_id: 'development-workflow',
    wave_index: 0,
    action_id: 'a'.repeat(64),
    assignment_index: 0,
    stage_id: 'development-stage',
    role: 'developer',
    config_digest: 'b'.repeat(64),
    scope_digest: 'c'.repeat(64),
    bindings_manifest_ref: 'd'.repeat(64),
  };

  const described = describeIssuedAction(
    {
      request,
      issue_id: 'development-issue',
      research_activation: { use: activation },
    },
    new Map([[request.action_id, bindings]]),
    [{ id: 'development-stage', kind: 'develop' }],
  );

  expect(described).toMatchObject({
    issue_id: 'development-issue',
    instruction_activation: activation,
    instruction_bindings: bindings,
  });
  expect(described).not.toHaveProperty('research_instruction_activation');
  expect(described).not.toHaveProperty('research_instruction_bindings');
};

export {
  checkCompletedRelease,
  checkResearchReference,
  checkRecoveryOperation,
  checkHistoricalRelease,
  checkActionContext,
  checkScopedSnapshot,
  checkSelectors,
  checkReadonlyPlan,
  checkObservedFrontier,
  checkActionHelpers,
};
