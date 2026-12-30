import assert from 'node:assert/strict';
import { test, expect, spyOn } from 'bun:test';
import * as fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import {
  prepareDevelopmentController,
  inspectDevelopmentController,
  developmentControllerChildDiagnostic as diagnosticFor,
  main,
} from '../bin/development-controller.ts';
import { readPortableLock } from '../bin/install.ts';
import * as controllerInstall from '../bin/install.ts';
import { initializeProject } from '../bin/init.ts';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';

import { callWithUntrustedArguments } from './helpers/untrusted-call.ts';
import * as fixture from './helpers/development-controller-fixture.ts';
import * as preparation from './helpers/development-controller-preparation.ts';
import { verifyController, checkScope, checkPackageDrift } from './helpers/development-controller-qualification.ts';

test('controller checks the Bun pin against the manifest captured for package identity', async () => {
  const manifestPath = path.join(fs.realpathSync(fixture.packageRoot), 'package.json');
  const manifest = fs.readFileSync(manifestPath, 'utf8');
  const wrongPin = manifest.replace(/"packageManager"\s*:\s*"bun@[^"]+"/u, '"packageManager": "bun@0.0.0"');
  assert.notEqual(wrongPin, manifest);
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'vida-controller-manifest-')));
  const target = path.join(scratch, 'source');
  fs.mkdirSync(target);
  const originalRead = fs.readFileSync;
  let manifestReads = 0;

  const readFileSyncImpl = new Proxy(originalRead, {
    apply(target, _receiver, args) {
      if (args[0] === manifestPath && args[1] === 'utf8' && ++manifestReads === 1) return wrongPin;

      return callWithUntrustedArguments(target, args);
    },
  });

  const read = spyOn(fs, 'readFileSync').mockImplementation(readFileSyncImpl);

  const lock = spyOn(controllerInstall, 'readPortableLock').mockImplementation(() => {
    throw new Error(`Controller accepted a different manifest after ${manifestReads} reads.`);
  });

  try {
    await assert.rejects(
      () => prepareDevelopmentController({ target, controllerRoot: path.join(scratch, 'controller') }),
      /Bun manifest mirrors differ/,
    );
    expect(manifestReads).toBe(1);
    expect(lock).not.toHaveBeenCalled();
  } finally {
    lock.mockRestore();
    read.mockRestore();
    fixture.cleanupOwnedFixture(scratch);
  }
});

test('controller failure diagnostics preserve bounded sanitized terminal fields without claiming no effects', () => {
  const diagnostic = diagnosticFor(
    {
      status: null,
      signal: 'SIGTERM',
      stdout: `Bearer private-value\n${'x'.repeat(5000)}`,
      stderr: 'token=private-value',
      error: new Error('password=private-value'),
    },
    120001.4,
  );

  expect(diagnostic.signal).toBe('SIGTERM');
  expect(diagnostic.status).toBeNull();
  expect(diagnostic.elapsed_ms).toBe(120001);
  expect(diagnostic.stdout.truncated).toBe(true);
  expect(diagnostic.stdout.text.length).toBe(4096);
  expect(JSON.stringify(diagnostic)).not.toContain('private-value');
  expect(diagnostic.outcome).toBe('child_failure_effects_unknown');
});

test('controller failure diagnostics decode buffers and byte views before redaction', () => {
  const stdout = Buffer.from(`Bearer private-value\n${'x'.repeat(5000)}`);
  const stderr = Buffer.from('packet refused: token=private-value\n\u041f\u043e\u043c\u0438\u043b\u043a\u0430');
  const prefix = Buffer.from('outside-view-prefix');
  const suffix = Buffer.from('outside-view-suffix');
  const backing = new Uint8Array(prefix.length + stderr.length + suffix.length);
  backing.set(prefix);
  backing.set(stderr, prefix.length);
  backing.set(suffix, prefix.length + stderr.length);

  for (const streams of [
    { stdout, stderr },
    { stdout: new Uint8Array(stdout), stderr: backing.subarray(prefix.length, prefix.length + stderr.length) },
  ]) {
    const diagnostic = diagnosticFor({ status: 1, signal: null, ...streams }, 12);
    expect(diagnostic.status).toBe(1);
    expect(diagnostic.stderr.text).toBe('packet refused: token=[redacted]\n\u041f\u043e\u043c\u0438\u043b\u043a\u0430');
    expect(diagnostic.stdout.text.startsWith('Bearer [redacted]\n')).toBe(true);
    expect(diagnostic.stdout.text.length).toBe(4096);
    expect(diagnostic.stdout.truncated).toBe(true);
    expect(diagnostic.stderr.truncated).toBe(false);
    expect(JSON.stringify(diagnostic)).not.toContain('private-value');
    expect(JSON.stringify(diagnostic)).not.toContain('outside-view-');
    expect(diagnostic.outcome).toBe('child_failure_effects_unknown');
  }

  const empty = diagnosticFor({ status: 1, signal: null, stdout: Buffer.alloc(0), stderr: new Uint8Array(0) }, 0);

  expect(empty.stdout).toEqual({ text: '', truncated: false });
  expect(empty.stderr).toEqual({ text: '', truncated: false });
});

test('controller diagnostics normalize absent and scalar failures without exposing credentials', () => {
  const failure = { status: 1, signal: null, stdout: null, stderr: null };

  for (const [value, rendered] of [
    [null, ''],
    [false, 'false'],
    [42, '42'],
    [{}, ''],
  ] as const) {
    const diagnostic = diagnosticFor({ ...failure, error: { message: value } }, -1.4);

    expect(diagnostic.elapsed_ms).toBe(0);
    expect(diagnostic.error).toEqual({ text: '', truncated: false });

    const scalar = diagnosticFor({ ...failure, error: value }, 0);

    expect(scalar.error).toEqual(value ? { text: rendered, truncated: false } : null);
  }

  const credential = diagnosticFor({ ...failure, error: 'https://user:private-value@example.test/refused' }, 0);

  expect(credential.error).toEqual({ text: 'https://[redacted]@example.test/refused', truncated: false });
});

test('controller CLI rejects malformed options and absent commands before creating a controller', async () => {
  const cases: readonly (readonly [readonly string[], RegExp])[] = [
    [[], /development-controller prepare/],
    [['inspect'], /Required controller option/],
    [['inspect', '--controller-root'], /Invalid controller option/],
    [['inspect', '--controller-root', ''], /Invalid controller option/],
    [['inspect', '--controller-root', '/unused', '--controller-root', '/other'], /Invalid controller option/],
    [['prepare', '--controller-root', '/unused'], /Required controller option/],
    [['inspect', '--controller-root', '/unused', '--', 'scope'], /Unexpected controller arguments/],
    [['exec', '--controller-root', '/unused', '--'], /Controlled command is missing/],
    [['exec', '--controller-root', '/unused', '--', 'vida-agent'], /Controlled command is missing/],
    [['exec', '--controller-root', '/unused', '--', 'unsupported'], /supported target command/],
    [['exec', '--controller-root', '/unused', '--', 'scope'], /exact original target/],
    [
      ['exec', '--controller-root', '/unused', '--', 'scope', '--project-root', '/target', '--project-root'],
      /exact original target/,
    ],
  ];

  await fixture.withOutput(async (output) => {
    for (const [args, error] of cases) await assert.rejects(main([...args]), error);
    expect(output).toEqual([]);
  });
});

test('controller inspection preserves the missing-root cause without disclosing the path', async () => {
  await fixture.withControllerFixture('missing-', async (scratch) => {
    const missing = path.join(scratch, 'missing');
    await assert.rejects(inspectDevelopmentController({ controllerRoot: missing }), (error) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, 'Development controller root is unavailable.');
      assert.ok(error.cause instanceof Error);
      const codeValue: unknown = Object.getOwnPropertyDescriptor(error.cause, 'code')?.value;

      assert.equal(codeValue, 'ENOENT');

      return true;
    });
    const linked = path.join(scratch, 'dangling');
    fs.symlinkSync(missing, linked, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(inspectDevelopmentController({ controllerRoot: linked }), /root is unavailable/);
  });
});

test('controller construction rejects real private copy corruption before installing dependencies', async () => {
  await fixture.withControllerFixture('copy-fault-', async (scratch) => {
    const controllerRoot = path.join(scratch, 'controller');
    const nativeCopy = fs.copyFileSync;
    const copiedInputs: { file: string; bytes: Buffer }[] = [];
    const sourceRoot = await fixture.initializeSourceTarget(scratch);

    const copy = spyOn(fs, 'copyFileSync').mockImplementation((source, destination, mode) => {
      nativeCopy(source, destination, mode);

      if (
        copiedInputs.length === 0 &&
        isStringValue(source) &&
        isStringValue(destination) &&
        destination.startsWith(path.join(controllerRoot, 'package') + path.sep)
      ) {
        copiedInputs.push({ file: source, bytes: fs.readFileSync(source) });
        fs.writeFileSync(
          destination,
          Buffer.concat([fs.readFileSync(destination), Buffer.from('\nprivate copy fault\n')]),
        );
      }
    });

    try {
      await assert.rejects(
        prepareDevelopmentController({ target: sourceRoot, controllerRoot }),
        /Executing package changed during construction/,
      );
    } finally {
      copy.mockRestore();
    }

    expect(copiedInputs).toHaveLength(1);
    const [copied] = copiedInputs;
    assert.ok(copied);
    assert.deepEqual(fs.readFileSync(copied.file), copied.bytes);
    expect(fs.existsSync(path.join(controllerRoot, 'controller.json'))).toBe(false);
    expect(fs.existsSync(path.join(controllerRoot, 'observations'))).toBe(false);
  });
});

test('controller construction rejects inconsistent lock observations without writing Source', async () => {
  await fixture.withControllerFixture('lock-fault-', async (scratch) => {
    const controllerRoot = path.join(scratch, 'controller');
    const nativeLock = controllerInstall.readPortableLock;
    const originalLock = nativeLock(fixture.packageRoot);
    const sourceReads: Buffer[] = [];
    const sourceRoot = await fixture.initializeSourceTarget(scratch);

    const lock = spyOn(controllerInstall, 'readPortableLock').mockImplementation((root) => {
      const bytes = nativeLock(root);

      if (root === fixture.packageRoot) {
        sourceReads.push(bytes);

        if (sourceReads.length === 2) return Buffer.concat([bytes, Buffer.from('\n')]);
      }

      return bytes;
    });

    try {
      await assert.rejects(
        prepareDevelopmentController({ target: sourceRoot, controllerRoot }),
        /Executing package lock changed during construction/,
      );
    } finally {
      lock.mockRestore();
    }

    expect(sourceReads).toHaveLength(2);

    for (const bytes of sourceReads) expect(bytes).toEqual(originalLock);
    expect(readPortableLock(fixture.packageRoot)).toEqual(originalLock);
    expect(fs.existsSync(path.join(controllerRoot, 'controller.json'))).toBe(false);
    expect(fs.existsSync(path.join(controllerRoot, 'observations'))).toBe(false);
  });
});

test('qualified development controller preserves Source identity and accepts a scoped new target bin through unchanged current code', async () => {
  await import('../src/config/runtime-config.ts');

  await fixture.withControllerFixture('', async (scratch) => {
    const controllerRoot = path.join(scratch, 'controller');
    const sourceRoot = await fixture.initializeSourceTarget(scratch);
    await preparation.checkInstallFault(scratch, sourceRoot);
    const prepared = await preparation.prepareController(controllerRoot, sourceRoot);
    await preparation.checkPreparedMetadata(scratch, controllerRoot, sourceRoot, prepared);
    const foreignFixture = await preparation.checkRejectedChildren(scratch, controllerRoot, prepared);
    const ready = await verifyController(controllerRoot, sourceRoot);
    await checkScope(scratch, controllerRoot, sourceRoot, prepared, ready);
    await checkPackageDrift(controllerRoot, ready, foreignFixture);
  });
}, 180000);

test('development controller rejects an active selector and an overlapping or linked target before construction', async () => {
  await fixture.withControllerFixture('deny-', async (scratch) => {
    fs.mkdirSync(path.join(scratch, '.agent'));
    fs.writeFileSync(path.join(scratch, '.agent/active-runtime-selector.v1.json'), '{}');

    const deny = async (target: string, reason: string, controllerRoot = path.join(scratch, 'controller')) => {
      await Promise.resolve(expect(prepareDevelopmentController({ target, controllerRoot })).rejects.toThrow(reason));
    };

    await deny(scratch, 'active-selector');
    const alias = path.join(scratch, 'source-alias');
    const sourceRoot = path.join(scratch, 'source');
    fs.mkdirSync(sourceRoot);
    fs.symlinkSync(sourceRoot, alias, process.platform === 'win32' ? 'junction' : 'dir');
    await deny(alias, 'physical');
    const occupied = path.join(scratch, 'occupied');
    fs.mkdirSync(occupied);
    await deny(sourceRoot, 'outside', occupied);
    assert.deepEqual(fs.readdirSync(occupied), []);
    await deny(sourceRoot, 'outside', scratch);
    await deny(sourceRoot, 'outside', path.join(sourceRoot, `.controller-overlap-denial-${process.pid}`));
  });
});

test('controller inspection rejects a physical file and preserves nonmissing path errors', async () => {
  await fixture.withControllerFixture('file-', async (scratch) => {
    const file = path.join(scratch, 'file');
    fs.writeFileSync(file, 'not a controller directory\n');
    await assert.rejects(inspectDevelopmentController({ controllerRoot: file }), /linked directory/);
    expect(fs.readFileSync(file, 'utf8')).toBe('not a controller directory\n');
    await assert.rejects(
      inspectDevelopmentController({ controllerRoot: './relative-controller' }),
      /physical directories/,
    );
  });
});

test('controller rejects a native initialized portable bundle before construction', async () => {
  await fixture.withControllerFixture('portable-', async (scratch) => {
    const target = path.join(scratch, 'target');
    fs.mkdirSync(target);

    const initialized = await initializeProject({
      projectRoot: target,
      repository: 'controller-portable-fixture',
      projectMappings: ['agent=.'],
    });

    expect(initialized.status).toBe('initialized');
    const controllerRoot = path.join(scratch, 'controller');
    await assert.rejects(
      prepareDevelopmentController({ target, controllerRoot }),
      /restricted to the Source logical packages\/agent bundle/,
    );
    expect(fs.existsSync(controllerRoot)).toBe(false);
  });
});

test('controller CLI emits its blocked envelope before constructing a controller', async () => {
  await fixture.withControllerFixture('cli-error-', (scratch) => {
    const child = spawnSync(
      process.execPath,
      [
        '--no-env-file',
        '--no-install',
        '--config=' + path.join(fixture.packageRoot, 'bunfig.toml'),
        path.join(fixture.packageRoot, 'bin/development-controller.ts'),
        'inspect',
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 4000 },
    );

    fs.writeFileSync(path.join(scratch, 'stdout.log'), child.stdout ?? '');
    fs.writeFileSync(path.join(scratch, 'stderr.log'), child.stderr ?? '');
    expect(child.error).toBeUndefined();
    expect(child.signal).toBeNull();
    expect(child.status).toBe(1);
    expect(child.stdout).toBe('');
    expect(JSON.parse(child.stderr)).toEqual({
      status: 'blocked',
      code: 'GAP-DEVELOPMENT-CONTROLLER-001',
      message: 'Required controller option is missing.',
    });
  });
});

test('controller portable lock reader binds only declared regular Source or SDK resources', () => {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'vida-controller-lock-'));

  try {
    fs.mkdirSync(path.join(root, 'dist/portable'), { recursive: true });
    const source = path.join(root, 'bun.lock');
    const portable = path.join(root, 'dist/portable/bun.lock');
    const bytes = Buffer.from('TEST SETUP portable lock bytes');
    fs.writeFileSync(portable, bytes);
    expect(readPortableLock(root)).toEqual(bytes);
    fs.writeFileSync(source, 'TEST SETUP selected Source bytes');
    expect(readPortableLock(root)).toEqual(fs.readFileSync(source));
    fs.unlinkSync(source);
    const owner = path.join(root, 'owner');
    fs.writeFileSync(owner, bytes);
    fs.linkSync(owner, source);
    expect(() => readPortableLock(root)).toThrow('regular unlinked');
    expect(fs.readFileSync(owner)).toEqual(bytes);
    fs.unlinkSync(source);
    fs.unlinkSync(portable);
    expect(() => readPortableLock(root)).toThrow('missing its lockfile');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
