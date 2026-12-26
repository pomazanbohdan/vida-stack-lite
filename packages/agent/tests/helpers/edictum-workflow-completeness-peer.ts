import { expect, mock } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import {
  createFileWorkflowHostCapability,
  type WorkflowApprovalBinding,
  type WorkflowHostCapability,
} from '../../src/governance/edictum-boundary.js';
import { createInitializedFixture, storePath, observedFailure } from './edictum-workflow-completeness-fixture.ts';
import * as repositoryAccess from '../../src/config/safe-repository-access.js';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';

const originalRepositoryAccess = Object.freeze({ ...repositoryAccess });

const safeAccessSpecifier = '../../src/config/safe-repository-access.ts';

async function collide(fixtureRoot: string, identityState: 'matching' | 'foreign') {
  const storeId = 'identity-peer-' + randomUUID();
  const principal = 'human:identity-peer-reviewer';

  const identityPath = path.join(storePath(fixtureRoot, storeId), '.identity.json');
  let armed = true;
  let intercepted = 0;
  let peerCapability: WorkflowHostCapability | undefined;
  let createPeer: (() => Promise<WorkflowHostCapability>) | undefined;
  let peerIdentityBytes: string | undefined;
  let nativeCollision: unknown;

  await mock.module(safeAccessSpecifier, () => ({
    ...originalRepositoryAccess,
    requireSafeRepositoryAccess: (...args: Parameters<typeof repositoryAccess.requireSafeRepositoryAccess>) => {
      const access = originalRepositoryAccess.requireSafeRepositoryAccess(...args);

      if (path.resolve(args[0]) !== path.resolve(fixtureRoot)) return access;
      const originalWrite = access.writeExclusiveAsync;

      return {
        ...access,
        writeExclusiveAsync: async (...writeArgs: Parameters<typeof access.writeExclusiveAsync>) => {
          if (!armed || path.resolve(writeArgs[0]) !== identityPath) return originalWrite(...writeArgs);
          armed = false;
          intercepted += 1;

          if (createPeer === undefined) throw new Error('peer workflow host factory was not prepared');
          peerCapability = await createPeer();
          peerIdentityBytes = readFileSync(identityPath, 'utf8');

          if (identityState === 'foreign') {
            const foreign: unknown = JSON.parse(peerIdentityBytes);

            if (!isRecord(foreign)) throw new Error('peer identity is not a record');
            foreign.store_id = 'foreign-store';
            // Simulate an actor replacing the identity in the observed create gap.
            await access.replaceAtomicAsync(
              identityPath,
              createHash('sha256').update(peerIdentityBytes).digest('hex'),
              JSON.stringify(foreign),
              'foreign identity fixture',
            );
            peerIdentityBytes = readFileSync(identityPath, 'utf8');
          }

          try {
            return await originalWrite(...writeArgs);
          } catch (error: unknown) {
            nativeCollision = error;
            throw error;
          }
        },
      };
    },
  }));

  createPeer = () => createFileWorkflowHostCapability(fixtureRoot, principal, storeId);

  const subject = await observedCapability(createFileWorkflowHostCapability(fixtureRoot, principal, storeId));
  const { subjectCapability, subjectFailure } = subject;
  expect(intercepted).toBe(1);
  expect(armed).toBe(false);
  expect(peerCapability).toBeDefined();
  expect(nativeCollision).toMatchObject({ code: 'EEXIST' });
  expect(peerIdentityBytes).toBeDefined();

  if (peerCapability === undefined || peerIdentityBytes === undefined)
    throw new Error('peer identity collision control did not capture its actual identity');
  const identityAfterSubject = readFileSync(identityPath, 'utf8');
  expect(identityAfterSubject).toBe(peerIdentityBytes);
  const identity: unknown = JSON.parse(identityAfterSubject);
  expect(identity).toMatchObject({
    schema: 'EdictumWorkflowApprovalStoreIdentity/v1',
    repository_root: path.resolve(fixtureRoot),
    store_id: identityState === 'foreign' ? 'foreign-store' : storeId,
  });

  if (identityState === 'foreign') {
    expect(subjectCapability).toBeUndefined();
    expect(subjectFailure).toBe(nativeCollision);
    expect(subjectFailure).toBeInstanceOf(Error);

    return;
  }

  expect(subjectFailure).toBeUndefined();

  if (subjectCapability === undefined) throw new Error('matching peer identity was not adopted');

  const binding: WorkflowApprovalBinding = {
    stage_id: 'identity-peer-stage',
    approval_id: 'identity-peer-' + randomUUID(),
    operation_hash: 'a'.repeat(64),
    tenant: 'identity-peer-tenant',
    project: 'identity-peer-project',
  };

  let peerApplyCalls = 0;
  await peerCapability.consumeApproval(binding, async () => {
    peerApplyCalls += 1;
  });
  expect(peerApplyCalls).toBe(1);
  let subjectReplayApplyCalls = 0;

  const { error: replayFailure } = await observedFailure(
    subjectCapability.consumeApproval(binding, async () => {
      subjectReplayApplyCalls += 1;
    }),
  );

  expect(replayFailure).toBeInstanceOf(Error);

  if (!(replayFailure instanceof Error)) throw new Error('shared identity generation did not reject replay');
  expect(replayFailure.message).toMatch(/replay/);
  expect(subjectReplayApplyCalls).toBe(0);
}

async function observedCapability(operation: Promise<WorkflowHostCapability>) {
  try {
    return { subjectCapability: await operation, subjectFailure: undefined };
  } catch (error) {
    return { subjectCapability: undefined, subjectFailure: error };
  }
}

export async function peer(identityState: 'matching' | 'foreign') {
  let fixtureRoot: string | undefined;
  let failure: { error: unknown } | undefined;
  let restoration: { error: unknown } | undefined;
  let passed = false;

  try {
    fixtureRoot = await createInitializedFixture((created) => {
      fixtureRoot = created;
    });
    await collide(fixtureRoot, identityState);
    passed = true;
  } catch (error) {
    failure = { error };
  } finally {
    try {
      await mock.module(safeAccessSpecifier, () => originalRepositoryAccess);

      const restored = await import('../../src/config/safe-repository-access.ts');

      expect(restored.requireSafeRepositoryAccess).toBe(originalRepositoryAccess.requireSafeRepositoryAccess);
    } catch (error) {
      restoration = { error };
    }

    completeOwnedCleanup(
      [
        () => {
          if (restoration) throw restoration.error;

          return undefined;
        },
        () => {
          if (!passed || restoration || fixtureRoot === undefined) {
            if (fixtureRoot !== undefined)
              process.stderr.write(`Retained failed identity-peer workflow fixture root: ${fixtureRoot}\n`);

            return undefined;
          }

          rmSync(fixtureRoot, { recursive: true, force: true });

          return undefined;
        },
      ],
      failure,
    );
  }

  if (failure) throw failure.error;
}
