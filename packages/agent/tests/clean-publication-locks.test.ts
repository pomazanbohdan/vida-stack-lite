import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  requireSafeRepositoryAccess,
  SafeRepositoryLockContentionError,
} from '../src/config/safe-repository-access.ts';
import {
  CONSUMER_CLEAN_INITIALIZATION_PENDING_PATH,
  PROJECT_INITIALIZATION_PATH,
  RUNTIME_INITIALIZATION_PATH,
} from '../src/config/project-paths.ts';
import {
  assertGateOnlyUnderInitAdmission,
  withCleanInitializationPublicationLocks,
  withExclusiveInitConfigAdmission,
  type InitConfigAdmissionProof,
} from '../src/config/storage-read-admission.ts';
import { deriveWorkspaceId } from '../src/workspace-identity.ts';

const receipts = [RUNTIME_INITIALIZATION_PATH, PROJECT_INITIALIZATION_PATH];

function fixture(prefix: string) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  mkdirSync(path.join(root, '.agent'));
  const workspace = deriveWorkspaceId('locks', root);
  const access = requireSafeRepositoryAccess(root);

  const expectReleased = async () => {
    for (const receipt of receipts)
      expect(await access.withExclusiveLockAsync(receipt, 'next binder', async () => receipt)).toBe(receipt);
  };

  return {
    root,
    workspace,
    access,
    expectReleased,
    marker: path.join(root, CONSUMER_CLEAN_INITIALIZATION_PENDING_PATH),
  };
}

test('clean publication holds both existing receipt locks under the live gate', async () => {
  const { root, workspace, access, expectReleased, marker } = fixture('vida-clean-locks-');
  let stale: InitConfigAdmissionProof | undefined;
  let publishCalls = 0;
  let competingCalls = 0;
  await withExclusiveInitConfigAdmission(root, workspace, async (proof) => {
    stale = proof;
    expect(() => assertGateOnlyUnderInitAdmission({ ...proof }, root, workspace)).toThrow(
      'invalid init/config admission proof',
    );
    expect(() => assertGateOnlyUnderInitAdmission(proof, path.dirname(root), workspace)).toThrow(
      'invalid init/config admission proof',
    );
    expect(() => assertGateOnlyUnderInitAdmission(proof, root, '0'.repeat(64))).toThrow(
      'invalid init/config admission proof',
    );
    assertGateOnlyUnderInitAdmission(proof, root, workspace);
    await withCleanInitializationPublicationLocks(proof, root, workspace, async () => {
      publishCalls++;

      const compete = () => {
        competingCalls++;
      };

      for (const receipt of receipts) {
        if (process.platform === 'linux') {
          // A nested async contender queues behind this callback on Linux.
          expect(() => access.withExclusiveLock(receipt, 'competing binder', compete)).toThrow(
            SafeRepositoryLockContentionError,
          );
        } else {
          await Promise.resolve(
            expect(
              access.withExclusiveLockAsync(receipt, 'competing binder', async () => compete()),
            ).rejects.toMatchObject({ code: 'file_lock_timeout' }),
          );
        }
      }

      expect(competingCalls).toBe(0);
      writeFileSync(marker, 'retained marker');
    });
    expect(publishCalls).toBe(1);
    await Promise.resolve(
      expect(
        withCleanInitializationPublicationLocks(proof, root, workspace, async () => {
          publishCalls++;
        }),
      ).rejects.toThrow('Clean initialization is pending'),
    );
    expect(publishCalls).toBe(1);
    expect(readFileSync(marker, 'utf8')).toBe('retained marker');
  });
  expect(() => assertGateOnlyUnderInitAdmission(stale!, root, workspace)).toThrow(
    'invalid init/config admission proof',
  );
  await expectReleased();
  console.info('Retained clean publication fixture: ' + root);
});

test('publication callback failure is not retried and retains its marker', async () => {
  const { root, workspace, expectReleased, marker } = fixture('vida-clean-lock-failure-');
  const failure = new Error('published callback failure');
  let calls = 0;
  await withExclusiveInitConfigAdmission(root, workspace, async (proof) => {
    await Promise.resolve(
      expect(
        withCleanInitializationPublicationLocks(proof, root, workspace, async () => {
          calls++;
          writeFileSync(marker, 'retained failure marker');
          throw failure;
        }),
      ).rejects.toBe(failure),
    );
    expect(calls).toBe(1);
    assertGateOnlyUnderInitAdmission(proof, root, workspace);
    expect(readFileSync(marker, 'utf8')).toBe('retained failure marker');
  });
  await expectReleased();
  console.info('Retained failed publication fixture: ' + root);
});
