import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readResource, resourceDigest } from '../bin/standalone-resources.ts';
import { standaloneDiscoveryFiles } from '../bin/cli-metadata.ts';
import { verifyDependencyManifests, verifyStandalone } from '../tooling/build-standalone.ts';
import { captureStandaloneDependencies } from '../tooling/standalone-dependency-capture.ts';
import { expectedJavascriptFiles, standaloneBuildInputInventory } from '../tooling/maintained-source-inventory.ts';

test('dependency capture preserves the guarded reader and skips launcher shims', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-dependency-capture-'));
  const modules = path.join(root, 'node_modules');

  try {
    mkdirSync(path.join(modules, '.bin'), { recursive: true });
    writeFileSync(path.join(modules, '.bin', 'excluded'), 'launcher');

    for (const name of ['one', 'two', 'three', 'four']) writeFileSync(path.join(modules, name), name);
    const captures = await captureStandaloneDependencies(root);
    assert.deepEqual(
      captures.map(({ path, bytes }) => [path, Buffer.from(bytes).toString('utf8')]),
      [
        ['node_modules/four', 'four'],
        ['node_modules/one', 'one'],
        ['node_modules/three', 'three'],
        ['node_modules/two', 'two'],
      ],
    );
    linkSync(path.join(modules, 'one'), path.join(modules, 'linked'));
    await assert.rejects(captureStandaloneDependencies(root), /Resource file must be regular and unlinked/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('standalone checks the captured dependency manifest against its pin and its staged bytes', () => {
  const stage = mkdtempSync(path.join(tmpdir(), 'vida-dependency-manifest-'));
  const name = '@scope/library';
  const relative = `node_modules/${name}/package.json`;
  const manifestPath = path.join(stage, relative);
  const pinned = Buffer.from('{"version":"1.0.0"}');
  const wrong = Buffer.from('{"version":"2.0.0"}');
  const dependencies = { [name]: '1.0.0' };
  const payload = new Map([[relative, pinned]]);

  try {
    mkdirSync(path.dirname(manifestPath), { recursive: true });
    writeFileSync(manifestPath, pinned);
    const verify = () => verifyDependencyManifests(stage, dependencies, payload);
    verify();
    payload.set(relative, wrong);
    assert.throws(verify, /differs from payload/);
    writeFileSync(manifestPath, wrong);
    assert.throws(verify, /Frozen production dependency differs/);
    payload.set(relative, pinned);
    assert.throws(verify, /differs from payload/);
    writeFileSync(manifestPath, Buffer.concat([pinned, Buffer.from('\n')]));
    assert.throws(verify, /differs from payload/);
    writeFileSync(manifestPath, pinned);
    payload.clear();
    assert.throws(verify, /differs from payload/);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
});

function verifierFixture(root: string, files = ['**'], entry = 'fixture') {
  const write = (relative: string, data: string) => {
    const file = path.join(root, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, data);
  };

  write(
    'package.json',
    JSON.stringify({
      version: '1.2.3',
      packageManager: `bun@${Bun.version}`,
      engines: { bun: Bun.version },
      dependencies: {},
      files,
      bin: { agent: './bin/main.ts' },
    }),
  );
  write('.bun-version', Bun.version + '\n');

  for (const file of [
    'bun.lock',
    'bunfig.toml',
    'TESTING.md',
    'src/main.ts',
    'tooling/maintained-source-inventory.ts',
    'tooling/build-standalone.ts',
    'tooling/standalone-dependency-capture.ts',
    'tooling/pack-sdk.ts',
    'tooling/owned-staging.ts',
    'schemas/source.json',
    'templates/a',
    'instructions/a',
  ])
    write(file, 'fixture');

  for (const file of standaloneDiscoveryFiles) if (!existsSync(path.join(root, file))) write(file, 'fixture');

  for (const file of expectedJavascriptFiles) write('dist/src/' + file, 'fixture');
  write('dist/schemas/source.json', 'fixture');

  write('bin/main.ts', entry);

  const inputs = standaloneBuildInputInventory(root).map((file) => {
    const bytes = readResource(root, file);

    return { path: file, bytes: bytes.length, sha256: resourceDigest(bytes) };
  });

  return { write, inputs };
}

// A harmless shell probe exercises the real verifier; Windows here is a target simulation, not a Windows execution.
async function verifyShellTargets() {
  for (const [platform, identityTarget] of [
    ['linux', 'linux-x64'],
    ['win32', 'windows-x64'],
  ] as const) {
    const root = mkdtempSync(path.join(tmpdir(), 'vida-identity-target-'));
    const originalPlatform = process.platform;
    let complete = false;

    try {
      const { inputs } = verifierFixture(root);
      const folder = path.join(root, 'native');
      mkdirSync(folder);
      const file = 'vida-agent-bun-' + identityTarget + (platform === 'win32' ? '.exe' : '');
      const payloadId = 'a'.repeat(64);

      const writeProbe = (target: string, fault?: 'extra-output' | 'missing-cli') => {
        const identity = JSON.stringify({
          schema: 'VidaStandaloneIdentity/v1',
          version: '1.2.3',
          pin: Bun.version,
          target,
          payloadId,
          resourceIndexDigest: payloadId,
        });

        const createOutput = fault === 'extra-output' ? ': > "${0%/*}/untracked.txt"\n' : '';
        const cli = fault === 'missing-cli' ? 'exit 70' : `printf '%s' '${Bun.version}'; exit 0`;
        const body = `#!/bin/sh\nif [ "$BUN_BE_BUN" = 1 ]; then ${cli}; fi\n${createOutput}printf '%s\\n' '${identity}'\n`;
        writeFileSync(path.join(folder, file), body);
        chmodSync(path.join(folder, file), 0o700);
        writeFileSync(
          path.join(folder, 'manifest.json'),
          JSON.stringify({
            schema: 'VidaStandaloneBuild/v1',
            version: '1.2.3',
            pin: Bun.version,
            target: 'bun-' + identityTarget,
            inputs,
            payloadId,
            asset: { file, bytes: Buffer.byteLength(body), sha256: resourceDigest(body) },
          }),
        );
      };

      Object.defineProperty(process, 'platform', { value: platform, configurable: true });
      writeProbe(identityTarget);
      await verifyStandalone({ root, folder });
      writeProbe(identityTarget, 'missing-cli');
      await assert.rejects(verifyStandalone({ root, folder }), /Standalone Bun CLI/);
      writeProbe(identityTarget, 'extra-output');
      await assert.rejects(verifyStandalone({ root, folder }), /output inventory changed during identity inspection/);
      rmSync(path.join(folder, 'untracked.txt'));
      writeProbe(identityTarget === 'linux-x64' ? 'windows-x64' : 'linux-x64');
      await assert.rejects(verifyStandalone({ root, folder }));
      complete = true;
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });

      if (complete) rmSync(root, { recursive: true, force: true });
    }
  }
}

// The field substitutions windows-latest-install.fixture.ps1 applies to the installer's manifest check.
async function verifyManifestFields() {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-manifest-fields-'));

  try {
    const { write, inputs } = verifierFixture(root);
    const folder = path.join(root, 'native');
    const target = 'bun-' + process.platform.replace('win32', 'windows') + '-' + process.arch;
    const file = 'vida-agent-' + target + (process.platform === 'win32' ? '.exe' : '');
    const body = 'inert executable bytes; not executed';
    const asset = { file, bytes: Buffer.byteLength(body), sha256: resourceDigest(body) };

    const manifest = {
      schema: 'VidaStandaloneBuild/v1',
      version: '1.2.3',
      pin: Bun.version,
      target,
      inputs,
      payloadId: 'a'.repeat(64),
      asset,
    };

    write('native/' + file, body);

    for (const [field, substituted] of Object.entries({
      schema: { ...manifest, schema: 'VidaStandaloneBuild/v2' },
      pin: { ...manifest, pin: '0.0.0' },
      version: { ...manifest, version: '1.2.4' },
      target: { ...manifest, target: 'bun-foreign-x64' },
      file: { ...manifest, asset: { ...asset, file: 'vida-agent-bun-foreign-x64' } },
      sha256: { ...manifest, asset: { ...asset, sha256: '0'.repeat(64) } },
      bytes: { ...manifest, asset: { ...asset, bytes: asset.bytes + 1 } },
      asset: { ...manifest, asset: null },
    })) {
      write('native/manifest.json', JSON.stringify(substituted));
      await assert.rejects(
        verifyStandalone({ root, folder }),
        field === 'asset' ? /asset must be an object/ : { code: 'ERR_ASSERTION', operator: 'strictEqual' },
        field,
      );
    }

    write('src/omitted.ts', 'export {};');
    const incomplete = verifierFixture(root, ['**', '!src/omitted.ts'], "import '../src/omitted.js';");
    write('native/manifest.json', JSON.stringify({ ...manifest, inputs: incomplete.inputs }));
    await assert.rejects(verifyStandalone({ root, folder }), /bin\/main\.ts requires src\/omitted\.js/);

    const excluded = verifierFixture(root, ['**', '!bin/instruction-sections.ts']);
    write('native/manifest.json', JSON.stringify({ ...manifest, inputs: excluded.inputs }));
    await assert.rejects(
      verifyStandalone({ root, folder }),
      /missing from package files: bin\/instruction-sections\.ts/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('native verifier checks shell targets on Linux and manifest substitutions on Windows', async () => {
  if (process.platform === 'linux' && process.arch === 'x64') return verifyShellTargets();
  await verifyManifestFields();
});

test('embedded routes dispatch their packaged WorkItem and Source report commands', () => {
  const base = realpathSync(tmpdir());
  const root = realpathSync(mkdtempSync(path.join(base, 'vida-embedded-command-')));
  assert.equal(path.dirname(root), base);
  let complete = false;

  try {
    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({
        name: 'vida-agent',
        version: '0.0.0',
        packageManager: 'bun@' + Bun.version,
        engines: { bun: Bun.version },
      }),
    );
    writeFileSync(path.join(root, '.bun-version'), Bun.version + '\n');
    writeFileSync(path.join(root, 'bunfig.toml'), '');
    mkdirSync(path.join(root, 'bin'));
    const projectRoot = ['--project-root', root];

    const routes = [
      {
        command: 'work-item',
        filename: 'work-item.ts',
        args: ['inspect', ...projectRoot, '--repository', 'example', '--project', 'agent'],
      },
      {
        command: 'run',
        filename: 'recover-issued-source-report.ts',
        args: [
          '--recover-issued-source-report',
          'true',
          '--mode',
          'inspect',
          ...projectRoot,
          '--request',
          'request.json',
        ],
      },
    ];

    const entrypoint = fileURLToPath(new URL('../bin/vida-agent.ts', import.meta.url));
    const executable = realpathSync.native(process.execPath);

    for (const { command, filename, args } of routes) {
      writeFileSync(
        path.join(root, 'bin', filename),
        'console.log(JSON.stringify({ filename: ' + JSON.stringify(filename) + ', args: process.argv.slice(2) }));\n',
      );

      const child = spawnSync(executable, ['--no-env-file', '--no-install', entrypoint, command, ...args], {
        cwd: root,
        env: {
          ...process.env,
          BUN_BE_BUN: '1',
          VIDA_STANDALONE_ROOT: root,
          VIDA_STANDALONE_EXECUTABLE: executable,
        },
        encoding: 'utf8',
        timeout: 2_000,
        windowsHide: true,
      });

      assert.equal(child.error, undefined);
      assert.equal(child.signal, null);
      assert.equal(child.status, 0, child.stderr);
      assert.deepEqual(JSON.parse(child.stdout), { filename, args });
    }

    complete = true;
  } finally {
    if (complete) rmSync(root, { recursive: true, force: true });
    else console.error('Retained embedded command fixture: ' + root);
  }
});
