import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { canonicalRepositoryRoot, deriveWorkspaceId } from '../src/workspace-identity.ts';
import {
  inspectConsumerConfigurationOperation,
  resumeConsumerConfiguration,
} from '../bin/consumer-configuration-operation.ts';
import { validateConsumerConfigurationOperation } from '../bin/consumer-configuration-validation.ts';

const encoded = (text: string) => ({
  base64: Buffer.from(text).toString('base64'),
  sha256: createHash('sha256').update(text).digest('hex'),
});

function record(): ReturnType<typeof validateConsumerConfigurationOperation> {
  const root = canonicalRepositoryRoot(process.cwd());

  return {
    schema: 'ConsumerConfigurationOperation/v2',
    version: 2,
    operation_id: 'test-op',
    root,
    root_identity: 'identity',
    workspace_id: deriveWorkspaceId('test-repo', root),
    request: { projectRoot: root, repository: 'test-repo', projectMappings: ['test=.'] },
    binding: 'a'.repeat(64),
    before: [encoded('agents'), encoded('sidecar'), encoded('old'), encoded('policy')],
    target: encoded('target'),
    receipt: null,
    progress: 'intent',
  };
}

describe('frozen configuration record validation', () => {
  test('accepts a closed record with matching byte digests', () => {
    const value = record();
    expect(validateConsumerConfigurationOperation(structuredClone(value))).toEqual(value);
  });
  test('rejects target mutation, unknown fields and foreign schemas', () => {
    const value = record();
    expect(() =>
      validateConsumerConfigurationOperation({
        ...value,
        target: { ...value.target, base64: encoded('changed').base64 },
      }),
    ).toThrow('bytes differ from digest');
    expect(() => validateConsumerConfigurationOperation({ ...value, extra: true })).toThrow();
    expect(() => validateConsumerConfigurationOperation({ ...value, schema: 'RuntimeInitialization/v1' })).toThrow();
  });
  test('refuses the retired v1 journal explicitly', () => {
    expect(() =>
      validateConsumerConfigurationOperation({ ...record(), schema: 'ConsumerConfigurationOperation/v1', version: 1 }),
    ).toThrow(/v1 journal is no longer supported/);
  });
  test('bounds the serialized journal, newline included, at 8 MiB', () => {
    const limit = 8 * 1024 * 1024;
    const base = record();
    const padding = limit - Buffer.byteLength(JSON.stringify(base) + '\n');
    const fits = { ...base, root_identity: base.root_identity + 'i'.repeat(padding) };
    expect(validateConsumerConfigurationOperation(fits).progress).toBe('intent');
    expect(() => validateConsumerConfigurationOperation({ ...fits, root_identity: fits.root_identity + 'i' })).toThrow(
      /pending reader limit/,
    );
  });
  test('rejects repository and root identity bindings that differ', () => {
    const value = record();
    expect(() =>
      validateConsumerConfigurationOperation({ ...value, request: { ...value.request, repository: 'other' } }),
    ).toThrow('identity differs');
    expect(() => validateConsumerConfigurationOperation({ ...value, root: value.root + '-other' })).toThrow(
      'identity differs',
    );
  });
});

test('leaves a retired v1 pending or archived journal untouched with an explicit refusal', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'vida-config-retired-')));

  try {
    const request = { projectRoot: root, repository: 'test-repo', projectMappings: ['test=.'] };
    const retired = JSON.stringify({ schema: 'ConsumerConfigurationOperation/v1', version: 1 }) + '\n';
    const slot = path.join(root, '.agent', 'runtime-initialization.pending.v1.json');
    const archive = path.join(root, '.agent', 'consumer-configuration-operation.test-op.v1.json');
    await mkdir(path.join(root, '.agent'));

    for (const journal of [slot, archive]) {
      await writeFile(journal, retired);

      if (journal === slot)
        expect(inspectConsumerConfigurationOperation(root).status).toBe('unsupported_configuration_journal');
      await Promise.resolve(
        expect(resumeConsumerConfiguration(request, 'test-op')).rejects.toThrow(/no longer supported/),
      );
      expect(await readFile(journal, 'utf8')).toBe(retired);
      await rm(journal);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 60000);
