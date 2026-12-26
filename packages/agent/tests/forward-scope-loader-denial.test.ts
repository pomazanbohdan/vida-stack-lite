import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadForwardPayloadRuntime } from '../../../tooling/agent/controllers/forward-payload-runtime.ts';
import { rejectionReason } from './helpers/expect-rejection.ts';

const hash = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const helperPath = 'vida-agent/src/contracts/implementation-scope.ts';
const schemaPath = 'vida-agent/schemas/implementation-scope.v1.schema.json';

const files = {
  'vida-agent/src/contracts/public-ingress.ts':
    "throw new Error('PUBLIC_INGRESS_IMPORT_SENTINEL');\nexport const canonicalJsonDigest = (_value: unknown): string => '';\n",
  [helperPath]: readFileSync(path.join(packageRoot, 'src/contracts/implementation-scope.ts'), 'utf8'),
  'vida-agent/src/contracts/schema-registry.ts': readFileSync(
    path.join(packageRoot, 'src/contracts/schema-registry.ts'),
    'utf8',
  ),
  'vida-agent/src/documentation/clear.ts': 'export {};\n',
  'vida-agent/src/config/safe-repository-access.ts': 'export {};\n',
  'vida-agent/src/orchestration/scoped-source-snapshot.ts': 'export {};\n',
  'vida-agent/bin/documentation-clear.ts': 'export {};\n',
  [schemaPath]: '{"type":"object"}\n',
  'vida-agent/bun.lock': '{}\n',
};

const fixtures: string[] = [];

const inputs = Object.entries(files).map(([relative, source]) => {
  const bytes = Buffer.from(source, 'utf8');

  return { path: relative, bytes, sha256: hash(bytes), size: bytes.length };
});

const manifestFiles = inputs.map(({ path, sha256, size }) => ({ path, sha256, size }));

const manifestBytes = Buffer.from(
  JSON.stringify(
    { schema: 'VidaAgentPreparedPayload/v1', files: manifestFiles, unresolved_integration_paths: [] },
    null,
    2,
  ) + '\n',
);

const manifestSha = hash(manifestBytes);

afterEach(() => {
  for (const fixture of fixtures.splice(0)) rmSync(fixture, { recursive: true, force: true });
});

function createFixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vida-forward-scope-loader-'));
  fixtures.push(root);
  const payload = path.join(root, 'stage');
  const installed = path.join(root, 'repository', 'vida-agent');
  mkdirSync(payload, { recursive: true });
  mkdirSync(installed, { recursive: true });
  writeFileSync(path.join(installed, 'package.json'), '{"name":"vida-agent-fixture"}\n');
  // The loader resolves only @babel/parser from the repository package context;
  // it must never import the synthetic staged Source modules in these cases.
  symlinkSync(
    path.join(packageRoot, 'node_modules'),
    path.join(installed, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );

  for (const { path: relative, bytes } of inputs) {
    const stagedFile = path.join(payload, relative);
    const installedFile = path.join(root, 'repository', relative);
    mkdirSync(path.dirname(stagedFile), { recursive: true });
    mkdirSync(path.dirname(installedFile), { recursive: true });
    writeFileSync(stagedFile, bytes);
    writeFileSync(installedFile, bytes);
  }

  writeFileSync(path.join(payload, 'vida-agent-payload.manifest.v1.json'), manifestBytes);

  return { root: path.join(root, 'repository'), payload, manifestSha };
}

function alterInstalled(
  fixture: ReturnType<typeof createFixture>,
  relative: typeof helperPath | typeof schemaPath,
  alteration: 'missing' | 'modified',
) {
  const file = path.join(fixture.root, relative);

  if (alteration === 'missing') unlinkSync(file);
  else writeFileSync(file, Buffer.concat([readFileSync(file), Buffer.from('// installed tree drift\n')]));
}

async function expectDependencyDenial(
  fixture: ReturnType<typeof createFixture>,
  relative: typeof helperPath | typeof schemaPath,
  alteration: 'missing' | 'modified',
) {
  alterInstalled(fixture, relative, alteration);
  // The real loader verifies the unchanged selected stage before inspecting installed bytes.

  const error = await rejectionReason(loadForwardPayloadRuntime(fixture.root, fixture.payload, fixture.manifestSha));
  expect(error).toBeInstanceOf(Error);

  if (!(error instanceof Error)) throw error;
  expect(error.message).not.toContain('PUBLIC_INGRESS_IMPORT_SENTINEL');

  if (alteration === 'missing')
    expect(error).toMatchObject({ code: 'ENOENT', path: path.join(fixture.root, relative) });
  else expect(error.message).toBe(`forward payload runtime dependency differs: ${relative}`);
  expect(readFileSync(path.join(fixture.payload, relative), 'utf8')).toBe(files[relative]);
}

describe('forward payload scope validator dependency custody', () => {
  test('rejects a missing installed shared validator before any Source import', async () => {
    await expectDependencyDenial(createFixture(), helperPath, 'missing');
  });

  test('rejects a modified installed shared validator before any Source import', async () => {
    await expectDependencyDenial(createFixture(), helperPath, 'modified');
  });

  test('rejects a missing installed imported schema resource before any Source import', async () => {
    await expectDependencyDenial(createFixture(), schemaPath, 'missing');
  });

  test('rejects a modified installed imported schema resource before any Source import', async () => {
    await expectDependencyDenial(createFixture(), schemaPath, 'modified');
  });
});
