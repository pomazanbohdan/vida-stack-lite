import { expect } from 'bun:test';
import { readFileSync, existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { configuredContextForStage } from '../../src/orchestration/mastra-session-bridge.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import {
  checkedString,
  databaseState,
  expectMissingFixtureContextRead,
  firstConfiguredContext,
  firstJournalItem,
  firstOriginalContext,
  fixtureContextPath,
  fixtureOriginalContexts,
  historicalFixture,
  parseFixtureJson,
  recoveryFixture,
  requiredElement,
  requiredSourceScope,
  resignFixtureContext,
  run,
  sha,
} from './runtime-config-rebind-fixture.ts';
import type { FixtureDatabaseState, FixtureJournal, FixtureOriginalContext } from './runtime-config-rebind-fixture.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';

function captureRecoveryEngine(root: string) {
  const engine = path.join(root, '.agent/work/mastra-workflows.v1.sqlite');
  const engineBefore = readFileSync(engine);

  return () => expect(readFileSync(engine).equals(engineBefore)).toBe(true);
}

function captureContextPaths(root: string, paths: Set<string>) {
  const snapshots = [...paths].map((relative) => {
    const file = path.join(root, relative);

    return { file, bytes: existsSync(file) ? readFileSync(file) : null };
  });

  return () => {
    for (const { file, bytes } of snapshots) {
      expect(existsSync(file), file).toBe(bytes !== null);

      if (bytes !== null) expect(readFileSync(file).equals(bytes), file).toBe(true);
    }
  };
}

function captureHistoricalFiles(root: string, state: FixtureJournal, ...extras: string[]) {
  const expectEngineUnchanged = captureRecoveryEngine(root);

  const expectPathsUnchanged = captureContextPaths(
    root,
    new Set([
      'agent-runtime.config.v1.yaml',
      'baseline.yaml',
      '.agent/runtime-initialization.v1.json',
      'AGENT.sidecar.md',
      fixtureContextPath,
      '.codex/skills/historical-review/SKILL.md',
      ...extras,
      ...requiredSourceScope(state).entries.map((entry) => entry.path),
    ]),
  );

  return () => {
    expectEngineUnchanged();
    expectPathsUnchanged();
  };
}

function expectPopulatedContext(
  configuredContexts: Parameters<typeof firstConfiguredContext>[0],
  checkLocation = true,
) {
  expect(configuredContexts).toHaveLength(1);
  const configuredContext = firstConfiguredContext(configuredContexts);
  expect(configuredContext.entries.map((entry) => entry.kind)).toEqual(['local', 'local', 'skill']);

  if (checkLocation)
    expect(configuredContext.entries.find((entry) => entry.id === 'fixture-context')?.location).toBe(
      fixtureContextPath,
    );
  expect(
    configuredContext.entries.every((entry) => isStringValue(entry.content) && entry.content.trim().length > 0),
  ).toBe(true);
}

function reviewReservations(snapshot: FixtureDatabaseState) {
  return snapshot.agent_host_governance.filter(
    (row) => row.store_id === 'vida-recovery-reviews' && row.kind === 'operation',
  );
}

function expectHostUnchanged(before: FixtureDatabaseState, after: FixtureDatabaseState) {
  expect(after.agent_host_state).toEqual(before.agent_host_state);
  expect(after.agent_host_mastra_session_ledger).toEqual(before.agent_host_mastra_session_ledger);
}

function expectOnlyReview(before: FixtureDatabaseState, after: FixtureDatabaseState) {
  const reviewRows = reviewReservations(after);
  expectHostUnchanged(before, after);
  expect(after.agent_host_governance.filter((row) => row.store_id !== 'vida-recovery-reviews')).toEqual(
    before.agent_host_governance.filter((row) => row.store_id !== 'vida-recovery-reviews'),
  );
  expect(reviewRows).toHaveLength(1);

  return reviewRows;
}

function configuredReview(options: { markerlessExcerpt?: boolean; aggregateContext?: boolean } = {}) {
  const fixtureData = recoveryFixture({ configuredContext: true, ...options });

  return {
    ...fixtureData,
    originalContexts: fixtureOriginalContexts(fixtureData.state, fixtureData.configuredContexts),
  };
}

async function prepareEditedReview() {
  const { f, input, call, observation, originalContexts } = configuredReview();
  const localPath = path.join(f.root, fixtureContextPath);
  f.put(fixtureContextPath, readFileSync(localPath, 'utf8') + '\nCurrent Source edit before prepare.\n');

  const prepared = await call('prepare', { ...input, originalContexts }),
    resumed = { ...input, originalContexts, request: prepared.request };

  const editAfterPrepare = () => {
    f.put(fixtureContextPath, readFileSync(localPath, 'utf8') + '\nConcurrent Source edit after prepare.\n');
  };

  return { f, input, call, observation, prepared, resumed, editAfterPrepare };
}

async function expectDeniedPreparation(review: ReturnType<typeof configuredReview>, expectedReason: string | null) {
  const { f, input, call, originalContexts } = review;
  const before = databaseState(f);
  const expectEngineUnchanged = captureRecoveryEngine(f.root);
  const denied = expect(call('prepare', { ...input, originalContexts })).rejects;

  if (expectedReason) await Promise.resolve(denied.toThrow(expectedReason));
  else await Promise.resolve(denied.toThrow());
  expect(databaseState(f)).toEqual(before);
  expectEngineUnchanged();
}

function configuredRoute(route: string) {
  return route === 'owner inspect'
    ? historicalFixture('completed_readonly', { configuredContext: true })
    : recoveryFixture({ configuredContext: true });
}

function omitFixtureContext(target: string) {
  return target.replace(
    /(^        context_source_ids:\r?\n          - project-context\r?\n)          - fixture-context\r?\n/m,
    '$1',
  );
}

const executorDeltaError =
  'vida runtime-config rebind: only requested executor model/reasoning or the approved prewriter workflow template delta may change';

const rebuildContext = async () => {
  const { f, args, state, configuredContexts } = historicalFixture('completed_readonly', { configuredContext: true });
  expectPopulatedContext(configuredContexts);

  const before = databaseState(f);
  const assertFilesUnchanged = captureHistoricalFiles(f.root, state);

  const result = await run(args('inspect'));
  expect(result.status).toBe('historical_owner_release_inspected');
  expect(result.caller_identity_authenticated).toBe(false);
  expect(databaseState(f)).toEqual(before);
  assertFilesUnchanged();
};

const reserveReview = async () => {
  const { f, call, state, configuredContexts } = recoveryFixture({ configuredContext: true });
  expectPopulatedContext(configuredContexts);

  const before = databaseState(f);
  const assertFilesUnchanged = captureHistoricalFiles(f.root, state);

  const prepared = await call('prepare');
  expect(prepared.status).toBe('reserved');
  expect(prepared.operation.status).toBe('reserved');
  expect(prepared.native_dispatch_performed).toBe(false);
  expect(prepared.rights_granted).toBe(false);
  expect(prepared.runtime_acceptance).toBe(false);

  const reviewRows = expectOnlyReview(before, databaseState(f));
  const reviewRow = requiredElement(reviewRows, 0, 'reserved recovery review operation');
  expect(parseFixtureJson(checkedString(reviewRow.payload, 'reserved review operation payload'))).toMatchObject({
    schema: 'OperationReservation/v1',
    store_id: 'vida-recovery-reviews',
    status: 'reserved',
    operation_key: prepared.operation.operation_key,
  });
  assertFilesUnchanged();
};

const keepOriginal = async () => {
  const { f, input, call, observation, state, originalContexts } = configuredReview();

  expect(originalContexts).toHaveLength(1);

  const originalBody = structuredClone(firstOriginalContext(originalContexts).context),
    originalLocalEntry = originalBody.entries.find((entry) => entry.kind === 'local');

  if (!originalLocalEntry || !isStringValue(originalLocalEntry.content))
    throw Error('Original local context fixture has no retained text');

  const originalText = originalLocalEntry.content,
    localPath = path.join(f.root, fixtureContextPath),
    skillPath = path.join(f.root, '.codex/skills/historical-review/SKILL.md');

  f.put(fixtureContextPath, readFileSync(localPath, 'utf8') + '\nCurrent Source edit before review preparation.\n');
  f.put(
    '.codex/skills/historical-review/SKILL.md',
    readFileSync(skillPath, 'utf8') + '\nCurrent skill edit before review preparation.\n',
  );

  const currentSource = snapshotDeclaredSources(
      requireSafeRepositoryAccess(f.root),
      requiredSourceScope(state).entries.map((entry) => entry.path),
    ),
    before = databaseState(f),
    expectEngineUnchanged = captureRecoveryEngine(f.root),
    prepared = await call('prepare', { ...input, originalContexts });

  expect(prepared.status).toBe('reserved');
  expect(prepared.native_dispatch_performed).toBe(false);
  expect(prepared.rights_granted).toBe(false);
  expect(prepared.runtime_acceptance).toBe(false);
  expect(prepared.request.source).toEqual(currentSource);
  expect(prepared.request).not.toHaveProperty('originalContexts');
  expect(JSON.stringify(prepared.request)).not.toContain(originalText);
  const resumed = { ...input, originalContexts, request: prepared.request };
  expect((await call('begin', resumed)).status).toBe('commit_unknown');

  const observed = observation(prepared.operation),
    completed = await call('complete', { ...resumed, observation: observed });

  expect(completed.status).toBe('applied');
  expect(completed.native_dispatch_performed).toBe(false);
  expect(completed.rights_granted).toBe(false);
  expect(completed.runtime_acceptance).toBe(false);
  expect((await call('complete', { ...resumed, observation: observed })).operation).toEqual(completed.operation);

  const after = databaseState(f);
  expectOnlyReview(before, after);
  expectEngineUnchanged();
  expect(JSON.stringify(after)).not.toContain(originalText);
};

const acceptMarker = async () => {
  const { f, input, call, originalContexts } = configuredReview({ markerlessExcerpt: true }),
    entry = firstOriginalContext(originalContexts).context.entries.find(
      (candidate) => candidate.id === 'fixture-context',
    );

  if (entry === undefined) throw Error('Fixture context entry is missing');
  expect(entry.truncated).toBe(true);
  expect(entry.content).toHaveLength(8192);
  expect(entry.content).not.toContain('[middle omitted; read source for complete content]');
  f.put(fixtureContextPath, 'Current project context after the original request.\n');

  const before = databaseState(f),
    expectEngineUnchanged = captureRecoveryEngine(f.root),
    substituted = structuredClone(originalContexts);

  const substitutedFirst = firstOriginalContext(substituted),
    substitutedEntry = substitutedFirst.context.entries.find((candidate) => candidate.id === 'fixture-context');

  if (substitutedEntry === undefined) throw Error('Substitution context entry is missing');
  substitutedEntry.content = 'Substituted excerpt';
  substitutedFirst.context = resignFixtureContext(substitutedFirst.context);
  await Promise.resolve(
    expect(call('prepare', { ...input, originalContexts: substituted })).rejects.toThrow(
      'historical original configured requests differ',
    ),
  );
  expect(databaseState(f)).toEqual(before);
  const prepared = await call('prepare', { ...input, originalContexts });
  expect(prepared.status).toBe('reserved');
  expect(prepared.rights_granted).toBe(false);
  expect(prepared.request).not.toHaveProperty('originalContexts');
  const after = databaseState(f);
  expectHostUnchanged(before, after);
  expectEngineUnchanged();

  const changedRequest = {
    ...structuredClone(prepared.request),
    expectedWork: {
      ...prepared.request.expectedWork,
      revision: prepared.request.expectedWork.revision + 1,
    },
  };

  await Promise.resolve(
    expect(call('inspect', { ...input, originalContexts, request: changedRequest })).rejects.toThrow(
      /retained recovery request changed/,
    ),
  );
  expect(databaseState(f)).toEqual(after);
  expect((await call('inspect', { ...input, originalContexts, request: prepared.request })).status).toBe('reserved');
};

const retainReviewUnknown = async () => {
  const { f, input, call, observation, prepared, resumed, editAfterPrepare } = await prepareEditedReview();
  expect((await call('begin', resumed)).status).toBe('commit_unknown');
  const afterBegin = databaseState(f);
  await Promise.resolve(expect(call('inspect', { ...input, request: prepared.request })).rejects.toThrow());
  expect(databaseState(f)).toEqual(afterBegin);
  await Promise.resolve(expect(call('begin', resumed)).rejects.toThrow(/reissue forbidden/));
  expect(databaseState(f)).toEqual(afterBegin);
  editAfterPrepare();
  const inspected = await call('inspect', resumed);
  expect(inspected.status).toBe('commit_unknown');
  expect(inspected.request).toEqual(prepared.request);
  expect(inspected.rights_granted).toBe(false);
  expect(inspected.runtime_acceptance).toBe(false);
  expect(databaseState(f)).toEqual(afterBegin);
  await Promise.resolve(
    expect(call('complete', { ...resumed, observation: observation(prepared.operation) })).rejects.toThrow(
      /retained recovery request changed|source scope changed/,
    ),
  );
  expect(databaseState(f)).toEqual(afterBegin);
};

const denySourceDrift = async () => {
  const { f, call, resumed, editAfterPrepare } = await prepareEditedReview();
  const afterPrepare = databaseState(f);
  editAfterPrepare();
  await Promise.resolve(
    expect(call('begin', resumed)).rejects.toThrow(/retained recovery request changed|source scope changed/),
  );
  expect(databaseState(f)).toEqual(afterPrepare);
};

const rejectContext = async (
  _name: string,
  mutate: (contexts: FixtureOriginalContext[]) => void,
  expectedReason: string | null,
) => {
  const review = configuredReview();
  mutate(review.originalContexts);
  await expectDeniedPreparation(review, expectedReason);
};

const rejectAggregate = async () => {
  const review = configuredReview({ aggregateContext: true }),
    first = firstOriginalContext(review.originalContexts),
    context = first.context;

  expect(context.entries).toHaveLength(5);

  for (const entry of context.entries) {
    expect(['local', 'skill']).toContain(entry.kind);
    entry.bytes = 65536;
    entry.truncated = true;
  }

  first.context = resignFixtureContext(context);

  await expectDeniedPreparation(review, 'original configured context exceeds aggregate limit');
};

const rejectEvidence = async () => {
  const { f, input, call, originalContexts } = configuredReview(),
    oversized = { ...input, originalContexts, padding: 'x'.repeat(262145) },
    before = databaseState(f);

  await Promise.resolve(expect(call('prepare', oversized)).rejects.toThrow(/caller-history export exceeds bound/));
  expect(databaseState(f)).toEqual(before);
};

const rejectTool = async () => {
  const { f, input, call, originalContexts } = configuredReview();
  f.put('agent-runtime.config.v1.yaml', omitFixtureContext(f.target));
  const before = databaseState(f);
  await Promise.resolve(expect(call('prepare', { ...input, originalContexts })).rejects.toThrow(executorDeltaError));
  expect(databaseState(f)).toEqual(before);
};

const rejectDescriptor = () => {
  const { f, state, configuredContexts } = historicalFixture('completed_readonly', { configuredContext: true });

  const request = firstJournalItem(state).request,
    context = { work_id: state.work_id, attempt: state.attempt, scope_digest: request.scope_digest },
    current = loadRuntimeConfig(f.root),
    expectEngineUnchanged = captureRecoveryEngine(f.root),
    contextPath = path.join(f.root, fixtureContextPath),
    originalContextBytes = readFileSync(contextPath),
    before = databaseState(f),
    receiptBefore = readFileSync(path.join(f.root, '.agent/runtime-initialization.v1.json')),
    protectedPaths = [
      'agent-runtime.config.v1.yaml',
      'baseline.yaml',
      'AGENT.sidecar.md',
      '.codex/skills/historical-review/SKILL.md',
      'release.json',
      ...requiredSourceScope(state)
        .entries.map((entry) => entry.path)
        .filter((relative) => relative !== fixtureContextPath),
    ],
    expectPathsUnchanged = captureContextPaths(f.root, new Set(protectedPaths));

  const configuredContext = configuredContexts[0];

  if (configuredContext === undefined) throw Error('Configured context fixture is missing');
  expect(configuredContext.entries.find((entry) => entry.id === 'fixture-context')?.sha256).toBe(
    sha(originalContextBytes),
  );
  expect(runtimeConfigDigest(current)).not.toBe(request.config_digest);
  rmSync(contextPath);
  let contextReadFailure;

  try {
    configuredContextForStage(f.root, current, request.workflow_id, request.stage_id, context);
  } catch (error) {
    contextReadFailure = error;
  }

  expectMissingFixtureContextRead(contextReadFailure, `configured context ${fixtureContextPath}`, contextPath);
  expect(databaseState(f)).toEqual(before);
  expectEngineUnchanged();
  expect(readFileSync(path.join(f.root, '.agent/runtime-initialization.v1.json')).equals(receiptBefore)).toBe(true);
  expect(existsSync(contextPath)).toBe(false);

  expectPathsUnchanged();
};

export {
  rebuildContext,
  reserveReview,
  keepOriginal,
  acceptMarker,
  retainReviewUnknown,
  denySourceDrift,
  rejectContext,
  rejectAggregate,
  rejectEvidence,
  rejectTool,
  rejectDescriptor,
  configuredRoute,
  expectPopulatedContext,
  captureHistoricalFiles,
  omitFixtureContext,
  reviewReservations,
  executorDeltaError,
  captureRecoveryEngine,
  expectHostUnchanged,
};
