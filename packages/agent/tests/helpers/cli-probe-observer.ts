import { expect } from 'bun:test';
import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sha256 } from '../../tooling/bun-coverage-evidence.ts';
import {
  cliCoverageEnvironmentSha256,
  createCliCoverageObserver,
  type CliCoverageContext,
} from '../../tooling/coverage-cli-child.ts';
import { createFixtureChildObserver } from '../../tooling/fixture-child-observation.ts';
import {
  parseJsonObject,
  type ObserverSpawn,
  packageRoot,
  sourceFile,
  testFile,
  executableHash,
  record,
} from './cli-probe-inputs.ts';
import {
  preparedObserverContext,
  preparedCliArguments,
  preparedCliOptions,
  seedPreparedFixture,
} from './cli-probe-collector.ts';

function readObserverTerminal(evidence: string) {
  const cli = path.join(evidence, 'cli');
  const ids = readdirSync(cli);
  expect(ids).toHaveLength(1);
  const proofDirectory = path.join(cli, ids[0]!);
  const terminal = parseJsonObject(readFileSync(path.join(proofDirectory, 'terminal.json'), 'utf8'));

  return { proofDirectory, terminal };
}

const environment = () => {
  const empty = cliCoverageEnvironmentSha256({});
  expect(empty).not.toBe(cliCoverageEnvironmentSha256({ NODE_ENV: 'test' }));
  expect(empty).not.toBe(cliCoverageEnvironmentSha256({ TZ: 'Etc/UTC' }));
  expect(cliCoverageEnvironmentSha256({ A: '1', B: '2' })).toBe(cliCoverageEnvironmentSha256({ B: '2', A: '1' }));
  expect(cliCoverageEnvironmentSha256({ A: undefined })).toBe(empty);
};

const preparedRun = async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'coverage-cli-prepared-arm-'));
  let passed = false;

  try {
    const context = preparedObserverContext(directory);

    const fixtureObserver = createFixtureChildObserver(await import('node:child_process'), {
      runId: context.manifest.run_id,
      parentPid: process.pid,
      fixtureFingerprint: 'a'.repeat(64),
      maxOutputBytes: 1024,
    });

    const composed = createCliCoverageObserver(context, { spawnSync }, fixtureObserver);

    const unrelated = composed.spawnSync(process.execPath, ['-e', 'process.exitCode=0'], {
      encoding: 'utf8',
    });

    expect({ status: unrelated.status, stderr: unrelated.stderr, error: unrelated.error?.message }).toEqual({
      status: 0,
      stderr: '',
      error: undefined,
    });
    expect(unrelated.stdout).toBe('');
    expect(fixtureObserver.finish().launch_count).toBe(1);
    expect(fixtureObserver.finish().complete).toBe(true);
    expect(() => composed.finish()).toThrow('not all observed');
    let selectedLaunches = 0;

    const selectedObserver = createCliCoverageObserver(
      context,
      {
        spawnSync: ((): SpawnSyncReturns<string | Buffer> => {
          selectedLaunches++;

          return { pid: 123, status: 0, signal: null, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), output: [] };
        }) satisfies ObserverSpawn,
      },
      fixtureObserver,
    );

    expect(() =>
      selectedObserver.spawnSync(
        process.execPath,
        [
          '--no-env-file',
          '--no-install',
          '--config=' + path.join(packageRoot, 'bunfig.toml'),
          path.join(packageRoot, 'bin/run.ts'),
          '--help',
        ],
        { encoding: 'utf8', windowsHide: true, timeout: 4000 },
      ),
    ).toThrow();
    expect(selectedLaunches).toBe(1);
    expect(fixtureObserver.finish().launch_count).toBe(1);
    let forwarded = 0;

    const observer = createCliCoverageObserver(context, {
      spawnSync: ((): SpawnSyncReturns<string | Buffer> => {
        forwarded++;

        return {
          pid: 123,
          status: 0,
          signal: null,
          stdout: Buffer.alloc(0),
          stderr: Buffer.alloc(0),
          output: [null, Buffer.alloc(0), Buffer.alloc(0)],
        };
      }) satisfies ObserverSpawn,
    });

    const workId = 'mutation-run-' + randomUUID();
    const preparedArgs = preparedCliArguments(path.join(directory, 'fixture'), workId);

    expect(
      observer.spawnSync(process.execPath, preparedArgs, { encoding: 'utf8', windowsHide: true, timeout: 4000 }).status,
    ).toBe(0);
    expect(forwarded).toBe(1);
    observer.armPrepared();
    expect(() => observer.armPrepared()).toThrow('already armed or active');
    expect(() =>
      observer.spawnSync(process.execPath, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 4000 }),
    ).toThrow('foreign command or argv');
    expect(() => observer.finish()).toThrow('not all observed');
    const missing = createCliCoverageObserver(context, { spawnSync });
    expect(() => missing.finish()).toThrow('not all observed');
    passed = true;
  } finally {
    if (passed) rmSync(directory, { recursive: true, force: true });
    else console.error('Preserved failed prepared CLI arming controls at ' + directory);
  }
};

const failures = () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'coverage-cli-failures-'));
  let passed = false;

  try {
    const sourceDigest = { path: sourceFile, sha256: '0'.repeat(64) };

    const manifest = {
      schema: 'VidaBunCoverageRun/v2',
      run_id: randomUUID(),
      sources: [sourceDigest],
      tests: [testFile],
      test_selection: {
        mode: 'focused-diagnostic',
        contour: 'bun-development-controller',
        sources: [sourceFile],
        tests: [testFile],
      },
      source_fingerprint: '1'.repeat(64),
      test_fingerprint: '2'.repeat(64),
      tool_fingerprint: '3'.repeat(64),
      runtime_executable_sha256: executableHash,
      module_inputs: [sourceDigest],
      tool_inputs: [{ path: 'tooling/bun-coverage-preload.ts', sha256: '4'.repeat(64) }],
    };

    const context: CliCoverageContext = {
      root: path.resolve(packageRoot),
      snapshot: path.join(directory, 'snapshot'),
      directory,
      manifest,
      manifest_sha256: sha256(JSON.stringify(manifest)),
    };

    const args = [
      '--no-env-file',
      '--no-install',
      '--config=' + path.join(packageRoot, 'bunfig.toml'),
      path.join(packageRoot, sourceFile),
      'inspect',
    ];

    const options = { encoding: 'utf8', windowsHide: true, timeout: 4000 };

    for (const mode of ['timeout', 'signal', 'null-capture', 'throw', 'missing-receipt', 'native-invalid-utf8']) {
      const evidence = path.join(directory, mode);
      mkdirSync(evidence);

      const child: SpawnSyncReturns<Buffer> = {
        pid: 123,
        status: mode === 'timeout' || mode === 'signal' ? null : 1,
        signal: mode === 'signal' ? 'SIGTERM' : null,
        output: [null, Buffer.alloc(0), Buffer.alloc(0)],
        stdout: Buffer.alloc(0),
        stderr: Buffer.alloc(0),
      };

      if (mode === 'timeout') Object.assign(child, { error: new Error('synthetic timeout') });

      if (mode === 'null-capture') Reflect.set(child, 'stdout', null);

      const actual = {
        spawnSync: ((...call: unknown[]) => {
          expect(call[1]).toEqual([
            '--preload',
            path.join(context.snapshot, 'tooling/bun-coverage-preload.ts'),
            ...args,
          ]);
          const launchOptions = record(call[2]);
          expect(launchOptions.timeout).toBe(options.timeout);
          expect(launchOptions.encoding).toBe('buffer');
          expect(launchOptions).not.toHaveProperty('shell');

          if (mode === 'throw') throw new Error('synthetic launch failure');

          if (mode === 'native-invalid-utf8')
            return spawnSync(
              process.execPath,
              [
                '--no-env-file',
                '--no-install',
                '-e',
                'process.stdout.write(Buffer.from([255])); process.exitCode = 1;',
              ],
              { encoding: 'buffer', timeout: 1000, maxBuffer: 1024 * 1024 },
            );

          return child;
        }) satisfies ObserverSpawn,
      };

      const observer = createCliCoverageObserver({ ...context, directory: evidence }, actual);
      expect(() => observer.spawnSync(process.execPath, args, options)).toThrow();
      expect(() => observer.finish()).toThrow();
      const { proofDirectory, terminal } = readObserverTerminal(evidence);
      expect(terminal).toMatchObject({
        schema: 'VidaBunCoverageCliTerminal/v1',
        parent_pid: process.pid,
        complete: mode === 'missing-receipt' || mode === 'native-invalid-utf8',
        capture_available: mode !== 'throw' && mode !== 'null-capture',
      });

      if (mode !== 'throw') {
        expect(readFileSync(path.join(proofDirectory, 'stdout.log'))).toEqual(
          mode === 'native-invalid-utf8' ? Buffer.from([255]) : Buffer.alloc(0),
        );
        expect(readFileSync(path.join(proofDirectory, 'stderr.log'), 'utf8')).toBe('');
        expect(terminal.exit_code).toBe(mode === 'native-invalid-utf8' ? 1 : child.status);
        expect(terminal.signal).toBe(child.signal);
        expect(terminal.error_observed).toBe(mode === 'timeout');
      }
    }

    let delegated = 0;

    const unchanged: SpawnSyncReturns<string> = {
      pid: 123,
      status: 0,
      signal: null,
      output: [null, 'unchanged', ''],
      stdout: 'unchanged',
      stderr: '',
    };

    const observer = createCliCoverageObserver(context, {
      spawnSync: ((...call: unknown[]) => {
        expect(call).toEqual([process.execPath, ['--version'], options]);
        delegated++;

        return unchanged;
      }) satisfies ObserverSpawn,
    });

    expect(observer.spawnSync(process.execPath, ['--version'], options)).toBe(unchanged);
    expect(delegated).toBe(1);

    for (const extra of [{ env: {} }, { cwd: '/' }, { timeout: 5000 }, { shell: true }, { stdio: 'inherit' }])
      expect(() =>
        createCliCoverageObserver(context, { spawnSync }).spawnSync(process.execPath, args, { ...options, ...extra }),
      ).toThrow();
    passed = true;
  } finally {
    if (passed) rmSync(directory, { recursive: true, force: true });
    else console.error('Preserved failed CLI observer controls at ' + directory);
  }
};

const failedSnapshot = () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'coverage-cli-prepared-snapshot-'));
  let passed = false;
  const nativeKill = Object.getOwnPropertyDescriptor(process, 'kill');
  assert.ok(nativeKill);

  try {
    const beforeDirectory = path.join(directory, 'before');
    mkdirSync(beforeDirectory);
    const beforeContext = preparedObserverContext(beforeDirectory);
    const missingRoot = path.join(directory, 'missing-root');
    const missingArgs = preparedCliArguments(missingRoot, 'mutation-run-' + randomUUID());
    let beforeDelegated = 0;

    const beforeObserver = createCliCoverageObserver(beforeContext, {
      spawnSync: (() => {
        beforeDelegated++;

        return assert.fail('Missing prepared inputs must fail before native dispatch.');
      }) satisfies ObserverSpawn,
    });

    beforeObserver.armPrepared();
    expect(() => beforeObserver.spawnSync(process.execPath, missingArgs, preparedCliOptions(4000))).toThrow(
      'Prepared CLI input snapshot failed before dispatch.',
    );
    expect(beforeDelegated).toBe(0);
    expect(beforeObserver.preparedNativeResult()).toBeUndefined();
    expect(readdirSync(beforeDirectory)).toEqual([]);

    const afterDirectory = path.join(directory, 'after');
    mkdirSync(afterDirectory);
    const afterContext = preparedObserverContext(afterDirectory);
    const fixtureRoot = path.join(directory, 'fixture');
    const workId = 'mutation-run-' + randomUUID();
    seedPreparedFixture(fixtureRoot, workId);

    const nativeResult: SpawnSyncReturns<Buffer<ArrayBuffer>> = {
      pid: 123,
      status: 0,
      signal: null,
      output: [null, Buffer.from('prepared stdout'), Buffer.from('prepared stderr')],
      stdout: Buffer.from('prepared stdout'),
      stderr: Buffer.from('prepared stderr'),
    };

    const afterObserver = createCliCoverageObserver(afterContext, {
      spawnSync: ((): SpawnSyncReturns<string | Buffer> => {
        rmSync(path.join(fixtureRoot, 'selected.txt'));

        return nativeResult;
      }) satisfies ObserverSpawn,
    });

    afterObserver.armPrepared();
    Reflect.set(process, 'kill', (pid: number, signal?: number | NodeJS.Signals) => {
      expect(pid).toBe(-nativeResult.pid);
      expect(signal).toBe(0);
      const error = new Error('Synthetic process group is gone.');
      Reflect.set(error, 'code', 'ESRCH');
      throw error;
    });
    expect(() =>
      afterObserver.spawnSync(process.execPath, preparedCliArguments(fixtureRoot, workId), preparedCliOptions(4000)),
    ).toThrow('Prepared CLI input snapshot failed after native call.');
    expect(afterObserver.preparedNativeResult()).toBe(nativeResult);
    expect(afterObserver.preparedProcessGroupState()).toBe('gone');
    const { proofDirectory, terminal } = readObserverTerminal(afterDirectory);
    expect(terminal.prepared_input_error).toBe('Prepared CLI input snapshot failed after native call.');
    expect(terminal.capture_available).toBe(true);
    expect(readFileSync(path.join(proofDirectory, 'stdout.log'))).toEqual(nativeResult.stdout);
    expect(readFileSync(path.join(proofDirectory, 'stderr.log'))).toEqual(nativeResult.stderr);
    passed = true;
  } finally {
    Object.defineProperty(process, 'kill', nativeKill);

    if (passed) rmSync(directory, { recursive: true, force: true });
    else console.error('Preserved failed prepared CLI snapshot controls at ' + directory);
  }
};

export { environment, preparedRun, failures, failedSnapshot };
