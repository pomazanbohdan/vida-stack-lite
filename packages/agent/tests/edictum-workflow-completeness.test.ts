import { afterAll, describe, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { nativeNoFollowAvailable } from '../src/config/host-capability.js';
import { repositoryRoot, withProject } from './helpers/edictum-workflow-completeness-fixture.ts';
import { peer } from './helpers/edictum-workflow-completeness-peer.ts';
import * as policy from './helpers/edictum-workflow-completeness-policy.ts';
import * as configured from './helpers/edictum-workflow-completeness-configured.ts';
import * as files from './helpers/edictum-workflow-completeness-files.ts';
import * as commit from './helpers/edictum-workflow-completeness-commit.ts';

afterAll(() => rmSync(repositoryRoot, { recursive: true, force: true }));

describe('configured Edictum workflow completeness', () => {
  for (const [title, check] of [
    ['zero-tool boundary retains exit evidence requirements', policy.exitRequired],
    ['zero-tool stage without a boundary admits arbitrary tools', policy.openStage],
    ['direct result validation rejects foreign inputs and retains an ungated terminal stage', policy.ungated],
    ['policy workflow rejects an empty public definition', policy.empty],
    ['policy completion preserves a previously recorded stage in a loaded SDK snapshot', policy.loadedSnapshot],
    ['policy evaluation rejects a suspended SDK resume that processes a different command', policy.differentCommand],
    ['policy workflow gates, completes, rewinds, and replays terminal evidence', policy.terminal],
    ['direct workflow controls preserve gate decisions and clear only rewound evidence', configured.rewind],
    ['valid workflow advances through both approvals and result stages', configured.advance],
    [
      'terminal acceptance rejects missing configured stage evidence and accepts exact completion evidence',
      configured.acceptance,
    ],
    ['approval receipt shape, identity, binding, expiry, and digest are enforced', configured.receiptValidation],
    ['approval consumption retries failed application and rejects replay', configured.retry],
    ['write result normalization accepts optional evidence and rejects wrong accepted type', configured.optional],
    ['result evidence is accepted only for a configured stage and one of its tools', configured.evidence],
    ['SDK timestamp failure fences the policy snapshot and prevents later session reuse', policy.timestamp],
    ['policy workflow enforces the result evidence capacity and fences the failed session', policy.capacity],
    ['workflow command validation rejection preserves its snapshot and recovers the serial queue', configured.queue],
  ] as const)
    test(title, () => check());

  test('shared tool results satisfy only their own stage and survive a later reset', policy.sharedTool);

  test('the configured required stage list changes terminal acceptance behavior', () =>
    withProject(configured.required));
  test('workflow capability, root, session, and write bindings fail closed', configured.capability);
  test.skipIf(!nativeNoFollowAvailable)(
    'test workflow host issuer omits configuration binding on an unconfigured real root',
    () => files.temporary('configless', files.configless),
  );

  for (const [title, check] of [
    ['workflow rejects configuration drift after composition', configured.drift],
    ['workflow fences awaited runtime operations and rolls back stale approval', configured.rollback],
  ] as const)
    test(title, () => withProject(check));

  test.skipIf(!nativeNoFollowAvailable)(
    'file workflow capability persists approval consumption and replay fencing',
    () => files.persistence(),
  );

  for (const identityState of ['matching', 'foreign'] as const)
    test.skipIf(!nativeNoFollowAvailable)(
      `file workflow host checks a ${identityState} store identity after a real peer exclusive write`,
      () => peer(identityState),
    );
  test.skipIf(!nativeNoFollowAvailable)(
    'file workflow aborts a failed application, retries the same binding, then denies replay',
    () =>
      files.temporary('', async (root) => {
        const { firstFence, applied } = await files.abortRetry(root);
        expect(applied.fencing_token).toEqual(expect.any(String));
        expect(applied.fencing_token).not.toBe(firstFence);
        expect(applied.terminal_at).toEqual(expect.any(String));
      }),
  );
  test.skipIf(!nativeNoFollowAvailable)(
    'file workflow denies malformed persisted marker reads without changing their bytes',
    () => commit.malformed(),
  );
  test.skipIf(!nativeNoFollowAvailable)('test file workflow issuer defaults authorize one valid consumption', () =>
    files.temporary('default', files.defaults),
  );
  test.skipIf(!nativeNoFollowAvailable)(
    'file workflow reads the exclusive commit-unknown fallback and fences replay',
    () => commit.fallback(false),
  );
  test.skipIf(!nativeNoFollowAvailable)('file workflow reports when both commit-unknown recovery writes fail', () =>
    commit.fallback(true),
  );
  test.skipIf(!nativeNoFollowAvailable)('durable workflow consumption records commit-unknown and fences replay', () =>
    commit.durable(),
  );
  test('workflow proof composition is failure-atomic and single-use after success', files.proof);
  test.skipIf(!nativeNoFollowAvailable)(
    'composition proof binds a native HostState workflow capability and consumes approval once',
    () => files.temporary('native', files.native),
  );
});
