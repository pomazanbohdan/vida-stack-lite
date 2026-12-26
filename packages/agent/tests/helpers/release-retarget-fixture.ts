import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { releaseSourceBinding } from '../../bin/local-release-artifacts.ts';
import { releaseDigest as sha, releaseJSON as json } from '../../src/config/local-release-artifacts-boundary.ts';
import { stageNativeRetargetCandidate, planReleaseRetarget } from '../../bin/repair-release-retarget.ts';
import { standaloneDiscoveryFiles } from '../../bin/cli-metadata.ts';
import { standaloneBuildInputInventory } from '../../tooling/maintained-source-inventory.ts';
import {
  type RetargetFixture,
  roots,
  version,
  operation,
  folder,
  pending,
  successful,
  archive,
} from './release-retarget-core.ts';
import { write, metadata } from './release-retarget-candidate.ts';
import { read } from './release-retarget-data.ts';

async function fixture({ success = false }: { success?: boolean } = {}): Promise<RetargetFixture> {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-'));
  roots.add(root);

  const manifest = {
    name: 'vida-agent',
    version,
    files: [
      'bin/**',
      'lib.js',
      'dist/src/**',
      'dist/standalone/**',
      'dist/schemas/**',
      'instructions/**',
      'schemas/**',
      'src/**',
      'templates/**',
      'tooling/**',
      'TESTING.md',
      '.bun-version',
      'bun.lock',
      'bunfig.toml',
    ],
    bin: { 'vida-agent': './bin/vida-agent.ts' },
    type: 'module',
    main: './dist/src/index.js',
    types: './dist/src/index.d.ts',
    exports: {
      '.': {
        types: './dist/src/index.d.ts',
        import: './dist/src/index.js',
        default: './dist/src/index.js',
      },
      './trusted-host': {
        types: './dist/src/trusted-host.d.ts',
        'agent-runtime-host': './dist/src/trusted-host.js',
      },
    },
    engines: { bun: '1.4.2' },
    packageManager: 'bun@1.4.2',
  };

  const sourceFiles = {
    ...Object.fromEntries(standaloneDiscoveryFiles.map((name) => [name, '// inert discovery fixture\n'])),
    'package.json': json(manifest),
    'lib.js': 'export const inert = 1;\n',
    'bin/vida-agent.ts': '#!/usr/bin/env node\n// inert development fixture entrypoint\n',
    'tooling/maintained-source-inventory.ts': '// inert inventory fixture\n',
    'tooling/build-standalone.ts': '// inert build fixture; never executed\n',
    'tooling/standalone-dependency-capture.ts': '// inert dependency capture fixture\n',
    'tooling/pack-sdk.ts': '// inert pack fixture; never executed\n',
    'tooling/owned-staging.ts': '// inert staging fixture; never executed\n',
    'src/index.ts': 'export const inert = true;\n',
    'dist/src/index.js': 'export const inert = true;\n',
    'dist/src/index.d.ts': 'export declare const inert: boolean;\n',
    'dist/src/runtime.js': 'export const inertRuntime = true;\n',
    'dist/src/trusted-host.js': 'export const inertHost = true;\n',
    'dist/src/trusted-host.d.ts': 'export declare const inertHost: boolean;\n',
    'dist/src/documentation/transition-proof.js': 'export const inertProof = true;\n',
    'schemas/fixture.v1.schema.json': '{"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object"}\n',
    'dist/schemas/fixture.v1.schema.json':
      '{"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object"}\n',
    'instructions/README.md': '# Inert instruction fixture\n',
    'templates/agent-runtime.config.template.v1.yaml': 'schema: inert-fixture\n',
    'TESTING.md': '# Inert development fixture\n',
    '.bun-version': '1.4.2\n',
    'bun.lock': '{"lockfileVersion":1,"workspaces":{}}\n',
    'bunfig.toml': '[install]\n',
  };

  for (const [file, contents] of Object.entries(sourceFiles)) write(root, 'packages/agent/' + file, contents);

  for (const file of [
    'package.json',
    'agent-runtime.config.v1.yaml',
    'AGENT.sidecar.md',
    'tooling/agent/release-local.ts',
    'tooling/agent/release-assurance.ts',
    'tooling/agent/release-ci-evidence.ts',
    'tooling/agent/native-ci-delivery.ts',
    'tooling/agent/controllers/forward-review-proof.ts',
    '.github/workflows/agent-native-delivery.yml',
  ])
    write(root, file, '{}\n');

  for (const file of ['packages/codex/fixture.ts', 'tests/agent/fixture.ts', '.githooks/fixture.ts'])
    write(root, file, 'export const fixture = true;\n');
  const oldBytes = Buffer.from('retained inert SDK provenance');

  const original = {
    schema: 'VidaLocalReleaseState/v1',
    operation_id: operation,
    version,
    status: 'awaiting_assurance',
    pid: 12345,
    elapsed_ms: 7,
    source_binding: sha('old Source'),
    pack_metadata: metadata(oldBytes, [{ path: 'lib.js', size: 1 }]),
    tarball_sha256: sha(oldBytes),
  };

  write(root, folder + '/release.json', original);
  write(root, pending, { schema: original.schema, operation_id: operation, version, status: 'awaiting_assurance' });

  if (success)
    write(root, successful, {
      schema: original.schema,
      operation_id: 'local-prior',
      version: '0.1.1',
      status: 'successful',
    });
  write(root, archive, oldBytes);
  write(root, '.tmp/old-log.json', { command: 'inert', exit_code: 1 });
  write(root, '.tmp/old-input.json', { observed: 'UNKNOWN' });
  write(root, folder + '/tests.json', { tests: [{ path: '.tmp/old-log.json', inputs: ['.tmp/old-input.json'] }] });
  write(root, folder + '/source-seal.json', { entries: [{ path: 'packages/agent/lib.js', sha256: sha('old') }] });

  const asset = Buffer.from('inert bytes; never execute'),
    file = 'vida-agent-bun-linux-x64';

  const packageFiles = standaloneBuildInputInventory(path.join(root, 'packages/agent')).map((name) => ({
    name,
    data: read(root, 'packages/agent/' + name),
  }));

  const inputs = packageFiles.map(({ name, data }) => ({ path: name, bytes: data.length, sha256: sha(data) }));

  const native = {
    schema: 'VidaStandaloneBuild/v1',
    version,
    pin: '1.4.2',
    target: 'bun-linux-x64',
    payloadId: sha('inert embedded payload'),
    inputs,
    asset: { file, bytes: asset.length, sha256: sha(asset) },
  };

  const contents = {
    'package/package.json': json(manifest),
    'package/lib.js': read(root, 'packages/agent/lib.js'),
    'package/dist/src/index.d.ts': read(root, 'packages/agent/dist/src/index.d.ts'),
    'package/dist/src/trusted-host.d.ts': read(root, 'packages/agent/dist/src/trusted-host.d.ts'),
    ...Object.fromEntries(packageFiles.map(({ name, data }) => ['package/' + name, data])),
    'package/dist/standalone/manifest.json': json(native),
    ['package/dist/standalone/' + file]: asset,
  };

  const bytes = Buffer.from(await new Bun.Archive(contents, { compress: 'gzip' }).bytes());

  const files = Object.entries(contents).map(([file, value]) => ({
    path: file.slice(8),
    size: Buffer.byteLength(value),
  }));

  write(root, '.tmp/candidate/vida-agent-0.1.2.tgz', bytes);
  write(root, '.tmp/candidate.json', {
    schema: 'VidaNativeRetargetCandidate/v1',
    operation_id: operation,
    version,
    archive: '.tmp/candidate/vida-agent-0.1.2.tgz',
    pack_metadata: metadata(bytes, files),
    source_binding: releaseSourceBinding(root).source_binding,
  });

  return {
    root,
    original,
    oldBytes,
    bytes,
    input: { root, operation },
    stage: () => stageNativeRetargetCandidate({ root, operation, candidateFile: '.tmp/candidate.json' }),
  };
}

const plan = (value: RetargetFixture) => planReleaseRetarget({ ...value.input, actor: 'isolated human controller' });

export { fixture, plan };
