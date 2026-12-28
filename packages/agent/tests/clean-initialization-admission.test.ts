import { withRetainedRoot } from './helpers/retained-root.ts';
import { expect, test } from 'bun:test';
import { lstatSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import {
  assertCleanInitializationHostAdmission as assertHost,
  withCleanInitializationHostAdmission as admit,
  type CleanInitializationHostAdmissionRequest as Request,
  type CleanInitializationHostAdmissionCapability as Capability,
} from '../src/config/clean-initialization-admission.ts';
import { expectRejection, rejectionReason } from './helpers/expect-rejection.ts';
import {
  type HostFixture,
  withNativeHostFence,
  hostRelative,
  workflowRelative,
  hostBinding,
  digest,
  failCapturedSourceClose,
  replaceHost,
  withFreshFixture,
  pendingPath,
  writePending,
  v1PendingBytes,
  v2PendingBytes,
} from './helpers/clean-initialization-admission-fixture.ts';
import { decodeCleanInitializationOperationV2 } from '../bin/consumer-clean-initialization-v2.ts';
import { openBunSqliteClient } from '../src/orchestration/bun-sqlite-client.ts';
import {
  acquireStorageReadAdmission,
  assertInitConfigAdmission,
  withCleanInitializationEffectLocks,
  withCleanInitializationPublicationLocks,
  withExclusiveInitConfigAdmission,
  withExclusiveStorageInitConfigAdmission,
} from '../src/config/storage-read-admission.ts';
import type { InitConfigAdmissionProof } from '../src/config/storage-read-admission.ts';
import { initializeProject } from '../bin/init.ts';
import { retryPendingWorkspaceDatabaseCloses } from '../src/config/workspace-database-raw.ts';

function request<T>(fixture: HostFixture, operation: Request<T>['operation']): Request<T> {
  return {
    repositoryRoot: fixture.root,
    workspaceId: digest,
    operationId: hostBinding.operation_id,
    expectedFenceBinding: hostBinding,
    receipt: fixture.receipt,
    hostRelative,
    workflowRelative,
    closeHostOwner: fixture.closeHostOwner,
    operation,
  };
}

async function refused(fixture: HostFixture, changes: Partial<Request<void>>, expectedCloses: number) {
  let closes = 0;
  let operations = 0;

  const input = request(fixture, async () => {
    operations += 1;
  });

  const failure = await rejectionReason(
    admit({
      ...input,
      ...changes,
      closeHostOwner() {
        closes += 1;
        (changes.closeHostOwner ?? fixture.closeHostOwner)();
      },
    }),
  );

  if (!(failure instanceof Error)) throw new Error('Expected admission error', { cause: failure });
  expect(closes).toBe(expectedCloses);
  expect(operations).toBe(0);

  return failure;
}

test('native held Host admission rechecks the real fence under one exclusive gate and expires its callback capability', async () => {
  await withNativeHostFence(async (fixture) => {
    const { root } = fixture;
    const id = hostBinding.operation_id;
    let calls = 0;

    const captured = await admit(
      request(fixture, async (capability) => {
        calls += 1;
        assertHost(capability, root, digest, id);
        expect(() => assertHost(capability, root + '-replaced', digest, id)).toThrow(/root/u);
        expect(() => assertHost(capability, root, 'f'.repeat(64), id)).toThrow();
        expect(() => assertHost(capability, root, digest, id + '-other')).toThrow(/operation/u);

        return capability;
      }),
    );

    expect(calls).toBe(1);
    expect(() => assertHost(captured, root, digest, id)).toThrow(/expired/u);
    expect(() => assertHost({ schema: 'VidaCleanInitializationHostAdmission/v1' }, root, digest, id)).toThrow(
      /forged/u,
    );
  });
});

test('native Host admission refuses a replaced Host file between receipt checks', async () => {
  await withNativeHostFence(async (fixture) => {
    const reason = await refused(
      fixture,
      {
        closeHostOwner() {
          fixture.closeHostOwner();
          replaceHost(fixture.root);
        },
      },
      1,
    );

    expect(reason.message).toMatch(/identity/u);
  });
});

test('native Host capability rejects a replaced Host path during callback', async () => {
  await withNativeHostFence(async (fixture) => {
    let replaced = false;
    await expectRejection(
      admit(
        request(fixture, async (capability) => {
          replaceHost(fixture.root);
          replaced = true;
          assertHost(capability, fixture.root, digest, hostBinding.operation_id);
        }),
      ),
      /identity/u,
    );
    expect(replaced).toBe(true);
  });
});

test('native Host admission refuses a mismatched fence binding before owner close or operation', async () => {
  await withNativeHostFence(async (fixture) => {
    const expectedFenceBinding = { ...hostBinding, request_digest: '9'.repeat(64) };
    expect((await refused(fixture, { expectedFenceBinding }, 0)).message).toMatch(/binding/u);
    expect((await refused(fixture, { operationId: 'foreign-operation' }, 0)).message).toMatch(/binding operation/u);
    let reads = 0;

    const accessorBinding = {
      ...hostBinding,
      get operation_id() {
        reads++;

        return hostBinding.operation_id;
      },
    };

    const error = await refused(fixture, { expectedFenceBinding: accessorBinding }, 0);
    expect(reads).toBe(0);
    expect(error.message).toContain('non-canonical property descriptor');
    await refused(fixture, { workspaceId: 'f'.repeat(64) }, 0);
  });
});

test('native Host admission refuses a receipt from another real Host root', async () => {
  await withNativeHostFence((local) =>
    withNativeHostFence(async (foreign) => {
      await refused(local, { receipt: foreign.receipt }, 0);
    }),
  );
});

test('native Host admission preserves a caller owner-close failure before operation', async () => {
  await withNativeHostFence(async (fixture) => {
    const failure = new Error('exact Host owner close failed');
    expect(
      await refused(
        fixture,
        {
          closeHostOwner() {
            throw failure;
          },
        },
        1,
      ),
    ).toBe(failure);
  });
});

test('native Host source close failure retains the captured gate owner until native retry completes', async () => {
  await withNativeHostFence(async (fixture) => {
    const fault = failCapturedSourceClose();

    try {
      await refused(fixture, { closeHostOwner: () => fault.closeOwner(fixture.closeHostOwner) }, 1);
      expect(fault.injected()).toBe(true);
    } finally {
      fault.restore();
    }

    retryPendingWorkspaceDatabaseCloses();
    acquireStorageReadAdmission(fixture.root, digest, hostRelative).close();
  });
});

test('native Host admission refuses a stale generation receipt before owner close or operation', async () => {
  await withNativeHostFence(async (fixture) => {
    const { receipt } = fixture;
    const { fence } = receipt;

    for (const update of [{ generation: fence.generation + 1 }, { status: 'released' }] as const) {
      await refused(fixture, { receipt: { ...receipt, fence: { ...fence, ...update } } }, 0);
    }
  });
});

test('native Host admission fails before operation when another real storage reader holds the gate', async () => {
  await withNativeHostFence(async (fixture) => {
    const reader = acquireStorageReadAdmission(fixture.root, digest, hostRelative);

    try {
      await refused(fixture, {}, 1);
    } finally {
      reader.close();
    }
  });
});

test('native Host admission drains the exact local workflow client before exclusive entry', async () => {
  await withNativeHostFence(async (fixture) => {
    const client = openBunSqliteClient(fixture.root, workflowRelative, digest);
    const close = client.close.bind(client);
    let closes = 0;
    client.close = () => {
      closes += 1;

      return close();
    };

    try {
      const result = await admit(
        request(fixture, async (capability) => {
          expect(closes).toBe(1);
          assertHost(capability, fixture.root, digest, hostBinding.operation_id);

          return 'admitted';
        }),
      );

      expect(result).toBe('admitted');
      expect(closes).toBe(1);
    } finally {
      if (!closes) await close();
    }
  });
});

test('native Host admission preserves callback failure and releases captured source custody', async () => {
  await withNativeHostFence(async (fixture) => {
    const failure = new Error('clean-init operation callback failed');
    let escaped: Capability | undefined;

    const result = admit(
      request(fixture, async (capability) => {
        escaped = capability;
        throw failure;
      }),
    );

    expect(await rejectionReason(result)).toBe(failure);
    const captured = escaped;

    if (!captured) throw new Error('Expected operation capability');
    expect(() => assertHost(captured, fixture.root, digest, hostBinding.operation_id)).toThrow(/expired/u);
    acquireStorageReadAdmission(fixture.root, digest, hostRelative).close();
  });
});

function agentEntries(root: string): string[] {
  return readdirSync(path.join(root, '.agent')).sort();
}

test('joins the verifier result to a live exclusive init/config proof', async () => {
  await withFreshFixture('clean-init-admission-', async (root) => {
    const workspaceId = digest;
    let expired: (() => void) | undefined;
    let verifierOwner: { captureSource(database: import('bun:sqlite').Database): void } | undefined;
    const verifierResult = Symbol('verifier-result');
    let verified = false;
    await withExclusiveStorageInitConfigAdmission(
      root,
      workspaceId,
      (sourceOwner) => {
        verified = true;
        verifierOwner = sourceOwner;

        return verifierResult;
      },
      async (proof) => {
        expired = proof.assertActive;
        expect(verified).toBe(true);
        expect(proof.fence).toBe(verifierResult);
        const observedVerifierOwner = verifierOwner;

        if (!observedVerifierOwner) throw new Error('Expected the verifier source owner to be captured');
        expect(proof.captureSource === observedVerifierOwner.captureSource).toBe(true);
        assertInitConfigAdmission(proof, root, workspaceId);
        await Promise.resolve();
        proof.assertActive();
        expect(() => assertInitConfigAdmission(proof, root, 'b'.repeat(64))).toThrow();
      },
    );
    expect(() => expired?.()).toThrow('exclusive admission capability expired');
    expect(() => assertInitConfigAdmission({ assertActive: () => undefined }, root, workspaceId)).toThrow(
      'invalid init/config admission proof',
    );
  });
});

const op = 'op-effect-lock';

type Image = (root: string) => Buffer;

const legacy: Image = (root) => v1PendingBytes(root, digest, op);
const malformed = () => Buffer.from('{ invalid');
const foreign: Image = (root) => v2PendingBytes(path.join(root, 'foreign-root'), digest, op);
const valid: Image = (root) => v2PendingBytes(root, digest, op);

async function unchanged(root: string, bytes: Buffer, run: () => Promise<void>) {
  const file = writePending(root, bytes);
  const before = agentEntries(root);
  await run();
  expect(readFileSync(file).equals(bytes)).toBe(true);
  expect(agentEntries(root)).toEqual(before);
}

async function denyEffect(root: string, bytes: Buffer) {
  let calls = 0;
  await withExclusiveInitConfigAdmission(root, digest, async (proof) => {
    await expectRejection(
      withCleanInitializationEffectLocks(
        proof,
        root,
        digest,
        op,
        bytes,
        decodeCleanInitializationOperationV2,
        async () => {
          calls += 1;
        },
      ),
    );
  });
  expect(calls).toBe(0);
}

async function rejectImages(images: Image[]) {
  for (const image of images) {
    await withFreshFixture('clean-init-invalid-', async (root) => {
      const bytes = image(root);
      await unchanged(root, bytes, () => denyEffect(root, Buffer.from(bytes)));
    });
  }
}

test('initial journal publication still refuses every present pending image', async () => {
  for (const image of [valid, legacy, malformed, foreign]) {
    await withFreshFixture('clean-init-publication-lock-', (root) =>
      unchanged(root, image(root), async () => {
        let calls = 0;
        await withExclusiveInitConfigAdmission(root, digest, async (proof) => {
          await expectRejection(
            withCleanInitializationPublicationLocks(proof, root, digest, async () => {
              calls += 1;
            }),
            'Clean initialization is pending',
          );
        });
        expect(calls).toBe(0);
      }),
    );
  }
});

test('effect locks admit only the exact own v2 image and snapshot caller bytes', async () => {
  await withFreshFixture('clean-init-effect-lock-', (root) =>
    unchanged(root, valid(root), async () => {
      const callerBytes = valid(root);
      await withExclusiveInitConfigAdmission(root, digest, async (proof) => {
        const effect = withCleanInitializationEffectLocks(
          proof,
          root,
          digest,
          op,
          callerBytes,
          decodeCleanInitializationOperationV2,
          async (operation) => {
            expect(operation).toMatchObject({ operation_id: op, root, workspace_id: digest });

            return operation.phase;
          },
        );

        callerBytes[0] = callerBytes[0]! ^ 0xff;
        expect(await effect).toBe('intent');
      });
    }),
  );
});

test('effect locks refuse a changed pending-byte preimage without effects', async () => {
  await withFreshFixture('clean-init-effect-bytes-', async (root) => {
    const original = valid(root);
    await unchanged(root, Buffer.concat([original, Buffer.from('\n')]), () => denyEffect(root, original));
  });
});

test('effect locks refuse foreign root, workspace, or operation bindings', async () => {
  await rejectImages([
    foreign,
    (root) => v2PendingBytes(root, 'b'.repeat(64), op),
    (root) => v2PendingBytes(root, digest, 'op-foreign'),
  ]);
});

test('effect locks refuse invalid and legacy v1 journals without effects', async () => {
  await rejectImages([malformed, legacy]);
});

test('effect locks refuse unreadable pending paths without effects', async () => {
  await withFreshFixture('clean-init-unreadable-', async (root) => {
    const absolute = path.join(root, pendingPath);
    mkdirSync(absolute, { recursive: true });
    const before = agentEntries(root);
    await denyEffect(root, Buffer.from('{}'));
    expect(lstatSync(absolute).isDirectory()).toBe(true);
    expect(agentEntries(root)).toEqual(before);
  });
});

test('effect locks refuse forged and expired proofs without effects', async () => {
  await withFreshFixture('clean-init-effect-proof-', (root) =>
    unchanged(root, valid(root), async () => {
      let calls = 0;

      const denied = (proof: InitConfigAdmissionProof) =>
        expectRejection(
          withCleanInitializationEffectLocks(
            proof,
            root,
            digest,
            op,
            valid(root),
            decodeCleanInitializationOperationV2,
            async () => {
              calls += 1;
            },
          ),
          'invalid init/config admission proof',
        );

      const expired = await withExclusiveInitConfigAdmission(root, digest, async (proof) => {
        await denied({ assertActive: () => undefined });

        return proof;
      });

      await denied(expired);
      expect(calls).toBe(0);
    }),
  );
});

test('ordinary initializeProject refuses executorModel before any project file effects', async () => {
  await withRetainedRoot(
    'clean-init-executor-model-',
    'Retained failed clean-init executor-model fixture: ',
    async (root) => {
      const entriesBefore = readdirSync(root).sort();

      const request = {
        projectRoot: root,
        repository: 'clean-init-executor-boundary',
        projectMappings: ['executor-boundary=.'],
        executorModel: 'swe-2-flash-medium',
      };

      const failure = await rejectionReason(initializeProject(request));
      expect(failure).toBeInstanceOf(Error);
      expect(failure).toMatchObject({ message: 'Executor model requires a witnessed clean initialization' });
      expect(readdirSync(root).sort()).toEqual(entriesBefore);
    },
  );
});
