import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as childProcess from 'node:child_process';
import path from 'node:path';
import * as toolchain from '../../bin/bun.ts';

import { spyOn } from 'bun:test';
import { realpathSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { install, installed, type Options, type Fixture } from './install-toolchain-fixture.ts';

function nodeManifest(pin: string, node = process.versions.node) {
  return { name: 'vida-agent', packageManager: 'bun@' + pin, engines: { bun: pin, node, npm: '10.x' } };
}

function prerequisite(pin: string, node: string, npm: string) {
  return {
    status: 'prerequisites_valid',
    node,
    npm,
    bun_pin: pin,
    bun_resolution: 'not_checked',
    dependencies: 'not_checked',
    initialization: 'not_requested',
  };
}

function checkDrift(file: string, argv: string[], options: Options) {
  const stale = { message: 'Installer inputs changed; stop and reconcile before retrying.' };
  const originalManifest = readFileSync(file);
  const changedManifest = Buffer.concat([originalManifest, Buffer.from('\n')]);
  let driftedInitializationCalls = 0;
  assert.throws(
    () =>
      install(argv, {
        ...options,
        get bunExecutable() {
          writeFileSync(file, changedManifest);

          return process.execPath;
        },
        runBun: () => ++driftedInitializationCalls,
      }),
    stale,
  );
  assert.equal(driftedInitializationCalls, 0);
  writeFileSync(file, originalManifest);
  assert.throws(
    () =>
      install(argv, {
        ...options,
        runBun: () => {
          writeFileSync(file, changedManifest);

          return 17;
        },
      }),
    stale,
  );
  writeFileSync(file, originalManifest);
}

export function nodeInit({ root, pin, manifest: file, npm, argv }: Fixture) {
  const canonicalRoot = realpathSync.native(root);
  writeFileSync(
    npm,
    `const cwd = require('node:fs').realpathSync.native(process.cwd());
if (process.argv[2] !== '--version' || cwd !== ${JSON.stringify(canonicalRoot)}) process.exit(9);
console.log('10.9.2');
`,
  );

  const manifest = { ...nodeManifest(pin, '22.14.0'), dependencies: { 'installer-node-fixture': '1.0.0' } };
  writeFileSync(file, JSON.stringify(manifest));
  const dependency = path.join(root, 'node_modules', 'installer-node-fixture');
  mkdirSync(dependency, { recursive: true });
  writeFileSync(path.join(dependency, 'package.json'), '{"type":"module","exports":"./index.js"}');
  const entry = path.join(dependency, 'index.js');
  writeFileSync(entry, 'export const fixture = true;\n');
  const npmCli = spyOn(toolchain, 'findNpmCli').mockReturnValue(npm);
  let initialized = 0;

  const options: Options = {
    root,
    node: process.execPath,
    nodeVersion: '22.14.0',
    bunExecutable: process.execPath,
    bunTimeoutMs: 1234,
    runBun: (args, invocation) => {
      initialized++;
      assert.deepEqual(args, [path.join(root, 'bin/init.ts'), ...argv]);
      assert.deepEqual(invocation, {
        root,
        cwd: root,
        node: process.execPath,
        npmCli: npm,
        executable: process.execPath,
        timeoutMs: 1234,
      });

      return 0;
    },
  };

  try {
    for (const args of [['--check'], argv])
      assert.throws(
        () => install(args, { ...options, bunExecutable: 'bun' }),
        /Bun executable must be an absolute path/,
      );
    assert.equal(installed(['--check'], options).status, 'prerequisites_valid');
    assert.equal(installed([], options).initialization, 'not_requested');

    assert.deepEqual(installed(argv, options), {
      status: 'npm_dependencies_valid',
      bun_pin: pin,
      initialization: 'delegated_successfully',
      runtime_activation: 'not_performed',
    });

    const defaults = installed(argv, {
      root,
      node: process.execPath,
      nodeVersion: manifest.engines.node,
      runBun: (_args, invocation) => {
        assert.deepEqual(invocation, { root, cwd: root, npmCli: npm, node: process.execPath, timeoutMs: 300_000 });

        return 0;
      },
    });

    assert.equal(defaults.initialization, 'delegated_successfully');
    assert.throws(() => install(argv, { ...options, runBun: () => 17 }), {
      message: 'Project initialization failed.',
      exitCode: 17,
    });

    checkDrift(file, argv, options);
    unlinkSync(entry);
    assert.equal(installed(['--check'], options).status, 'prerequisites_valid');
    assert.throws(() => install(argv, options), /Cannot find module for a declared npm dependency/);
    assert.equal(initialized, 1);
  } finally {
    npmCli.mockRestore();
  }
}

export function nodeVersion({ root, pin, manifest: file, npm }: Fixture) {
  const manifest = nodeManifest(pin);
  const writeManifest = () => writeFileSync(file, JSON.stringify(manifest));
  const npmCli = spyOn(toolchain, 'findNpmCli').mockReturnValue(npm);

  try {
    writeManifest();
    const node = process.execPath;
    assert.throws(() => install(['--check'], { root, node, nodeVersion: '0.0.0' }), /Node version must equal/);

    for (const version of ['v22.14.0', '22.14.0-dev', '01.14.0', '22.01.0', '22.14.00']) {
      manifest.engines.node = version;
      writeManifest();
      assert.throws(() => install(['--check'], { root, node, nodeVersion: version }), /Node version must equal/);
    }

    manifest.engines.node = process.versions.node;

    for (const version of ['^10', '10.x-extra', 'x10.x', '10.xx', '010.x']) {
      manifest.engines.npm = version;
      writeManifest();
      assert.throws(() => install(['--check'], { root, node }), /engines.npm must declare one major/);
    }

    for (const major of ['9', '123']) {
      manifest.engines.npm = major + '.x';
      writeManifest();
      writeFileSync(npm, `console.log('${major}.0.0');\n`);
      assert.doesNotThrow(() => install(['--check'], { root, node }));
    }

    manifest.engines.npm = '10.x';
    writeManifest();
    writeFileSync(npm, 'console.log("11.0.0");\n');
    assert.throws(() => install(['--check'], { root, node }), /npm version must satisfy/);
    writeFileSync(npm, 'process.exitCode = 7;\n');
    assert.throws(() => install(['--check'], { root, node }), {
      message: 'Node-adjacent npm prerequisite check failed.',
      exitCode: 7,
    });
    assert.throws(() => install(['--check'], { root, node: path.join(root, 'missing-node') }), {
      message: 'Node-adjacent npm prerequisite check failed.',
      exitCode: 1,
    });
    writeFileSync(npm, 'console.log("10.9.2");\n');

    assert.deepEqual(
      installed(['--check'], { root, nodeVersion: manifest.engines.node }),
      prerequisite(pin, process.versions.node, '10.9.2'),
    );
    writeFileSync(npm, `require('node:fs').appendFileSync(${JSON.stringify(file)}, '\\n'); console.log('10.9.2');\n`);
    assert.throws(() => install(['--check'], { root, node }), /Installer inputs changed/);
  } finally {
    npmCli.mockRestore();
  }
}

export function declaredEngines({ root, pin, manifest: file, npm }: Fixture) {
  const node = process.execPath;
  const nodeVersion = '22.14.12';
  const npmVersion = '10.9.12';
  const options = { root, node, nodeVersion, spawn: spawnSync };
  const metadata = { name: 'vida-agent', packageManager: `bun@${pin}` };
  writeFileSync(file, JSON.stringify(metadata));
  assert.throws(() => install(['--check'], options), {
    message: 'Node version must equal package.json engines.node: undefined',
  });
  writeFileSync(file, JSON.stringify({ ...metadata, engines: { bun: pin, node: nodeVersion } }));
  assert.throws(() => install(['--check'], options), {
    message: 'package.json engines.npm must declare one major as N.x.',
  });
  writeFileSync(file, JSON.stringify({ ...metadata, engines: { bun: '0.0.0', node: nodeVersion, npm: '10.x' } }));
  assert.throws(() => install(['--check'], { root, node, nodeVersion }), /Bun manifest mirrors differ/);

  writeFileSync(file, JSON.stringify({ ...metadata, engines: { bun: pin, node: nodeVersion, npm: '10.x' } }));
  writeFileSync(npm, "console.log('   10.9.12  ');\n");
  const npmCli = spyOn(toolchain, 'findNpmCli').mockReturnValue(npm);

  try {
    assert.deepEqual(installed(['--check'], options), prerequisite(pin, nodeVersion, npmVersion));
    assert.deepEqual(installed([], options), {
      status: 'npm_dependencies_valid',
      bun_pin: pin,
      initialization: 'not_requested',
      runtime_activation: 'not_performed',
    });

    for (const script of ["console.log('10.9.012');\n", '']) {
      writeFileSync(npm, script);
      assert.throws(() => install(['--check'], options), {
        message: 'npm version must satisfy package.json engines.npm: 10.x',
      });
    }
  } finally {
    npmCli.mockRestore();
  }
}

export function dependencyFailure({ root, pin, manifest: file, npm }: Fixture) {
  const node = process.execPath;
  const nodeVersion = process.versions.node;
  writeFileSync(npm, "console.log('10.9.2');\n");

  writeFileSync(file, JSON.stringify(nodeManifest(pin, nodeVersion)));
  const missing = spawnSync(path.join(root, 'missing-node'), ['--version'], { encoding: 'utf8' });
  assert.ok(missing.error);
  const silent = spawnSync(node, ['--eval', 'process.exit(23)'], { encoding: 'utf8' });
  assert.equal(silent.status, 23);
  const detail = 'd'.repeat(1100);

  const noisy = spawnSync(node, ['--eval', `console.error(${JSON.stringify(detail)}); process.exit(23)`], {
    encoding: 'utf8',
  });

  assert.equal(noisy.status, 23);
  const good = spawnSync(node, [npm, '--version'], { cwd: root, encoding: 'utf8' });
  assert.equal(good.status, 0);
  const options = { root, node, nodeVersion };
  const npmCli = spyOn(toolchain, 'findNpmCli').mockReturnValue(npm);
  const probe = spyOn(childProcess, 'spawnSync');

  try {
    const dependencyFailures = [
      [missing, missing.error.message],
      [silent, 'dependency resolution failed'],
      [noisy, detail.slice(0, 1024)],
      [{ ...good, error: new Error('resolver spawn refused') }, 'resolver spawn refused'],
      [{ ...good, signal: 'SIGTERM' }, 'dependency resolution failed'],
    ] as const;

    for (const [result, expected] of dependencyFailures) {
      probe.mockReturnValueOnce(good).mockReturnValueOnce(result);
      assert.throws(() => install([], options), {
        message: 'Cannot find module for a declared npm dependency: ' + expected,
      });
    }

    assert.equal(probe.mock.calls.length, dependencyFailures.length * 2);

    for (const [index, [executable, argv, launch]] of probe.mock.calls.entries()) {
      assert.equal(executable, node);
      assert.deepEqual(launch, { cwd: root, encoding: 'utf8', timeout: 30_000, windowsHide: true });

      if (index % 2 === 0) {
        assert.deepEqual(argv, [npm, '--version']);
      } else {
        assert.deepEqual(argv?.slice(0, 2), ['--input-type=module', '--eval']);
        assert.equal(argv?.at(-1), '[]');
      }
    }

    probe.mockClear();

    for (const result of [
      { ...good, error: new Error('npm spawn refused') },
      { ...good, signal: 'SIGTERM' as const },
      { ...good, status: -8 },
      { ...good, status: 1.5 },
    ]) {
      probe.mockReturnValueOnce(result);
      assert.throws(() => install(['--check'], options), {
        message: 'Node-adjacent npm prerequisite check failed.',
        exitCode: 1,
      });
    }
  } finally {
    probe.mockRestore();
    npmCli.mockRestore();
  }
}
