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
    verifyDependencyManifests(stage, dependencies, payload);
    payload.set(relative, wrong);
    assert.throws(() => verifyDependencyManifests(stage, dependencies, payload), /differs from payload/);
    writeFileSync(manifestPath, wrong);
    assert.throws(
      () => verifyDependencyManifests(stage, dependencies, payload),
      /Frozen production dependency differs/,
    );
    payload.set(relative, pinned);
    assert.throws(() => verifyDependencyManifests(stage, dependencies, payload), /differs from payload/);
    writeFileSync(manifestPath, Buffer.concat([pinned, Buffer.from('\n')]));
    assert.throws(() => verifyDependencyManifests(stage, dependencies, payload), /differs from payload/);
    payload.clear();
    assert.throws(() => verifyDependencyManifests(stage, dependencies, payload), /differs from payload/);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
});

// A harmless shell probe exercises the real verifier; Windows here is a target simulation, not a Windows execution.
(process.platform === 'linux' && process.arch === 'x64' ? test : test.skip)(
  'verifier maps native host identity and rejects a different target',
  async () => {
    for (const [platform, identityTarget] of [
      ['linux', 'linux-x64'],
      ['win32', 'windows-x64'],
    ] as const) {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-identity-target-'));
      const originalPlatform = process.platform;
      let complete = false;

      try {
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
            files: ['src/**', 'bin/**'],
            bin: { agent: './bin/main.ts' },
          }),
        );
        write('.bun-version', Bun.version + '\n');

        for (const file of [
          'bun.lock',
          'bunfig.toml',
          'TESTING.md',
          'src/main.ts',
          'bin/main.ts',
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

        const inputs = standaloneBuildInputInventory(root).map((file) => {
          const bytes = readResource(root, file);

          return { path: file, bytes: bytes.length, sha256: resourceDigest(bytes) };
        });

        const folder = path.join(root, 'native');
        mkdirSync(folder);
        const file = 'vida-agent-bun-' + identityTarget + (platform === 'win32' ? '.exe' : '');
        const payloadId = 'a'.repeat(64);

        const writeProbe = (target: string, addUntrackedOutput = false) => {
          const identity = JSON.stringify({
            schema: 'VidaStandaloneIdentity/v1',
            version: '1.2.3',
            pin: Bun.version,
            target,
            payloadId,
            resourceIndexDigest: payloadId,
          });

          const createOutput = addUntrackedOutput ? ': > "${0%/*}/untracked.txt"\n' : '';
          const body = `#!/bin/sh\n${createOutput}printf '%s\\n' '${identity}'\n`;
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
        writeProbe(identityTarget, true);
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
  },
);

// The field substitutions windows-latest-install.fixture.ps1 applies to the installer's manifest check.
(process.platform === 'win32' && process.arch === 'x64' ? test : test.skip)(
  'verifier refuses each substituted manifest field before running the executable',
  async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'vida-manifest-fields-'));

    try {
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
          files: ['src/**', 'bin/**'],
          bin: { agent: './bin/main.ts' },
        }),
      );
      write('.bun-version', Bun.version + '\n');

      for (const file of [
        'bun.lock',
        'bunfig.toml',
        'TESTING.md',
        'src/main.ts',
        'bin/main.ts',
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

      const inputs = standaloneBuildInputInventory(root).map((file) => {
        const bytes = readResource(root, file);

        return { path: file, bytes: bytes.length, sha256: resourceDigest(bytes) };
      });

      const folder = path.join(root, 'native');
      const file = 'vida-agent-bun-windows-x64.exe';
      const body = 'inert executable bytes; not executed';
      const asset = { file, bytes: Buffer.byteLength(body), sha256: resourceDigest(body) };

      const manifest = {
        schema: 'VidaStandaloneBuild/v1',
        version: '1.2.3',
        pin: Bun.version,
        target: 'bun-windows-x64',
        inputs,
        payloadId: 'a'.repeat(64),
        asset,
      };

      write('native/' + file, body);

      for (const [field, substituted] of Object.entries({
        schema: { ...manifest, schema: 'VidaStandaloneBuild/v2' },
        version: { ...manifest, version: '1.2.4' },
        target: { ...manifest, target: 'bun-linux-x64' },
        file: { ...manifest, asset: { ...asset, file: 'vida-agent-bun-linux-x64' } },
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
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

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
      assert.equal(child.status, 0, child.stderr);
      assert.deepEqual(JSON.parse(child.stdout), { filename, args });
    }

    complete = true;
  } finally {
    if (complete) rmSync(root, { recursive: true, force: true });
    else console.error('Retained embedded command fixture: ' + root);
  }
});
