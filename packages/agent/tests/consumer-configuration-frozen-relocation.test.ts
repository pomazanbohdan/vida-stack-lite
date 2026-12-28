import { expect, test } from 'bun:test';
import { encoded, relocationRecord } from './helpers/consumer-relocation-fixture.ts';
import { writeLegacyConfigurationFixture } from './helpers/legacy-configuration-fixture.ts';
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { captureConsumerConfiguration } from '../bin/init-configuration.ts';
import { freezeConsumerRelocation } from '../bin/consumer-configuration-operation.ts';
import { validateConsumerConfigurationOperation } from '../bin/consumer-configuration-validation.ts';

interface RelocationFileChange {
  readonly state?: string;
  readonly sha256?: string;
  readonly size?: number;
  readonly destination?: string;
  readonly identity?: string;
  readonly source?: string;
}

test('frozen relocation validates capture and rejects altered structure and associations', async () => {
  const deadline = performance.now() + 30000;
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'vida-frozen-relocation-')));
  let succeeded = false;

  try {
    await mkdir(path.join(root, 'old', 'nested'), { recursive: true });
    await mkdir(path.join(root, 'new'));
    const initial = { projectRoot: root, repository: 'example', projectMappings: ['alpha=old'] };
    writeLegacyConfigurationFixture(initial);
    await writeFile(path.join(root, 'old/nested/a.txt'), 'sentinel');
    const request = { ...initial, projectMappings: ['alpha=new'], projectMoves: ['alpha=old:new'] };
    const capture = captureConsumerConfiguration(request);
    const record = relocationRecord(request, capture);
    const { relocation, root_identity: identity } = record;
    expect(validateConsumerConfigurationOperation(structuredClone(record))).toEqual(record);
    const inventory = relocation.inventory[0]!;
    const file = inventory.files[0]!;
    const directory = inventory.directories[0]!;
    expect(file.state).toBe('not-started');
    expect(file.size).toBe(Buffer.byteLength('sentinel'));
    expect('bytes' in file).toBe(false);

    const changedFile = (change: RelocationFileChange) => ({
      ...record,
      relocation: { ...relocation, inventory: [{ ...inventory, files: [{ ...file, ...change }] }] },
    });

    const invalid: unknown[] = [
      { ...record, relocation: { ...relocation, extra: true } },
      changedFile({ state: 'unknown' }),
      changedFile({ sha256: 'bad' }),
      changedFile({ size: -1 }),
      changedFile({ size: 33554433 }),
      changedFile({ destination: 'new/../escape' }),
      changedFile({ identity: '{}' }),
      changedFile({ identity: directory.identity }),
      changedFile({ identity: file.identity.replace(/^\{("[^"]+":"\d+"),(.*)\}$/, '{$2,$1}') }),
      changedFile({ identity: '{"birthtime_ns":"1","dev":"01","ino":"2"}' }),
      {
        ...record,
        relocation: {
          ...relocation,
          inventory: [
            { ...inventory, directories: [{ ...directory, entries: [] }, ...inventory.directories.slice(1)] },
          ],
        },
      },
      { ...record, request: { ...request, projectMoves: ['alpha=old:other'] } },
      {
        ...record,
        relocation: { ...relocation, policy: { ...relocation.policy, target: encoded(Buffer.from('foreign')) } },
      },
      { ...record, relocation: undefined },
    ];

    for (const candidate of invalid) expect(() => validateConsumerConfigurationOperation(candidate)).toThrow();
    const capturedItem = capture.relocationInventory[0]!;
    const capturedFile = capturedItem.files[0]!;
    expect(() =>
      freezeConsumerRelocation(
        request,
        {
          ...capture,
          relocationInventory: [{ ...capturedItem, files: [{ ...capturedFile, bytes: Buffer.from('foreign') }] }],
        },
        identity,
      ),
    ).toThrow(/digest/);
    succeeded = true;
  } finally {
    console.info('Retained consumer fixture: ' + root);

    if (succeeded) expect(performance.now()).toBeLessThan(deadline);
  }
}, 30000);
