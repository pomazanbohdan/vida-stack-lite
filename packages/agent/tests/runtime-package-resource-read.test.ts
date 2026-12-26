import { expect, mock, test } from 'bun:test';
import { junitOutcome } from '../tooling/mutation-evidence.ts';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  runtimePackageAccess,
  readRuntimePackageResourceBytes as readBytes,
  readRuntimePackageResourceText as readText,
} from '../src/config/runtime-config.js';
import { safeRepositoryProviderAvailable } from '../src/config/safe-repository-access.js';
import { runBoundedSubprocess } from './helpers/bounded-subprocess.ts';
import { z } from 'zod';
import { ReaderPool, callerPreload } from './helpers/runtime-package-reader-pool.ts';

function cooperativeAccess() {
  const { readVerifiedCaptureBytes: _verified, ...reader } = runtimePackageAccess();

  return reader;
}

test('package resource bytes prefer a fresh verified observation and preserve its receiver', () => {
  const access = runtimePackageAccess();
  const calls: string[] = [];
  let image = Buffer.from('first image');

  const reader = {
    ...access,
    readVerifiedCaptureBytes(target: string, label: string, maxBytes?: number): Buffer {
      expect(this).toBe(reader);
      calls.push(`${target}:${label}:${maxBytes}`);

      return image;
    },
    readStableBytes(): Buffer | null {
      throw new Error('verified package read must not use cooperative fallback');
    },
    readBytes(): Buffer {
      throw new Error('verified package read must not use mutable fallback');
    },
  };

  expect(readBytes(reader, 'schemas/example.json', 'test schema', 4096)).toBe(image);
  image = Buffer.from('changed image');
  expect(readBytes(reader, 'schemas/example.json', 'test schema', 4096)).toBe(image);
  expect(calls).toEqual(['schemas/example.json:test schema:4096', 'schemas/example.json:test schema:4096']);
});

test('package resource bytes retain cooperative fallback only when verified reads are unavailable', () => {
  const withoutVerifiedReader = cooperativeAccess();
  const calls: string[] = [];
  const bytes = Buffer.from('cooperative image');

  const reader = {
    ...withoutVerifiedReader,
    readStableBytes(target: string, label: string): Buffer {
      expect(this).toBe(reader);
      calls.push(`stable:${target}:${label}`);

      return bytes;
    },
    readBytes(target: string, label: string): Buffer {
      calls.push(`bytes:${target}:${label}`);

      return bytes;
    },
  };

  expect(readBytes(reader, 'templates/example.yaml', 'test template')).toBe(bytes);
  expect(calls).toEqual(['stable:templates/example.yaml:test template']);
});

test('package resource reads use the existing CAS reader when verified and stable methods are unavailable', () => {
  const withoutVerifiedReader = cooperativeAccess();
  const { readStableBytes: _ignoredStableReader, ...withoutStableReader } = withoutVerifiedReader;
  const calls: string[] = [];
  const bytes = Buffer.from('CAS image');

  const reader = {
    ...withoutStableReader,
    readBytes(target: string, label: string): Buffer {
      expect(this).toBe(reader);
      calls.push(`${target}:${label}`);

      return bytes;
    },
  };

  expect(readBytes(reader, 'schemas/example.json', 'CAS schema')).toBe(bytes);
  expect(calls).toEqual(['schemas/example.json:CAS schema']);
});

test('package resource failures fail closed without retrying another reader', () => {
  const verified = mock((_target: string) => {
    throw new Error('verified resource unavailable');
  });

  const stable = mock(() => Buffer.from('fallback must not be used'));
  const plain = mock(() => Buffer.from('fallback must not be used'));

  const reader = {
    ...runtimePackageAccess(),
    readVerifiedCaptureBytes: verified,
    readStableBytes: stable,
    readBytes: plain,
  };

  expect(() => readBytes(reader, 'schemas/missing.json', 'required schema')).toThrow('verified resource unavailable');
  expect(verified).toHaveBeenCalledTimes(1);
  expect(verified).toHaveBeenCalledWith('schemas/missing.json', 'required schema', 8 * 1024 * 1024);
  expect(stable).not.toHaveBeenCalled();
  expect(plain).not.toHaveBeenCalled();
});

test('package resource bounds reject an oversized verified image', () => {
  const readVerifiedCaptureBytes = mock(() => Buffer.from('four'));
  expect(() =>
    readBytes({ ...runtimePackageAccess(), readVerifiedCaptureBytes }, 'schemas/large.json', 'bounded schema', 3),
  ).toThrow('per-file byte limit');
  expect(readVerifiedCaptureBytes).toHaveBeenCalledTimes(1);
  expect(readVerifiedCaptureBytes).toHaveBeenCalledWith('schemas/large.json', 'bounded schema', 3);
});

test('required package resources deny stable absence', () => {
  const readStableBytes = mock(() => null);
  expect(() =>
    readBytes({ ...cooperativeAccess(), readStableBytes }, 'schemas/missing.json', 'required schema'),
  ).toThrow();
  expect(readStableBytes).toHaveBeenCalledTimes(1);
  expect(readStableBytes).toHaveBeenCalledWith('schemas/missing.json', 'required schema', 8 * 1024 * 1024);
});

test('package resource reads reject a foreign access root before invoking its provider', () => {
  const access = runtimePackageAccess();
  const readVerifiedCaptureBytes = mock(() => Buffer.from('foreign bytes'));
  const reader = { ...access, repository_root: access.repository_root + '-foreign', readVerifiedCaptureBytes };
  expect(() => readBytes(reader, 'schemas/example.json', 'root binding')).toThrow();
  expect(readVerifiedCaptureBytes).not.toHaveBeenCalled();
});

test('package resource reads reject malformed targets and invalid bounds before provider calls', () => {
  const readVerifiedCaptureBytes = mock(() => Buffer.from('valid'));
  const reader = { ...runtimePackageAccess(), readVerifiedCaptureBytes };
  expect(() => readBytes(reader, '../outside.json', 'unsafe target')).toThrow();
  expect(() => readBytes(reader, 'schemas/example.json', 'invalid bound', 0)).toThrow();
  expect(readVerifiedCaptureBytes).not.toHaveBeenCalled();
});

test('package resource text uses strict UTF-8 decoding', () => {
  const access = runtimePackageAccess();

  const valid = {
    ...access,
    readVerifiedCaptureBytes: () => Buffer.from('\uFEFFУкраїна', 'utf8'),
  };

  expect(readText(valid, 'schemas/text.json', 'strict schema')).toBe('\uFEFFУкраїна');

  const reader = {
    ...access,
    readVerifiedCaptureBytes: () => Buffer.from([0xc3, 0x28]),
  };

  expect(() => readText(reader, 'schemas/invalid.json', 'strict schema')).toThrow();
});

const schema = 'schemas/agent-runtime-config.v1.schema.json';
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const sidecar = (target: string) => path.join(path.dirname(target), '.' + path.basename(target) + '.cas.lock');

function verifiedPackage() {
  const access = runtimePackageAccess();

  if (access.provider !== 'linux-proc-fd' || !access.readVerifiedCaptureBytes)
    throw new Error('Linux verified package reader is unavailable');
  const packageRoot = path.resolve(access.repository_root);

  return { access, packageRoot };
}

const exited = { closeObserved: true, exitCode: 0, signal: null };
const duration = z.object({ id: z.string(), durationNs: z.string() });

function verifyColdReport(
  stdout: Buffer,
  roots: string[],
  packageRoot: string,
  resources: readonly { path: string; bytes: number; sha256: string; textSha256: string }[],
) {
  const report = z
    .looseObject({
      protocol: z.literal('package-reader-coordinated-read/v1'),
      failure: z.never().optional(),
      durations: z.array(duration).length(2),
      observations: z.array(z.looseObject({ started: z.string(), ended: z.string() })).length(2),
    })
    .parse(JSON.parse(stdout.toString('utf8')));

  const ids = roots.map((_, index) => 'reader-' + (index + 1));
  expect(report.ready).toEqual(ids.map((id, i) => ({ kind: 'ready', id, cwd: roots[i] })));
  expect(report.boundaries).toEqual(
    ids.map((id) => ({ kind: 'read-boundary', id, path: path.join(packageRoot, schema) })),
  );
  expect(report.receipts).toEqual(ids.map((id) => ({ id, ...exited, childError: null, stderr: '' })));

  for (const [index, id] of ids.entries()) {
    const { started, ended, ...observation } = report.observations[index]!;
    const elapsed = BigInt(ended) - BigInt(started);
    expect(elapsed).toBeGreaterThan(0n);
    expect(report.durations[index]).toEqual({ id, durationNs: elapsed.toString() });
    expect(observation).toEqual({
      kind: 'done',
      id,
      cwd: roots[index],
      repositoryRoot: packageRoot,
      packageName: 'vida-agent',
      resources,
      packageWriteSyncs: 0,
      packageFsyncs: 0,
    });
  }
}

// This coordinated correctness control does not qualify real read overlap or common-resource removal.
test.skipIf(process.platform !== 'linux' || !safeRepositoryProviderAvailable)(
  'two cold package readers coordinate verified package resource correctness',
  async () => {
    const deadlineAt = performance.now() + 5_000;
    const { access, packageRoot } = verifiedPackage();

    const resources = [
      { path: 'package.json', label: 'runtime package identity' },
      { path: schema, label: 'runtime configuration schema' },
      { path: 'templates/agent-runtime.config.template.v1.yaml', label: 'runtime configuration template' },
    ];

    const expected = resources.map(({ path: target, label }) => {
      const bytes = readBytes(access, target, label, 1024 * 1024);
      const text = readText(access, target, label, 1024 * 1024);

      return {
        path: target,
        bytes: bytes.length,
        sha256: hash(bytes),
        textSha256: hash(Buffer.from(text, 'utf8')),
      };
    });

    const paths = resources.map((resource) => sidecar(path.join(packageRoot, resource.path)));
    expect(paths.map((file) => existsSync(file))).toEqual([false, false, false]);
    const roots: string[] = [];
    let cleanupAllowed = false;

    try {
      roots.push(mkdtempSync(path.join(tmpdir(), 'vida-package-reader-a-')));
      roots.push(mkdtempSync(path.join(tmpdir(), 'vida-package-reader-b-')));
      const orchestrator = path.join(import.meta.dirname, 'helpers/runtime-package-reader-pool.ts');

      const subprocessTimeoutMs = Math.min(4_000, Math.floor(deadlineAt - performance.now() - 1_000));

      if (subprocessTimeoutMs <= 0) throw new Error('Insufficient deadline remains to start package-reader children');

      const result = await runBoundedSubprocess(
        process.execPath,
        ['--no-env-file', '--no-install', orchestrator, JSON.stringify({ roots, resources })],
        { cwd: packageRoot, timeoutMs: subprocessTimeoutMs, stdoutLimitBytes: 128 * 1024, stderrLimitBytes: 32 * 1024 },
      );

      expect(
        result,
        JSON.stringify({ ...result, roots, stdout: result.stdout.toString(), stderr: result.stderr.toString() }),
      ).toMatchObject({ ...exited, timedOut: false, childError: null, stdoutTruncated: false, stderrTruncated: false });
      verifyColdReport(result.stdout, roots, packageRoot, expected);

      for (const [i, { path: target, label }] of resources.entries()) {
        const bytes = readBytes(access, target, label, 1024 * 1024);
        expect(bytes.length).toBe(expected[i]!.bytes);
        expect(hash(bytes)).toBe(expected[i]!.sha256);
      }

      expect(paths.map((file) => existsSync(file))).toEqual([false, false, false]);
      expect(performance.now()).toBeLessThan(deadlineAt);
      cleanupAllowed = true;
    } finally {
      if (cleanupAllowed && performance.now() < deadlineAt) {
        for (const root of roots) rmSync(root, { recursive: true, force: true });
        expect(roots.map((root) => existsSync(root))).toEqual(roots.map(() => false));
      } else {
        process.stderr.write(`Retained package-reader roots after incomplete custody: ${roots.join(', ')}\n`);
      }
    }
  },
  { timeout: 5_000 },
);

const callerFile = 'tests/audit-package-context.test.ts';
const callerName = 'package context works without a copied bundle and ignores a consumer package-path collision';

function verifyCaller(reader: ReaderPool['readers'][number], outputRoot: string) {
  const { stdoutPath, stderrPath } = reader.save(outputRoot);
  const junitPath = path.join(outputRoot, reader.id + '.junit.xml');
  expect(new Set([stdoutPath, stderrPath, junitPath]).size).toBe(3);
  expect(existsSync(junitPath)).toBe(true);
  const rows: string[] = [];

  const summary = junitOutcome(readFileSync(junitPath, 'utf8'), [callerFile], [], [], (row) => {
    rows.push(row.name);
    expect(row.outcome).toBe(row.name === callerName ? 'passed' : 'skipped');
  });

  expect(rows).toHaveLength(summary.tests);
  expect(rows.filter((name) => name === callerName)).toHaveLength(1);
  expect(summary.tests - summary.skipped).toBe(1);
  expect(summary.failures).toBe(0);
  expect(summary.errors).toBe(0);
  expect(reader.evidence()).toMatchObject({ terminal: exited, childError: null, outputOverflow: false });
}
// Runs two copies of one configured-context caller contour against the same
// executing package. The package instruction read is parked at its verified descriptor boundary.

test.skipIf(process.platform !== 'linux' || !safeRepositoryProviderAvailable)(
  'two configured-context callers overlap one verified package instruction read',
  async () => {
    const deadlineAt = performance.now() + 9_500;
    const { packageRoot } = verifiedPackage();
    const sourceRoot = path.resolve(packageRoot, '../..');
    const sharedResource = path.join(packageRoot, 'instructions/development-lifecycle.md');
    const configSchema = path.join(packageRoot, 'schemas/agent-runtime-config.v1.schema.json');
    const resources = [sharedResource, configSchema];
    const paths = resources.map(sidecar);
    expect(paths.map((file) => existsSync(file))).toEqual([false, false]);

    const [instruction, configuration] = resources.map((target) => {
      const bytes = readFileSync(target);

      return { path: target, bytes: bytes.length, sha256: hash(bytes) };
    });

    const pilotParent = path.join(sourceRoot, '.tmp', 'p0p1-resume-f553252');
    mkdirSync(pilotParent, { recursive: true });
    const outputRoot = mkdtempSync(path.join(pilotParent, 'caller-resource-pilot-v15-'));
    const preloadPath = path.join(outputRoot, 'reader-preload.ts');
    const pool = new ReaderPool(deadlineAt - 700);
    let completed = false;
    let failure: unknown;

    try {
      writeFileSync(preloadPath, callerPreload(packageRoot, sharedResource, configSchema, paths[0]!));
      expect(performance.now()).toBeLessThan(deadlineAt);
      pool.launchCallers(packageRoot, outputRoot, callerFile, callerName);

      const actors = pool.readers.map(({ id, child }) => {
        if (child.pid === undefined) throw new Error('Missing child pid for ' + id);

        return { id, pid: child.pid };
      });

      expect(new Set(actors.map((actor) => actor.pid)).size).toBe(2);
      expect(await pool.wait('ready')).toEqual(actors.map((actor) => ({ ...actor, kind: 'ready', packageRoot })));
      pool.send('R');
      const boundaries = await pool.wait('read-boundary');
      const schemas = await pool.wait('schema-read');

      for (const [i, actor] of actors.entries()) {
        expect(boundaries[i]).toMatchObject({
          ...actor,
          path: sharedResource,
          packageRoot,
          sidecarBefore: false,
          phase: 'operation',
        });
        expect(schemas[i]).toMatchObject({ ...actor, ...configuration, phase: 'setup' });
      }

      pool.send('R');
      const reads = await pool.wait('read-complete');
      await pool.close();

      for (const [i, reader] of pool.readers.entries()) {
        expect(reads[i]).toMatchObject({
          ...actors[i],
          ...instruction,
          sidecarBefore: false,
          sidecarAfter: false,
          phase: 'operation',
        });
        verifyCaller(reader, outputRoot);
      }

      expect(paths.map((file) => existsSync(file))).toEqual([false, false]);
      expect(performance.now()).toBeLessThan(deadlineAt);
      completed = true;
    } catch (error) {
      failure = error;
      await pool.stop(Math.min(deadlineAt, performance.now() + 600));

      for (const reader of pool.readers) reader.save(outputRoot);
      throw error;
    } finally {
      if (completed && performance.now() < deadlineAt) {
        rmSync(outputRoot, { recursive: true, force: true });
        expect(existsSync(outputRoot)).toBe(false);
      } else {
        const receipt = pool.readers.map((reader) => reader.evidence());
        process.stderr.write(
          `Retained caller resource pilot root ${outputRoot}; failure=${String(failure)}; custody=${JSON.stringify(receipt)}\n`,
        );
      }
    }
  },
  { timeout: 10_000 },
);
