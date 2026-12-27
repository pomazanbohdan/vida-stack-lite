import { expect, spyOn } from 'bun:test';
import { boundedSpawnSync } from '../../bin/bun.ts';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Console } from 'node:console';
import { Writable } from 'node:stream';
import { requireRecord } from './run-entrypoint-test-support.ts';
import { invoke, isUnknownCallable } from './run-entrypoint-shared.ts';
import { isPlainRecord } from '../../src/contracts/public-ingress.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { isBoundedSpawnResult } from './run-entrypoint-inspection.ts';

const checkLeaseRecovery = async () => {
  const { main } = await import('../../bin/run.ts');

  const diagnose = async (message: string): Promise<{ readonly message: string }> => {
    let output = '';

    const sink = new Writable({
      write(chunk: Buffer | string, _encoding, callback) {
        output += chunk.toString();
        callback();
      },
    });

    const io = new Console({ stdout: sink, stderr: sink });
    const exit: Partial<Pick<NodeJS.Process, 'exitCode'>> = {};
    await main({
      isMain: true,
      args: [],
      execute: async () => {
        throw Error(message);
      },
      io,
      exit,
    });
    expect(exit.exitCode).toBe(1);
    const lines = output.trimEnd().split('\n');
    expect(lines).toHaveLength(1);
    const parsed: unknown = JSON.parse(lines[0]!);

    if (!isPlainRecord(parsed) || !isStringValue(parsed.message)) throw Error('run error result is invalid');

    return { message: parsed.message };
  };

  for (const message of [
    'issued writer outcome must settle before expired lease recovery',
    'issued writer-bound wave must advance before expired lease recovery',
    'expired recovery requires an entirely unissued current wave',
    'failed prewriter recovery: execution-only ticket or claim differs',
    'failed prewriter owner recovery: retained human Source authority differs from the protected intake',
  ]) {
    const result = await diagnose(message);
    expect(result.message).toContain('Phase: recovery eligibility.');
    expect(result.message).toContain('do not repeat lease recovery');
    expect(result.message).not.toContain('ownership lease expired');
  }

  expect((await diagnose('active ownership lease expired')).message).toContain('ownership lease expired');
  expect((await diagnose('journal CAS changed')).message).toContain('current state revision changed');
  expect((await diagnose('C:/secret/token confidential')).message).not.toContain('confidential');
};

const checkUncertainGroup = async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-run-prepared-unknown-'));
  const program = path.join(root, 'inert.ts');
  const stdout = 'prepared-before-tail\n' + 'x'.repeat(8192);
  const stderr = 'native-stderr-before-tail\n' + 'y'.repeat(8192);
  writeFileSync(
    program,
    `process.stdout.write(${JSON.stringify(stdout)}); process.stderr.write(${JSON.stringify(stderr)});\n`,
  );
  const native = await import('node:child_process');
  const original = native.spawnSync;
  const diagnosticFailure = new Error('terminal evidence write failed');
  let observed: ReturnType<typeof boundedSpawnSync> | undefined;
  let retained = false;

  const failing = spyOn(native, 'spawnSync').mockImplementation((...call: unknown[]) => {
    const [command, args, settings] = call;
    const spawnValue: unknown = original;

    if (!isUnknownCallable(spawnValue)) throw Error('native spawnSync is unavailable');

    const applied: unknown = spawnValue.call(native, command, args, {
      ...requireRecord(settings, 'inert native child settings'),
      encoding: 'buffer',
    });

    if (!isBoundedSpawnResult(applied)) throw Error('native spawnSync did not return a spawn result');
    observed = applied;
    throw diagnosticFailure;
  });

  Object.assign(failing, {
    armPrepared: () => {},
    preparedProcessGroupState: () => 'unknown' as const,
    preparedNativeResult: () => observed,
  });
  let caught: unknown;

  try {
    try {
      invoke(['--project-root', root], {}, program, {
        coverageRole: 'run-admission-prepared',
        onUnknown: () => {
          retained = true;
        },
      });
    } catch (error) {
      caught = error;
    }
  } finally {
    failing.mockRestore();
  }

  expect(caught).toBe(diagnosticFailure);
  expect(retained).toBe(true);
  expect(observed?.status).toBe(0);
  expect(Buffer.isBuffer(observed?.stdout)).toBe(true);

  if (!(caught instanceof Error)) throw Error('diagnostic failure was not retained as an Error');
  const failure = caught;
  const evidenceRoot: unknown = 'evidenceRoot' in failure ? failure.evidenceRoot : undefined;

  expect(evidenceRoot).toBeTypeOf('string');

  if (!isStringValue(evidenceRoot)) throw Error('diagnostic failure has no evidence root');
  const evidence: string = evidenceRoot;
  expect(readFileSync(path.join(evidence, 'stdout.log'), 'utf8')).toBe(stdout);
  expect(readFileSync(path.join(evidence, 'stderr.log'), 'utf8')).toBe(stderr);
  const terminal: unknown = JSON.parse(readFileSync(path.join(evidence, 'terminal.json'), 'utf8'));
  expect(terminal).toMatchObject({
    status: 0,
    unknown: true,
    command_outcome_unknown: false,
    process_group_state: 'unknown',
    capture_encoding: 'buffer',
  });
  expect(readFileSync(program, 'utf8')).toContain('prepared-before-tail');
};

export { checkLeaseRecovery, checkUncertainGroup };
