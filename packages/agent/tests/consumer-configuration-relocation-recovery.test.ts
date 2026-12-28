import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { captureConsumerConfiguration, captureConsumerConfigurationForRecovery } from '../bin/init-configuration.ts';
import { writeLegacyConfigurationFixture } from './helpers/legacy-configuration-fixture.ts';
import { freezeConsumerRelocation } from '../bin/consumer-configuration-operation.ts';
import {
  configurationJournalHeader,
  validateConsumerConfigurationOperation,
  type ConsumerConfigurationOperation,
} from '../bin/consumer-configuration-validation.ts';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import { deriveWorkspaceId } from '../src/workspace-identity.ts';

const encoded = (bytes: Uint8Array) => ({
  base64: Buffer.from(bytes).toString('base64'),
  sha256: createHash('sha256').update(bytes).digest('hex'),
});

type Recover = () => ReturnType<typeof captureConsumerConfigurationForRecovery>;

async function prepareRecovery(root: string) {
  await mkdir(path.join(root, 'old/nested'), { recursive: true });
  await mkdir(path.join(root, 'new'));
  const initial = { projectRoot: root, repository: 'example', projectMappings: ['alpha=old'] };
  writeLegacyConfigurationFixture(initial);
  await mkdir(path.join(root, '.agent'));
  await writeFile(path.join(root, 'old/nested/a.txt'), 'sentinel');
  const request = { ...initial, projectMappings: ['alpha=new'], projectMoves: ['alpha=old:new'] };
  const original = captureConsumerConfiguration(request);
  const access = requireSafeRepositoryAccess(root);
  const identity = access.directoryIdentity('.', 'configuration root');
  const relocation = freezeConsumerRelocation(request, original, identity);
  const target = Buffer.from(original.targetConfig);

  const record: ConsumerConfigurationOperation = {
    ...configurationJournalHeader,
    operation_id: original.plan.operation_id,
    root,
    root_identity: identity,
    workspace_id: deriveWorkspaceId(request.repository, root),
    request,
    binding: original.plan.binding,
    before: original.before.map(encoded),
    target: encoded(target),
    receipt: null,
    progress: 'intent',
    relocation,
  };

  const pendingPath = path.join(root, '.agent/runtime-initialization.pending.v1.json');

  const observe = async (value: ConsumerConfigurationOperation, check: (recover: Recover) => void) => {
    const pending = Buffer.from(JSON.stringify(value) + '\n');
    await writeFile(pendingPath, pending);

    check(() =>
      captureConsumerConfigurationForRecovery(request, {
        pending: Buffer.from(pending),
        before: original.before,
        target,
        beforeReceipt: null,
        targetReceipt: null,
      }),
    );
    expect(await readFile(pendingPath)).toEqual(pending);
  };

  return { original, access, relocation, record, observe };
}

test('recovery rejects simultaneous changes to journal bytes and the caller buffer', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'vida-journal-drift-')));

  try {
    const { original, record } = await prepareRecovery(root);
    const pendingPath = path.join(root, '.agent/runtime-initialization.pending.v1.json');
    const pending = Buffer.from(JSON.stringify(record) + '\n');
    await writeFile(pendingPath, pending);
    const target = Buffer.from(original.targetConfig);

    const captureDuringDrift = () =>
      captureConsumerConfigurationForRecovery(record.request, {
        pending,
        before: original.before,
        get target() {
          if (pending.at(-1) === 10) {
            pending[pending.length - 1] = 32;
            writeFileSync(pendingPath, pending);
          }

          return target;
        },
        beforeReceipt: null,
        targetReceipt: null,
      });

    expect(captureDuringDrift).toThrow('Recovery journal changed during planning');
    expect(pending.at(-1)).toBe(32);
    expect(await readFile(pendingPath)).toEqual(pending);
  } finally {
    console.info('Retained consumer fixture: ' + root);
  }
}, 30000);

test('read-only recovery admits only the original object and qualified directory snapshots', async () => {
  const deadline = performance.now() + 30000;
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'vida-relocation-recovery-')));
  let succeeded = false;

  try {
    const { original, access, relocation, record, observe } = await prepareRecovery(root);
    const source = path.join(root, 'old/nested/a.txt');
    const destination = path.join(root, 'new/nested/a.txt');
    const held = path.join(root, 'held-sentinel');
    const config = path.join(root, 'agent-runtime.config.v1.yaml');
    const policy = path.join(root, 'docs/agent-instructions/documentation-policy.v1.json');

    const expectBinding = (recover: Recover) => {
      expect(recover().plan.binding).toBe(original.plan.binding);
    };

    await observe(record, expectBinding);
    await writeFile(config, original.targetConfig);
    await writeFile(policy, original.targetPolicy);
    await observe(
      {
        ...record,
        progress: 'complete',
        relocation: { ...relocation, policy: { ...relocation.policy, state: 'completed' } },
      },
      (recover) => {
        expect(recover).toThrow('Relocation policy precedes file completion');
      },
    );
    await writeFile(config, original.before[2]!);
    await writeFile(policy, original.before[3]!);

    const item = relocation.inventory[0]!;
    const file = item.files[0]!;
    const issued = { ...relocation, inventory: [{ ...item, files: [{ ...file, state: 'issued' as const }] }] };

    const expectRefusal = (snapshot: typeof relocation) =>
      observe({ ...record, relocation: snapshot }, (recover) => {
        expect(recover).toThrow();
      });

    await expectRefusal(issued);
    await mkdir(path.join(root, 'new/nested'));
    const directory = { path: 'new/nested', identity: access.directoryIdentity('new/nested', 'target') };
    const qualifiedItem = { ...issued.inventory[0]!, targetDirectories: [directory] };
    const qualified = { ...issued, inventory: [qualifiedItem] };
    await expectRefusal(qualified);
    await rename(source, destination);
    await expectRefusal(issued);
    await observe({ ...record, relocation: qualified }, expectBinding);

    const completed = {
      ...qualified,
      inventory: [{ ...qualifiedItem, files: [{ ...file, state: 'completed' as const }] }],
    };

    await observe({ ...record, relocation: completed }, (recover) => {
      expect(recover().relocationInventory[0]!.files[0]!.bytes.toString()).toBe('sentinel');
    });
    await rename(destination, held);
    await writeFile(destination, 'sentinel');
    await expectRefusal(completed);
    await rm(destination);
    await rename(held, destination);
    await writeFile(source, 'collision');
    await expectRefusal(completed);
    await rm(source);
    await writeFile(destination, 'changed');
    await expectRefusal(completed);

    for (const invalid of [
      { ...directory, extra: true },
      { ...directory, path: 'new/foreign' },
    ]) {
      const inventory = [{ ...qualifiedItem, targetDirectories: [invalid] }];
      const value = { ...record, relocation: { ...qualified, inventory } };
      expect(() => validateConsumerConfigurationOperation(value)).toThrow();
    }

    succeeded = true;
  } finally {
    console.info('Retained consumer fixture: ' + root);

    if (succeeded) expect(performance.now()).toBeLessThan(deadline);
  }
}, 30000);
