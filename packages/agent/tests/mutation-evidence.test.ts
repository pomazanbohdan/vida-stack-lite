import { assertionBody } from './helpers/mutation-map-fixture.ts';
import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import strykerConfig from '../stryker.config.ts';
import { writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { attribution, imports } from './helpers/mutation-evidence-junit.ts';
import { receipts } from './helpers/mutation-evidence-receipts.ts';
import {
  observeTimers,
  child,
  failOutput,
  holdSync,
  inFixture,
  ownedGroup,
} from './helpers/mutation-evidence-child.ts';
import {
  buildMutationTestCommand,
  confirmedRunnerOutcome,
  executionIdentityDigest,
  collectExecutionIdentity,
  executionIdentityForInvocation,
  executeMutationCommand,
  junitOutcome,
  mutationReceiptMatches,
  nativeMutationActivationHitCount,
  observeCompletedOwnedGroup,
  parseMutationBodyEvents,
  settleTimedOutChild,
  testFilesWithLifecycleHooks,
  type MutationBodyEvent,
} from '../tooling/mutation-evidence.ts';

for (const [name, outcome] of [
  ['passively observes owned group closure before signaling', 'closed'],
  ...['unresolved', 'rejected'].map(
    (value) =>
      ['retains unobserved error after ' + value + ' observation and shares the grace deadline', value] as const,
  ),
] as const)
  test(name, async () => {
    const closed = outcome === 'closed';
    let now = 100;
    const waits: number[] = [];
    let cleanupGrace = -1;

    const cleanupResult = {
      exitCode: 0,
      signal: null,
      spawnError: null,
      timedOut: true,
      processCustody: {
        pid: 1,
        scope: 'owned-process-group' as const,
        terminationObserved: true,
        processGroupTerminationObserved: true,
        unrefCalled: false,
        attempts: [],
      },
    };

    const result = await observeCompletedOwnedGroup({
      graceMs: 1000,
      now: () => now,
      waitForGroup: async (ms) => {
        waits.push(ms);

        if (waits.length === 1) return false;

        if (closed) return true;
        now += 300;

        if (outcome === 'rejected') throw new Error('observation failed');

        return false;
      },
      waitForOutput: async (ms) => {
        if (closed) return;
        expect(ms).toBe(500);
        now += 400;
      },
      cleanup: async (ms) => {
        cleanupGrace = ms;

        if (closed) throw new Error('unexpected cleanup');

        return cleanupResult;
      },
    });

    if (closed) {
      expect(waits).toEqual([0, 1000]);
      expect(cleanupGrace).toBe(-1);
      expect(result).toEqual({ closedBeforeSignal: true, spawnError: null });

      return;
    }

    expect(waits).toEqual([0, 600]);
    expect(cleanupGrace).toBe(300);
    expect(result).toEqual({
      closedBeforeSignal: false,
      spawnError: 'process-group-termination-unobserved',
      cleanup: cleanupResult,
    });
  });

function executableIdentity(root: string, executable: string) {
  return {
    executable,
    cwd: root,
    packageRoot: root,
    sandboxRoot: root,
    command: [],
    tests: [],
    sourceFingerprint: 'a'.repeat(64),
    testFingerprint: 'b'.repeat(64),
    toolFingerprint: 'c'.repeat(64),
    bunVersion: process.versions.bun!,
    platform: process.platform,
    arch: process.arch,
  };
}

for (const [name, prefix] of [
  [
    'parent invocation projection matches a fresh identity and isolates command/test/file metadata aliases',
    'parent-identity',
  ],
  ['fresh validation boundary detects both byte drift and same-byte inode replacement', 'parent-identity-drift'],
] as const)
  test(name, () =>
    inFixture(prefix, async (root) => {
      const executable = path.join(root, 'fixture-executable');
      const input = executableIdentity(root, executable);

      if (prefix === 'parent-identity-drift') {
        await writeFile(executable, 'original controlled image');

        const original = await collectExecutionIdentity(input);
        await writeFile(executable, 'modified controlled image');
        const modified = await collectExecutionIdentity(input);
        expect(modified.bun_executable_sha256).not.toBe(original.bun_executable_sha256);
        expect(executionIdentityDigest(modified)).not.toBe(executionIdentityDigest(original));
        const replacement = path.join(root, 'replacement');
        await writeFile(replacement, 'modified controlled image');
        await rename(replacement, executable);
        const replaced = await collectExecutionIdentity(input);
        expect(replaced.bun_executable_sha256).toBe(modified.bun_executable_sha256);
        expect(executionIdentityDigest(replaced)).not.toBe(executionIdentityDigest(modified));

        return;
      }

      const bytes = Buffer.alloc(4 * 1024 * 1024 + 97, 0x61);
      bytes.fill(0x62, 4 * 1024 * 1024);
      await writeFile(executable, bytes);

      const observation = await collectExecutionIdentity(input);
      expect(observation.bun_executable_sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
      expect(observation.bun_executable_file.size).toBe(String(bytes.byteLength));
      const command = ['bun', 'test', './tests/one.test.ts'];
      const tests = ['tests/one.test.ts'];
      const projected = executionIdentityForInvocation(observation, command, tests);
      const fresh = await collectExecutionIdentity({ ...input, command, tests });
      expect(projected).toEqual(fresh);
      expect(executionIdentityDigest(projected)).toBe(executionIdentityDigest(fresh));
      command.push('changed');
      tests.push('tests/foreign.test.ts');
      expect(projected.command).toEqual(['bun', 'test', './tests/one.test.ts']);
      expect(projected.test_files).toEqual(['tests/one.test.ts']);
      projected.bun_executable_file.inode = 'changed';
      expect(observation.bun_executable_file.inode).not.toBe('changed');
      expect(observation.test_files).toEqual([]);
    }),
  );

describe('mutation JUnit attribution', () => {
  for (const [name, command, expected] of [
    [
      'routes each Stryker baseline and mutant command through the receipt writer',
      () => strykerConfig.commandRunner.command,
      'bun tooling/mutation-command-runner.ts',
    ],
    [
      'binds serial fail-fast flags into the exact baseline and mutant command',
      () => buildMutationTestCommand('/pinned/bun', ['tests/a.test.ts', 'tests/b.test.ts'], '/reports/run.xml'),
      [
        '/pinned/bun',
        'test',
        'tests/a.test.ts',
        'tests/b.test.ts',
        '--max-concurrency=1',
        '--bail=1',
        '--timeout',
        '5000',
        '--preload=./tooling/mutation-test-preload.ts',
        '--reporter=junit',
        '--reporter-outfile=/reports/run.xml',
      ],
    ],
  ] satisfies [string, () => string | string[], string | string[]][])
    test(name, () => {
      expect(command()).toEqual(expected);
    });

  for (const [name, rows] of attribution)
    test(name, () => {
      for (const [args, expected, ...exits] of rows) {
        if (expected instanceof RegExp) {
          expect(() => junitOutcome(...args)).toThrow(expected);
          continue;
        }

        const { outcome } = junitOutcome(...args);
        expect(outcome).toBe(expected);

        for (const [code, confirmed] of exits) expect(confirmedRunnerOutcome(code, outcome)).toBe(confirmed);
      }
    });

  for (const [name, rows] of Object.entries(imports))
    test(name, () => {
      for (const [entry, sources, blocked] of rows) {
        const inputs = Object.fromEntries(Object.entries(sources).map(([file, source]) => [file, Buffer.from(source)]));
        expect(testFilesWithLifecycleHooks([entry], inputs)).toEqual(blocked ? [entry] : []);
      }
    });
  test('admits only exact bounded body and hook events', () => {
    const bytes = Buffer.from(
      '{"schema":"MutationBodyEvent/v1","test_file":"tests/one.test.mjs","kind":"body","body_id":1,"assertion_cause":true,"assertion_source":"bun-expect"}\n',
    );

    expect(parseMutationBodyEvents(bytes, ['tests/one.test.mjs'])).toHaveLength(1);
    expect(() => parseMutationBodyEvents(Buffer.from('{"kind":"body"}\n'), ['tests/one.test.mjs'])).toThrow(/invalid/u);
    expect(() => parseMutationBodyEvents(bytes, ['tests/other.test.mjs'])).toThrow(/binding/u);
  });

  test('parses strict activation observations and binds native activation to the selected ID', () => {
    const event = {
      ...assertionBody(),
      activation: { mutant_id: 'mutant-7', hit_count: 2 },
    } satisfies MutationBodyEvent;

    const parse = (json: string) => parseMutationBodyEvents(Buffer.from(json + '\n'), ['tests/one.test.mjs']);

    const parsed = parse(JSON.stringify(event));
    expect(parsed).toEqual([event]);
    expect(nativeMutationActivationHitCount(parsed, 'mutant-7')).toBe(2);
    expect(nativeMutationActivationHitCount([], 'mutant-7')).toBeUndefined();
    expect(nativeMutationActivationHitCount([], null)).toBeUndefined();

    const inactive = parse(JSON.stringify({ ...event, activation: { mutant_id: 'mutant-7', hit_count: 0 } }));

    expect(nativeMutationActivationHitCount(inactive, 'mutant-7')).toBe(0);

    const foreign = parse(JSON.stringify({ ...event, activation: { mutant_id: 'mutant-8', hit_count: 2 } }));

    expect(nativeMutationActivationHitCount(foreign, 'mutant-7', false)).toBeUndefined();
    expect(() => nativeMutationActivationHitCount(foreign, 'mutant-7')).toThrow(/foreign mutant activation/u);
    expect(() => nativeMutationActivationHitCount(foreign, null)).toThrow(/Baseline receipt/u);
    expect(() => nativeMutationActivationHitCount([...parsed, ...foreign], 'mutant-7')).toThrow(
      /foreign mutant activation/u,
    );

    for (const invalid of [
      { ...event, activation: { mutant_id: 'mutant-7', hit_count: -1 } },
      { ...event, activation: { mutant_id: 'mutant-7', hit_count: 1.5 } },
      { ...event, activation: { mutant_id: '', hit_count: 1 } },
      { ...event, activation: { mutant_id: 'mutant-7' } },
      { ...event, activation: { mutant_id: 'mutant-7', hit_count: 1, extra: true } },
      { ...event, extra: true },
    ])
      expect(() => parse(JSON.stringify(invalid))).toThrow(/invalid body event/u);
  });
});

describe('mutation execution receipts', () => {
  for (const [name, rows] of Object.entries(receipts))
    test(name, () => {
      for (const [receipt, binding, matches] of rows) expect(mutationReceiptMatches(receipt, binding)).toBe(matches);
    });
  test('requires a passing baseline and pinned Bun assertion exit result', () => {
    expect(confirmedRunnerOutcome(0, 'passed')).toBe('passed');
    expect(confirmedRunnerOutcome(1, 'killed')).toBe('killed');

    for (const [code, outcome] of [
      [2, 'killed'],
      [1, 'assertion-failure'],
      [2, 'assertion-failure'],
      [137, 'assertion-failure'],
      [1, 'passed'],
      [0, 'assertion-failure'],
      [null, 'assertion-failure'],
      [1, 'unproven'],
    ] as const)
      expect(confirmedRunnerOutcome(code, outcome)).toBe('unknown');
  });

  test('records inert child success, nonzero exit, spawn error, and timeout separately', async () => {
    const passed = await child();
    const failed = await child('process.exit(7)');
    const missing = await executeMutationCommand(['/missing-mutation-child'], process.cwd(), 1000);
    const timeout = await child('setTimeout(() => {}, 5000)', undefined, 30);
    expect(passed).toMatchObject({ exitCode: 0, signal: null, spawnError: null, timedOut: false });
    expect(failed).toMatchObject({ exitCode: 7, signal: null, spawnError: null, timedOut: false });
    expect(missing).toMatchObject({ exitCode: null, spawnError: 'ENOENT', timedOut: false });
    expect(timeout).toMatchObject({ spawnError: null, timedOut: true });
  });

  test('cancels a failed log stream before a writing child blocks on its unread pipe', () =>
    inFixture('output-open-failure', async (root) => {
      const result = await child(
        `process.stdout.on('error', () => process.exit(23));
const bytes = Buffer.alloc(65536);
function pump() {
  process.stdout.write(bytes, error => { if (error) process.exit(23); else pump(); });
}
pump();`,
        { stdoutFile: path.join(root, 'missing-parent', 'stdout.log'), stderrFile: path.join(root, 'stderr.log') },
      );

      expect(result).toMatchObject({
        exitCode: 23,
        signal: null,
        timedOut: false,
        spawnError: 'output-capture-failed',
        processCustody: { terminationObserved: true },
        output_capture: { complete: false, errors: [{ stream: 'stdout', codes: ['ENOENT'] }] },
      });
    }));
  test.skipIf(process.platform !== 'linux')(
    'returns incomplete capture with ordered write, sync and close failures while closing the real log handle',
    () =>
      inFixture('output-failure', async (root) => {
        const { result, attempts } = await failOutput(root);
        const codes = ['EWRITE', 'ESYNC', 'ECLOSE'];
        expect(attempts).toEqual(codes);
        expect(result).toMatchObject({
          exitCode: 7,
          signal: null,
          spawnError: 'output-capture-failed',
          timedOut: false,
          processCustody: { terminationObserved: true },
          output_capture: { complete: false, errors: [{ stream: 'stdout', codes }] },
        });
      }),
  );
  test.skipIf(process.platform !== 'linux')(
    'keeps capture incomplete when EOF completes but durable sync is held',
    () =>
      inFixture('output-sync-gate', async (root) => {
        const { result, held, closes } = await holdSync(root);
        expect(result).toMatchObject({
          exitCode: 0,
          signal: null,
          timedOut: false,
          output_capture: { complete: false },
        });
        expect(held).toEqual({ syncs: 2, closes: 0 });
        expect(closes).toBe(2);
      }),
  );
  test('uses an explicit child environment without restoring omitted parent variables', async () => {
    const name = 'VIDA_MUTATION_ENV_BOUNDARY_TEST';
    const prior = process.env[name];
    process.env[name] = 'parent-only';
    const command = [process.execPath, '--no-env-file', '-e', `process.exit(process.env.${name} ? 12 : 0)`];

    try {
      expect((await executeMutationCommand(command, process.cwd(), 1000, { env: {} })).exitCode).toBe(0);
      expect((await executeMutationCommand(command, process.cwd(), 1000)).exitCode).toBe(12);
    } finally {
      if (prior === undefined) delete process.env[name];
      else process.env[name] = prior;
    }
  });

  test('releases observation timers when child output completes before its deadline', async () => {
    const { result, pending } = await observeTimers();
    expect(result).toMatchObject({ exitCode: 0, output_capture: { complete: true } });
    expect(pending).toBe(0);
  });

  function groupExit(processGroupTerminationObserved: boolean, spawnError: string | null) {
    return {
      exitCode: 0,
      signal: null,
      timedOut: false,
      spawnError,
      processCustody: { scope: 'owned-process-group', terminationObserved: true, processGroupTerminationObserved },
    };
  }

  test.skipIf(process.platform === 'win32')(
    'keeps normal direct exit UNKNOWN when its owned process-group probe fails',
    async () => {
      const { result, probed } = await ownedGroup('denied');
      expect(probed).toBe(true);
      expect(result).toMatchObject(groupExit(false, 'process-group-termination-unobserved'));
    },
  );

  test.skipIf(process.platform === 'win32')(
    'attempts bounded cleanup for a surviving owned group but keeps normal leader exit non-successful',
    async () => {
      const { result, attempts, surviving } = await ownedGroup('survivor');
      expect(attempts).toContain('SIGTERM');
      expect(surviving).toBe(false);
      expect(result).toMatchObject(groupExit(true, 'process-group-termination-unobserved'));
    },
  );

  test.skipIf(process.platform === 'win32')('observes an empty owned process group after normal exit', async () => {
    const { result } = await ownedGroup('empty');
    expect(result).toMatchObject(groupExit(true, null));
  });

  test('escalates a timed-out inert child and records observed termination', async () => {
    const command = [process.execPath, '-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)'];

    const result = await executeMutationCommand(command, process.cwd(), 20, {
      terminationGraceMs: 20,
      forceWaitMs: 500,
    });

    expect(result.timedOut).toBe(true);
    expect(result.processCustody).toMatchObject({
      terminationObserved: true,
      attempts: process.platform === 'win32' ? [{ signal: 'SIGTERM' }] : [{ signal: 'SIGTERM' }, { signal: 'SIGKILL' }],
    });
    expect(result.processCustody?.pid).toBeTypeOf('number');
    expect(result.exitCode).not.toBeNull();
    expect(result.spawnError).toBeNull();
  });

  for (const [name, observed] of [
    ['retains an observed numeric Bun signal without claiming a clean completion', true],
    ['returns bounded unknown custody and unreferences an unobserved child', false],
  ] as const)
    test(name, async () => {
      const attempts: (NodeJS.Signals | 'unref' | 'kill')[] = [];

      const controlled = {
        pid: 32123,
        exited: observed ? Promise.resolve(137) : new Promise<number>(() => {}),
        signalCode: observed ? 9 : null,
        exitCode: null,
        kill(signal: NodeJS.Signals) {
          attempts.push(observed ? 'kill' : signal);

          return observed ? true : undefined;
        },
        unref() {
          attempts.push('unref');
        },
      };

      const result = await settleTimedOutChild(controlled, 5, 5);

      if (observed) {
        expect(result).toMatchObject({ exitCode: 137, signal: 9, timedOut: true, spawnError: null });
        expect(result.processCustody?.terminationObserved).toBe(true);
        expect(attempts).toEqual([]);

        return;
      }

      expect(attempts).toEqual(['SIGTERM', 'SIGKILL', 'unref']);
      expect(result).toMatchObject({
        exitCode: null,
        signal: null,
        spawnError: 'termination-unobserved',
        timedOut: true,
        processCustody: {
          pid: 32123,
          terminationObserved: false,
          unrefCalled: true,
          attempts: [{ signal: 'SIGTERM' }, { signal: 'SIGKILL' }],
        },
      });
    });
});
