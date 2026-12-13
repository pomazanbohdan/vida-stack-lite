import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as childProcess from 'node:child_process';
import * as nodeFs from 'node:fs';
import type {
  PathOrFileDescriptor,
  ReadFileSyncOptions,
  ReadFileSyncOptionsWithBuffer,
  ReadFileSyncOptionsWithBufferEncoding,
  ReadFileSyncOptionsWithStringEncoding,
} from 'node:fs';
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import type { BufferView, NonSharedBuffer } from 'node:buffer';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, spyOn, test } from 'bun:test';
import * as toolchain from '../bin/bun.ts';
import { assertCliSubprocess } from '../tooling/mutation-cli-child.ts';
import agentPackage from '../package.json' with { type: 'json' };
import { z } from 'zod';

type InstallerModule = Pick<typeof import('../bin/install.ts'), 'install' | 'main' | 'readPortableLock'>;

const requireInstaller = createRequire(import.meta.url);
const installerModulePath = requireInstaller.resolve('../bin/install.ts');

function installer(): InstallerModule {
  const loaded: unknown = requireInstaller(installerModulePath);
  assert.ok(loaded);
  const exportedValues = z.record(z.string(), z.unknown()).parse(loaded);
  const installMethod = exportedValues.install;
  const mainMethod = exportedValues.main;
  const readPortableLockMethod = exportedValues.readPortableLock;
  assert.ok(installMethod instanceof Function);
  assert.ok(mainMethod instanceof Function);
  assert.ok(readPortableLockMethod instanceof Function);

  const install: InstallerModule['install'] = (...args) => {
    const result: unknown = installMethod.apply(loaded, args);

    const candidate = {
      value: result,
      isInstallerRecord(): this is { value: ReturnType<InstallerModule['install']> } {
        if (!(this.value instanceof Object)) return false;
        const prototype: unknown = Object.getPrototypeOf(this.value);

        return !Array.isArray(this.value) && prototype === Object.prototype;
      },
    };

    assert.ok(candidate.isInstallerRecord());

    return candidate.value;
  };

  const main: InstallerModule['main'] = (...args) => {
    const result: unknown = mainMethod.apply(loaded, args);

    assert.ok(result instanceof Promise);

    return result.then((value: void) => {
      assert.equal(value, undefined);
    });
  };

  const readPortableLock: InstallerModule['readPortableLock'] = (...args) => {
    const result: unknown = readPortableLockMethod.apply(loaded, args);
    assert.ok(Buffer.isBuffer(result));

    return result;
  };

  return { install, main, readPortableLock };
}

const install: InstallerModule['install'] = (...args) => installer().install(...args);
const main: InstallerModule['main'] = (...args) => installer().main(...args);
const readPortableLock: InstallerModule['readPortableLock'] = (...args) => installer().readPortableLock(...args);

const temporaryRoots = new Set<string>();

afterEach(() => {
  delete requireInstaller.cache[installerModulePath];

  for (const root of temporaryRoots) rmSync(root, { recursive: true, force: true });
  temporaryRoots.clear();
});

function fixture(dependencies: Readonly<Record<string, string>> = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'install-bun-toolchain-'));
  temporaryRoots.add(root);
  const pin = toolchain.readPin();
  mkdirSync(path.join(root, 'bin'));
  writeFileSync(path.join(root, '.bun-version'), `${pin}\n`);
  writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({
      name: 'vida-agent',
      version: '0.0.0',
      bin: agentPackage.bin,
      packageManager: `bun@${pin}`,
      engines: { bun: pin },
      dependencies,
    }),
  );
  writeFileSync(path.join(root, 'bun.lock'), '{}\n');
  writeFileSync(path.join(root, 'bunfig.toml'), '');

  for (const file of ['bin/bun.ts', 'bin/init.ts', 'bin/install.ts']) writeFileSync(path.join(root, file), '');

  return { root, pin };
}

function expectInstallerResult<T>(action: () => T): T {
  let result!: T;
  assert.doesNotThrow(() => {
    result = action();
  });

  return result;
}

type ReadFileObserver = (file: PathOrFileDescriptor, contents: string | ArrayBufferView) => void;

type ReadFileSyncReceiver = typeof nodeFs | undefined;

function observeReadFileSync(observer: ReadFileObserver): typeof nodeFs.readFileSync {
  const originalRead = nodeFs.readFileSync;
  const readMethod: Function = originalRead;

  function read<T extends NodeJS.ArrayBufferView>(
    file: PathOrFileDescriptor,
    options: ReadFileSyncOptionsWithBuffer<T>,
  ): BufferView<T>;
  function read(file: PathOrFileDescriptor, options?: ReadFileSyncOptionsWithBufferEncoding | null): NonSharedBuffer;
  function read(file: PathOrFileDescriptor, options: ReadFileSyncOptionsWithStringEncoding | BufferEncoding): string;
  function read(file: PathOrFileDescriptor, options: ReadFileSyncOptions): string | NonSharedBuffer;
  function read(
    this: ReadFileSyncReceiver,
    file: PathOrFileDescriptor,
    _options?: ReadFileSyncOptionsWithBuffer<NodeJS.ArrayBufferView> | ReadFileSyncOptions | BufferEncoding | null,
  ): string | ArrayBufferView {
    const contents: unknown = readMethod.apply(this, arguments);
    let observedContents: string | ArrayBufferView;

    if (ArrayBuffer.isView(contents)) observedContents = contents;
    else {
      const stringContents = String(contents);
      assert.equal(contents, stringContents);
      observedContents = stringContents;
    }

    observer(file, observedContents);

    return observedContents;
  }

  return read;
}

test.each([
  ['', SyntaxError],
  ['null', /package\.json must contain an object/],
  ['[]', /package\.json must contain an object/],
  ['42', /package\.json must contain an object/],
  ['{"engines":null}', /engines must contain an object/],
  ['{"engines":{"node":22}}', /engines\.node and engines\.npm must be strings/],
  ['{"engines":{"npm":10}}', /engines\.node and engines\.npm must be strings/],
  ['{"dependencies":[]}', /dependencies must map package names to version strings/],
  ['{"dependencies":{"fixture":1}}', /dependencies must map package names to version strings/],
] as const)('installer rejects malformed manifest %j before dispatch', (manifest, expected) => {
  const { root } = fixture();
  const file = path.join(root, 'package.json');
  writeFileSync(file, manifest);
  assert.throws(() => install([], { root, runBun: () => assert.fail('invalid manifest must not dispatch') }), expected);
  assert.equal(readFileSync(file, 'utf8'), manifest);
});

test.each([
  [['--check', '--check'], /Usage:/],
  [['--unknown', 'value'], /Usage:/],
  [Array<string>(1), /Usage:/],
  [['--repository'], /Usage:/],
  [['--repository', 'one', '--repository', 'two'], /Usage:/],
  [['--repository', 'fixture'], /Initialization arguments must be all present/],
  [['--project', 'app=.'], /Initialization arguments must be all present/],
  [['--check', '--project', 'app=.'], /Initialization arguments must be all present/],
  [['--project-root', 'relative', '--repository', 'fixture', '--project', 'app=.'], /canonical absolute project root/],
] as const)('installer rejects invalid arguments %j before reading package inputs', (args, expected) => {
  const { root } = fixture();
  unlinkSync(path.join(root, 'package.json'));
  assert.throws(() => install(args, { root }), expected);
});

test('installer rejects invalid repository and relative Bun executable before dispatch', () => {
  const { root } = fixture();
  const args = ['--project-root', root, '--repository', 'Invalid', '--project', 'app=.'];
  const runBun = () => assert.fail('invalid arguments must not dispatch');
  assert.throws(() => install(['--check', ...args], { root, runBun }), /Initialization arguments must be all present/);
  assert.throws(
    () => install(['--project-root', root, '--repository', 'fixture'], { root, runBun }),
    /Initialization arguments must be all present/,
  );
  assert.throws(
    () => install(['--project-root', root, '--project', 'app=.'], { root, runBun }),
    /Initialization arguments must be all present/,
  );
  assert.throws(
    () =>
      install(['--project-root', root + path.sep + '.', '--repository', 'fixture', '--project', 'app=.'], {
        root,
        runBun,
      }),
    /canonical absolute project root/,
  );
  assert.throws(() => install(args, { root, runBun }), /Repository must be a lowercase slug/);

  for (const repository of ['fixture_suffix', 'a'.repeat(65)]) {
    assert.throws(
      () => install(['--project-root', root, '--repository', repository, '--project', 'app=.'], { root, runBun }),
      /Repository must be a lowercase slug/,
    );
  }

  assert.throws(() => install([], { root, runBun, bunExecutable: 'bun' }), /Bun executable must be an absolute path/);
});

test('installer validates mappings before statting the initialization project', () => {
  const { root } = fixture();
  const project = path.join(root, 'missing');
  const initialize = ['--project-root', project, '--repository', 'fixture'];
  assert.throws(
    () => install([...initialize, '--project', 'app=../outside'], { root }),
    /Project root must be a non-empty safe repository-relative path/,
  );
  assert.throws(() => install([...initialize, '--project', 'app=.'], { root }), { code: 'ENOENT' });
});

test('installer requires directories and preserves the pinned manifest defaults', () => {
  const { root, pin } = fixture();
  assert.throws(() => install(['--check'], { root: path.join(root, 'bun.lock') }), /requires non-link directories/);
  const manifest = path.join(root, 'package.json');
  writeFileSync(manifest, JSON.stringify({ name: 'vida-agent', packageManager: `bun@${pin}` }));
  assert.throws(() => install(['--check'], { root }), /Bun manifest mirrors differ/);
  writeFileSync(manifest, JSON.stringify({ name: 'vida-agent', packageManager: `bun@${pin}`, engines: { bun: pin } }));
  assert.equal(expectInstallerResult(() => install([], { root })).status, 'bun_dependencies_valid');
  const foreign = '0.0.0';
  writeFileSync(path.join(root, '.bun-version'), foreign + '\n');
  writeFileSync(
    manifest,
    JSON.stringify({ name: 'vida-agent', packageManager: `bun@${foreign}`, engines: { bun: foreign } }),
  );
  assert.throws(() => install(['--check'], { root }), /Bun version must equal package.json and .bun-version/);
});

test('portable lock reader prefers the primary file and accepts the packed fallback', () => {
  const { root } = fixture();
  const defaultLock = fileURLToPath(new URL('../bun.lock', import.meta.url));
  assert.deepEqual(expectInstallerResult(readPortableLock), readFileSync(defaultLock));
  const primary = path.join(root, 'bun.lock');
  const portable = path.join(root, 'dist', 'portable', 'bun.lock');
  mkdirSync(path.dirname(portable), { recursive: true });
  writeFileSync(portable, 'packed lock\n');
  assert.deepEqual(
    expectInstallerResult(() => readPortableLock(root)),
    Buffer.from('{}\n'),
  );
  unlinkSync(primary);
  assert.deepEqual(
    expectInstallerResult(() => readPortableLock(root)),
    Buffer.from('packed lock\n'),
  );
  assert.equal(expectInstallerResult(() => install(['--check'], { root })).status, 'prerequisites_valid');
  unlinkSync(portable);
  assert.throws(() => readPortableLock(root), /Portable bundle is missing its lockfile/);
});

test('installer inputs reject nonregular manifests and linked lockfiles', () => {
  const { root } = fixture();
  const lock = path.join(root, 'bun.lock');
  const alias = path.join(root, 'alias');
  linkSync(lock, alias);
  assert.throws(() => readPortableLock(root), /Installer lockfile must be a regular unlinked file/);
  assert.throws(() => install(['--check'], { root }), /Installer input must be a regular unlinked file: bun\.lock/);
  unlinkSync(alias);
  const manifest = path.join(root, 'package.json');
  unlinkSync(manifest);
  mkdirSync(manifest);
  assert.throws(() => install(['--check'], { root }), /Installer input must be a regular unlinked file: package\.json/);
});

test('installer validates file kinds and every archive fallback directory', () => {
  const { root } = fixture();
  const lock = path.join(root, 'bun.lock');
  unlinkSync(lock);
  mkdirSync(lock);
  assert.throws(() => readPortableLock(root), { message: 'Installer lockfile must be a regular unlinked file.' });
  rmdirSync(lock);

  const dist = path.join(root, 'dist');
  const portable = path.join(dist, 'portable', 'bun.lock');
  mkdirSync(path.dirname(portable), { recursive: true });
  writeFileSync(portable, 'packed lock\n');
  const hardlink = path.join(dist, 'hardlink');
  linkSync(portable, hardlink);
  assert.throws(() => readPortableLock(root), { message: 'Portable bundle is missing its lockfile.' });
  unlinkSync(hardlink);

  const actual = path.join(root, 'actual-dist');
  renameSync(dist, actual);
  symlinkSync(actual, dist, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => readPortableLock(root), { message: 'Installer requires non-link directories.' });
});

test('installer rejects a directory link in a file slot and a link above a protected file', () => {
  const { root } = fixture();
  const { root: target } = fixture();
  const linkKind = process.platform === 'win32' ? 'junction' : 'dir';
  const manifest = path.join(root, 'package.json');
  const bytes = readFileSync(manifest);
  unlinkSync(manifest);
  symlinkSync(target, manifest, linkKind);
  assert.throws(() => install(['--check'], { root }), {
    message: 'Installer input must be a regular unlinked file: package.json',
  });
  renameSync(manifest, path.join(root, 'linked-manifest'));
  writeFileSync(manifest, bytes);

  const bin = path.join(root, 'bin');
  renameSync(bin, path.join(root, 'original-bin'));
  symlinkSync(path.join(target, 'bin'), bin, linkKind);
  assert.throws(() => install(['--check'], { root }), { message: 'Installer requires non-link directories.' });
});

test('installer refuses linked package roots before accepting their regular files', () => {
  const { root } = fixture();
  const alias = path.join(fixture().root, 'linked-package');
  symlinkSync(root, alias, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => readPortableLock(alias), /Installer requires non-link directories/);
  assert.throws(() => install(['--check'], { root: alias }), /Installer requires non-link directories/);
});

test('installer refuses a linked ancestor of a regular package root', () => {
  const { root: parent } = fixture();
  const root = path.join(parent, 'nested');
  mkdirSync(root);
  writeFileSync(path.join(root, 'bun.lock'), 'nested lock\n');
  assert.deepEqual(
    expectInstallerResult(() => readPortableLock(root)),
    Buffer.from('nested lock\n'),
  );

  const alias = path.join(fixture().root, 'linked-parent');
  symlinkSync(parent, alias, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => readPortableLock(path.join(alias, 'nested')), {
    message: 'Installer requires non-link directories.',
  });
});

test('installer checks each ancestor once per path observation, including the filesystem root', () => {
  const { root } = fixture();
  const lock = path.join(root, 'bun.lock');
  const filesystemRoot = path.parse(root).root;
  const ancestors = [root];

  for (let current = root; current !== filesystemRoot;) {
    current = path.dirname(current);
    ancestors.push(current);
  }

  const stats = spyOn(nodeFs, 'lstatSync');

  try {
    assert.deepEqual(
      expectInstallerResult(() => readPortableLock(root)),
      Buffer.from('{}\n'),
    );
    assert.deepEqual(
      stats.mock.calls.map(([file]) => file).filter((file) => file !== lock),
      ancestors,
    );
    stats.mockClear();
    const argv = ['--project-root', filesystemRoot, '--repository', 'fixture', '--project', 'app=.'];
    assert.equal(
      expectInstallerResult(() => install(argv, { root, runBun: () => 0 })).initialization,
      'delegated_successfully',
    );
    assert.deepEqual(
      stats.mock.calls.slice(0, 2).map(([file]) => file),
      [filesystemRoot, root],
    );
  } finally {
    stats.mockRestore();
  }
});

test('installer fingerprints each file boundary even when the concatenated payload matches', () => {
  const { root } = fixture();
  const left = path.join(root, 'bin/bun.ts');
  const right = path.join(root, 'bin/init.ts');
  writeFileSync(left, 'a');
  writeFileSync(right, '\u0000bc');
  assert.throws(
    () =>
      install([], {
        root,
        runBun: () => {
          writeFileSync(left, 'a\u0000');
          writeFileSync(right, 'bc');

          return 0;
        },
      }),
    { message: 'Installer inputs changed; stop and reconcile before retrying.' },
  );
});

test('embedded installer binds the root, delegates initialization and rechecks input bytes', () => {
  const { root, pin } = fixture();
  const argv = ['--project-root', root, '--repository', 'fixture', '--project', 'app=.'];
  const embedded = spyOn(toolchain, 'standaloneRuntime').mockReturnValue({ root, executable: process.execPath });
  const run = spyOn(toolchain, 'runPinnedBun').mockReturnValue(0);

  try {
    assert.throws(() => install(['--check'], { root: path.dirname(root) }), /Embedded installer package root differs/);
    assert.deepEqual(
      expectInstallerResult(() => install(['--check'])),
      {
        status: 'prerequisites_valid',
        bun_pin: pin,
        runtime: 'embedded',
        initialization: 'not_requested',
      },
    );
    assert.deepEqual(
      expectInstallerResult(() => install([])),
      {
        status: 'embedded_runtime_valid',
        bun_pin: pin,
        initialization: 'not_requested',
        runtime_activation: 'not_performed',
      },
    );
    assert.equal(run.mock.calls.length, 0);
    const init = [path.join(root, 'bin/init.ts'), ...argv];
    const options = { root, cwd: root, executable: process.execPath };
    assert.deepEqual(
      expectInstallerResult(() => install(argv)),
      {
        status: 'embedded_runtime_valid',
        bun_pin: pin,
        initialization: 'delegated_successfully',
        runtime_activation: 'not_performed',
      },
    );
    assert.deepEqual(run.mock.calls, [[init, options]]);
    run.mockReturnValueOnce(17);
    assert.throws(() => install(argv), { message: 'Project initialization failed.', exitCode: 17 });
    run.mockImplementationOnce(() => {
      writeFileSync(path.join(root, 'bun.lock'), 'changed during initialization\n');

      return 0;
    });
    assert.throws(() => install(argv), /Installer inputs changed/);
  } finally {
    run.mockRestore();
    embedded.mockRestore();
  }
});

test('embedded prerequisites refuse a manifest change between snapshots', () => {
  const { root } = fixture();
  const manifest = path.join(root, 'package.json');
  let reads = 0;
  const embedded = spyOn(toolchain, 'standaloneRuntime').mockReturnValue({ root, executable: process.execPath });

  const readWithSnapshotChange = observeReadFileSync((file, contents) => {
    if (file === manifest && ++reads === 1) {
      if (!Buffer.isBuffer(contents)) throw new TypeError('Installer snapshots must read manifest bytes.');
      writeFileSync(manifest, contents.toString() + '\n');
    }
  });

  const files = spyOn(nodeFs, 'readFileSync').mockImplementation(readWithSnapshotChange);

  try {
    assert.throws(() => install(['--check']), {
      message: 'Installer inputs changed; stop and reconcile before retrying.',
    });
    assert.equal(reads, 2);
  } finally {
    files.mockRestore();
    embedded.mockRestore();
  }
});

test('Node-compatible installer path checks npm and resolves declared entries before initialization', () => {
  const { root, pin } = fixture();
  const file = path.join(root, 'package.json');
  const npm = path.join(root, 'npm-cli.js');
  const canonicalRoot = realpathSync.native(root);
  writeFileSync(
    npm,
    `const cwd = require('node:fs').realpathSync.native(process.cwd());
if (process.argv[2] !== '--version' || cwd !== ${JSON.stringify(canonicalRoot)}) process.exit(9);
console.log('10.9.2');
`,
  );

  const manifest = {
    name: 'vida-agent',
    packageManager: `bun@${pin}`,
    engines: { bun: pin, node: '22.14.0', npm: '10.x' },
    dependencies: { 'installer-node-fixture': '1.0.0' },
  };

  writeFileSync(file, JSON.stringify(manifest));
  const dependency = path.join(root, 'node_modules', 'installer-node-fixture');
  mkdirSync(dependency, { recursive: true });
  writeFileSync(path.join(dependency, 'package.json'), '{"type":"module","exports":"./index.js"}');
  const entry = path.join(dependency, 'index.js');
  writeFileSync(entry, 'export const fixture = true;\n');
  const npmCli = spyOn(toolchain, 'findNpmCli').mockReturnValue(npm);
  const argv = ['--project-root', root, '--repository', 'fixture', '--project', 'app=.'];
  let initialized = 0;

  const options: NonNullable<Parameters<typeof install>[1]> = {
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
    assert.equal(expectInstallerResult(() => install(['--check'], options)).status, 'prerequisites_valid');
    assert.equal(expectInstallerResult(() => install([], options)).initialization, 'not_requested');
    assert.deepEqual(
      expectInstallerResult(() => install(argv, options)),
      {
        status: 'npm_dependencies_valid',
        bun_pin: pin,
        initialization: 'delegated_successfully',
        runtime_activation: 'not_performed',
      },
    );
    assert.equal(
      expectInstallerResult(() =>
        install(argv, {
          root,
          node: process.execPath,
          nodeVersion: manifest.engines.node,
          runBun: (_args, invocation) => {
            assert.deepEqual(invocation, { root, cwd: root, npmCli: npm, node: process.execPath, timeoutMs: 300_000 });

            return 0;
          },
        }),
      ).initialization,
      'delegated_successfully',
    );
    assert.throws(() => install(argv, { ...options, runBun: () => 17 }), {
      message: 'Project initialization failed.',
      exitCode: 17,
    });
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
      { message: 'Installer inputs changed; stop and reconcile before retrying.' },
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
      { message: 'Installer inputs changed; stop and reconcile before retrying.' },
    );
    writeFileSync(file, originalManifest);
    unlinkSync(entry);
    assert.equal(expectInstallerResult(() => install(['--check'], options)).status, 'prerequisites_valid');
    assert.throws(() => install(argv, options), /Cannot find module for a declared npm dependency/);
    assert.equal(initialized, 1);
  } finally {
    npmCli.mockRestore();
  }
});

test('Node-compatible installer refuses incompatible versions, failed probes and drift', () => {
  const { root, pin } = fixture();
  const file = path.join(root, 'package.json');
  const npm = path.join(root, 'npm-cli.js');

  const manifest = {
    name: 'vida-agent',
    packageManager: `bun@${pin}`,
    engines: { bun: pin, node: process.versions.node, npm: '10.x' },
  };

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
      expectInstallerResult(() => install(['--check'], { root, nodeVersion: manifest.engines.node })),
      {
        status: 'prerequisites_valid',
        node: process.versions.node,
        npm: '10.9.2',
        bun_pin: pin,
        bun_resolution: 'not_checked',
        dependencies: 'not_checked',
        initialization: 'not_requested',
      },
    );
    writeFileSync(npm, `require('node:fs').appendFileSync(${JSON.stringify(file)}, '\\n'); console.log('10.9.2');\n`);
    assert.throws(() => install(['--check'], { root, node }), /Installer inputs changed/);
  } finally {
    npmCli.mockRestore();
  }
});

test('Node-compatible installer checks declared engines and accepts two-digit stable patch versions', () => {
  const { root, pin } = fixture();
  const file = path.join(root, 'package.json');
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
  const npm = path.join(root, 'npm-cli.js');
  writeFileSync(npm, "console.log('   10.9.12  ');\n");
  const npmCli = spyOn(toolchain, 'findNpmCli').mockReturnValue(npm);

  try {
    assert.deepEqual(
      expectInstallerResult(() => install(['--check'], options)),
      {
        status: 'prerequisites_valid',
        node: nodeVersion,
        npm: npmVersion,
        bun_pin: pin,
        bun_resolution: 'not_checked',
        dependencies: 'not_checked',
        initialization: 'not_requested',
      },
    );
    assert.deepEqual(
      expectInstallerResult(() => install([], options)),
      {
        status: 'npm_dependencies_valid',
        bun_pin: pin,
        initialization: 'not_requested',
        runtime_activation: 'not_performed',
      },
    );
    writeFileSync(npm, "console.log('10.9.012');\n");
    assert.throws(() => install(['--check'], options), {
      message: 'npm version must satisfy package.json engines.npm: 10.x',
    });
    writeFileSync(npm, '');
    assert.throws(() => install(['--check'], options), {
      message: 'npm version must satisfy package.json engines.npm: 10.x',
    });
  } finally {
    npmCli.mockRestore();
  }
});

test('Node-compatible installer reports the captured dependency failure with bounded detail', () => {
  const { root, pin } = fixture();
  const node = process.execPath;
  const nodeVersion = process.versions.node;
  const npm = path.join(root, 'npm-cli.js');
  writeFileSync(npm, "console.log('10.9.2');\n");
  writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({
      name: 'vida-agent',
      packageManager: `bun@${pin}`,
      engines: { bun: pin, node: nodeVersion, npm: '10.x' },
    }),
  );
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
});

test('default Bun installer check qualifies the absolute pinned host without Node or npm metadata', () => {
  const { root, pin } = fixture();

  const result = expectInstallerResult(() =>
    install(['--check'], {
      root,
      env: { PATH: '' },
      runBun: () => assert.fail('check must not resolve or initialize dependencies'),
    }),
  );

  assert.equal(process.versions.bun, pin);
  assert.deepEqual(result, {
    status: 'prerequisites_valid',
    bun: pin,
    bun_executable: process.execPath,
    bun_pin: pin,
    runtime: 'bun',
    bun_resolution: 'not_checked',
    dependencies: 'not_checked',
    initialization: 'not_requested',
  });
  assert.equal(path.isAbsolute(String(result.bun_executable)), true);
});

test('Bun installer prerequisites check reads the manifest exactly three times', () => {
  const { root } = fixture();
  const manifest = path.join(root, 'package.json');
  let reads = 0;

  const readForCounting = observeReadFileSync((file) => {
    if (file === manifest) reads++;
  });

  const reader = spyOn(nodeFs, 'readFileSync').mockImplementation(readForCounting);

  try {
    assert.equal(expectInstallerResult(() => install(['--check'], { root })).status, 'prerequisites_valid');
    assert.equal(reads, 3);
  } finally {
    reader.mockRestore();
  }
});

test('the direct installer entrypoint returns help, prerequisites and a usage failure', () => {
  const pin = toolchain.readPin();
  const entry = fileURLToPath(new URL('../bin/install.ts', import.meta.url));
  const config = fileURLToPath(new URL('../bunfig.toml', import.meta.url));

  const launch = (flag: string, check: Parameters<typeof assertCliSubprocess>[1]) =>
    assertCliSubprocess(
      {
        executable: process.execPath,
        argv: ['--no-env-file', '--no-install', '--config=' + config, entry, flag],
        options: { encoding: 'utf8', windowsHide: true, timeout: 4000 },
      },
      check,
    );

  launch('--help', (help) => {
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /"schema":"VidaAgentCommandResult\/v1"/);
    assert.match(help.stdout, /"status":"help"/);
    assert.match(help.stdout, /"command":"install"/);
  });
  launch('--check', (check) => {
    assert.equal(check.status, 0, check.stderr);
    assert.match(check.stdout, /"status":"prerequisites_valid"/);
    assert.match(check.stdout, /"runtime":"bun"/);
    assert.ok(check.stdout.includes(`"bun_pin":"${pin}"`));
  });
  launch('--invalid', (invalid) => {
    assert.equal(invalid.status, 1, invalid.stderr);
    assert.equal(invalid.stdout, '');
    assert.match(invalid.stderr, /^Usage: vida-agent install /);
  });
});

test('the installer CLI preserves dependency exit status and formats thrown values', async () => {
  const { root } = fixture();
  const stderr = spyOn(console, 'error').mockImplementation(() => {});

  try {
    const exit = { exitCode: 0, exit: () => assert.fail('failure records an exit code without exiting directly') };
    await assert.doesNotReject(() => main({ args: [], options: { root, runBun: () => 23 }, exit }));
    assert.equal(exit.exitCode, 23);
    assert.deepEqual(stderr.mock.calls, [['Bun dependency entrypoint check failed.']]);
    stderr.mockClear();

    const runBun = () => {
      throw 'dependency runner refused the request';
    };

    await assert.doesNotReject(() => main({ args: [], options: { root, runBun }, exit }));
    assert.equal(exit.exitCode, 1);
    assert.deepEqual(stderr.mock.calls, [['dependency runner refused the request']]);
    stderr.mockClear();
    const badExitCode = Object.assign(new Error('dependency runner failed'), { exitCode: '17' });
    await assert.doesNotReject(() =>
      main({
        args: [],
        options: {
          root,
          runBun: () => {
            throw badExitCode;
          },
        },
        exit,
      }),
    );
    assert.equal(exit.exitCode, 1);
    assert.deepEqual(stderr.mock.calls, [['dependency runner failed']]);
    stderr.mockClear();

    const hiddenExitCode = new Proxy(Object.assign(new Error('runner omitted exit code'), { exitCode: 17 }), {
      has(target, key) {
        return key !== 'exitCode' && Reflect.has(target, key);
      },
    });

    await assert.doesNotReject(() =>
      main({
        args: [],
        options: {
          root,
          runBun: () => {
            throw hiddenExitCode;
          },
        },
        exit,
      }),
    );
    assert.equal(exit.exitCode, 1);
    assert.deepEqual(stderr.mock.calls, [['runner omitted exit code']]);
  } finally {
    stderr.mockRestore();
  }
});

test('the installer reads a runner exit-code getter once', async () => {
  const { root } = fixture();
  let reads = 0;

  const failure = Object.defineProperty(new Error('runner failed'), 'exitCode', {
    get: () => (++reads === 1 ? 17 : 19),
  });

  const stderr = spyOn(console, 'error').mockImplementation(() => {});

  try {
    const exit = { exitCode: 0, exit: () => assert.fail('failure records the status on the exit target') };
    await assert.doesNotReject(() =>
      main({
        args: [],
        options: {
          root,
          runBun: () => {
            throw failure;
          },
        },
        exit,
      }),
    );
    assert.equal(exit.exitCode, 17);
    assert.equal(reads, 1);
  } finally {
    stderr.mockRestore();
  }
});

test('embedded public install --check stays in the running dispatcher', () => {
  const { root, pin } = fixture();
  const entrypoint = fileURLToPath(new URL('../bin/vida-agent.ts', import.meta.url));
  const executable = realpathSync.native(process.execPath);
  const cwd = path.join(root, 'foreign-cwd');
  mkdirSync(cwd);
  writeFileSync(path.join(root, 'bin/install.ts'), 'throw new Error("unexpected forwarded installation check");\n');

  for (const command of ['install', 'vida-agent-install']) {
    assertCliSubprocess(
      {
        executable,
        argv: ['--no-env-file', '--no-install', entrypoint, command, '--check'],
        options: {
          cwd,
          env: {
            ...process.env,
            BUN_BE_BUN: '1',
            VIDA_STANDALONE_ROOT: path.resolve(root),
            VIDA_STANDALONE_EXECUTABLE: executable,
          },
          encoding: 'utf8',
          windowsHide: true,
          timeout: 5_000,
        },
      },
      (child) => {
        if (child.error || child.signal || child.status === null) {
          temporaryRoots.delete(root);
          console.error('Retained embedded installation check fixture: ' + root);
        }

        assert.equal(child.error, undefined);
        assert.equal(child.signal, null);
        assert.equal(child.status, 0, child.stderr);
        assert.deepEqual(JSON.parse(child.stdout), {
          status: 'prerequisites_valid',
          bun_pin: pin,
          runtime: 'embedded',
          initialization: 'not_requested',
        });
        assert.deepEqual(readdirSync(cwd), []);
      },
    );
  }
});

test('default Bun installer resolves a declared local dependency with its pinned executable and no Node PATH', () => {
  const { root } = fixture({ 'fixture-dependency': '1.0.0' });
  const dependency = path.join(root, 'node_modules/fixture-dependency');
  mkdirSync(dependency, { recursive: true });
  writeFileSync(
    path.join(dependency, 'package.json'),
    JSON.stringify({ name: 'fixture-dependency', version: '1.0.0', exports: './index.ts' }),
  );
  writeFileSync(path.join(dependency, 'index.ts'), 'export const fixture = true;\n');
  const result = expectInstallerResult(() => install([], { root, env: { PATH: '' } }));
  assert.equal(result.status, 'bun_dependencies_valid');
  assert.equal(result.initialization, 'not_requested');
});

test('missing declared dependency fails without installation or initialization effects', () => {
  const { root } = fixture({ 'vida-nonexistent-fixture-dependency': '1.0.0' });
  const before = readdirSync(root).sort();
  const lock = readFileSync(path.join(root, 'bun.lock'));
  assert.throws(() => install([], { root, env: { PATH: '' } }), /Bun dependency entrypoint check|Pinned Bun/u);
  assert.deepEqual(readdirSync(root).sort(), before);
  assert.deepEqual(readFileSync(path.join(root, 'bun.lock')), lock);
  assert.equal(existsSync(path.join(root, 'node_modules')), false);
});

for (const initialize of [false, true])
  test(`Bun installer preserves runner options and initialization order (init=${initialize})`, () => {
    const { root, pin } = fixture();
    const events: string[] = [];
    const env = { PATH: '' };

    const spawn: NonNullable<NonNullable<Parameters<typeof install>[1]>['spawn']> = () =>
      assert.fail('injected runner owns dispatch');

    const projects = ['--project', 'app=.', '--project', 'docs=docs'];
    const args = initialize ? ['--repository', 'fixture', ...projects, '--project-root', root] : [];

    const runBun: NonNullable<Parameters<typeof install>[1]>['runBun'] = (argv, options) => {
      events.push(argv.includes('--eval') ? 'dependencies' : 'initialization');
      assert.deepEqual(options, { root, cwd: root, executable: process.execPath, timeoutMs: 1234, spawn, env });

      if (argv.includes('--eval')) {
        assert.deepEqual(argv.slice(0, 3), [
          '--no-env-file',
          '--no-install',
          `--config=${path.join(root, 'bunfig.toml')}`,
        ]);
        assert.equal(argv.at(-1), '[]');
      } else {
        assert.deepEqual(argv, [
          path.join(root, 'bin/init.ts'),
          '--project-root',
          root,
          '--repository',
          'fixture',
          ...projects,
        ]);
      }

      return 0;
    };

    const options = {
      root,
      get bunExecutable() {
        events.push('executable');

        return process.execPath;
      },
      get runBun() {
        events.push('runner');

        return runBun;
      },
      get bunTimeoutMs() {
        events.push('timeout');

        return 1234;
      },
      get env() {
        events.push('env');

        return env;
      },
      get spawn() {
        events.push('spawn');

        return spawn;
      },
    };

    const result = expectInstallerResult(() => install(args, options));
    assert.deepEqual(events, [
      'executable',
      'runner',
      'timeout',
      'spawn',
      'spawn',
      'env',
      'env',
      'dependencies',
      ...(initialize ? ['initialization'] : []),
    ]);
    assert.deepEqual(result, {
      status: 'bun_dependencies_valid',
      bun_pin: pin,
      initialization: initialize ? 'delegated_successfully' : 'not_requested',
      runtime_activation: 'not_performed',
    });
  });

test('Bun check returns before reading runner options or dispatching a process', () => {
  const { root } = fixture();
  const fail = (): never => assert.fail('check must not read runner options');

  const options = {
    root,
    get runBun() {
      return fail();
    },
    get bunTimeoutMs() {
      return fail();
    },
    get spawn() {
      return fail();
    },
    get env() {
      return fail();
    },
  };

  const result = expectInstallerResult(() => install(['--check'], options));
  assert.equal(result.status, 'prerequisites_valid');
});

test.each([
  'dependency-failure',
  'dependency-drift',
  'initialization-failure',
  'initialization-throw',
  'initialization-drift',
  'initialization-throw-and-drift',
] as const)('Bun installer retains causal guards for %s', (fault) => {
  const { root } = fixture();
  const argv = ['--project-root', root, '--repository', 'fixture', '--project', 'app=.'];
  const events: string[] = [];
  const bodyError = new Error('initializer body failed');

  const runBun: NonNullable<Parameters<typeof install>[1]>['runBun'] = (args) => {
    const dependency = args.includes('--eval');
    events.push(dependency ? 'dependencies' : 'initialization');

    if ((dependency && fault === 'dependency-drift') || (!dependency && fault.endsWith('drift')))
      writeFileSync(path.join(root, 'bun.lock'), 'foreign change\n');

    if (!dependency && fault.includes('throw')) throw bodyError;

    return (dependency && fault === 'dependency-failure') || (!dependency && fault === 'initialization-failure')
      ? 7
      : 0;
  };

  const expected = fault.includes('drift')
    ? /Installer inputs changed/
    : fault === 'dependency-failure'
      ? /Bun dependency entrypoint check failed/
      : /Project initialization failed/;

  if (fault === 'initialization-throw')
    assert.throws(
      () => install(argv, { root, runBun }),
      (error) => error === bodyError,
    );
  else if (fault === 'dependency-failure' || fault === 'initialization-failure')
    assert.throws(
      () => install(argv, { root, runBun }),
      (error) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, expected);
        assert.ok('exitCode' in error);
        assert.equal(error.exitCode, 7);

        return true;
      },
    );
  else assert.throws(() => install(argv, { root, runBun }), expected);
  assert.deepEqual(events, fault.startsWith('dependency-') ? ['dependencies'] : ['dependencies', 'initialization']);
});
