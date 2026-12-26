import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import * as fs from 'node:fs';
import path from 'node:path';
import { commandOutcomeUnknown, pinnedEnvironment, writeDiagnosticSync } from '../../bin/bun.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { isRecord as isRecordValue } from '../../src/contracts/forward-controller-values.ts';
import { isNumberValue } from '../../src/contracts/predicate-primitives.ts';
import { temporaryRoots, fixture, moduleUrl } from './bun-toolchain-fixture.ts';

export const diagnosticsCases = {
  'synchronous diagnostic writes advance only by confirmed bytes'() {
    const value = 'діагностика ✓\n';
    // Keep the UTF-8 oracle independent of source-file decoding.
    const expected = Buffer.from('d0b4d196d0b0d0b3d0bdd0bed181d182d0b8d0bad0b020e29c930a', 'hex');
    const parts: Buffer[] = [];
    writeDiagnosticSync('', () => assert.fail('empty diagnostic wrote bytes'));
    writeDiagnosticSync(value, (fd, bytes, offset, length) => {
      assert.equal(fd, 2);
      assert.equal(length, expected.length - offset);
      const count = Math.min(2, length);
      parts.push(Buffer.from(bytes.subarray(offset, offset + count)));

      return count;
    });
    assert.deepEqual(Buffer.concat(parts), expected);

    for (const count of [0, -1, NaN, expected.length + 1]) {
      let calls = 0;

      try {
        writeDiagnosticSync(value, () => {
          calls += 1;

          return count;
        });
        assert.fail('invalid byte count was not reported');
      } catch (error) {
        assert.ok(error instanceof Error);
        assert.equal(error.message, 'Diagnostic output failed.');
        const confirmedBytes: unknown = Object.getOwnPropertyDescriptor(error, 'confirmedBytes')?.value;
        assert.equal(confirmedBytes, 0);
      }

      assert.equal(calls, 1);
    }

    const original = Object.assign(new Error('write failed'), { code: 'EAGAIN' });
    let calls = 0;

    try {
      writeDiagnosticSync(value, () => {
        if (calls++ === 0) return 1;
        throw original;
      });
      assert.fail('write failure was not reported');
    } catch (error) {
      assert.ok(error instanceof Error);
      assert.equal(error.cause, original);
      const confirmedBytes: unknown = Object.getOwnPropertyDescriptor(error, 'confirmedBytes')?.value;
      assert.equal(confirmedBytes, 1);
      assert.equal(calls, 2);
    }
  },
};

export function checkDiagnostics(
  mode: 'enabled-success' | 'enabled-failure' | 'disabled-failure' | 'unwritable-failure',
) {
  const { root } = fixture();

  const retainRoot = () => {
    temporaryRoots.delete(root);

    try {
      writeDiagnosticSync('Retained uncertain diagnostic fixture: ' + root + '\n');
    } catch (error) {
      throw new Error('Could not report retained diagnostic fixture: ' + root, { cause: error });
    }
  };

  const status = mode === 'enabled-success' ? 0 : 7;
  const childProgram = `process.stdout.write('child stdout'); process.stderr.write('child stderr'); process.exitCode = ${status};`;

  const program = `const { boundedSpawnSync } = await import(${JSON.stringify(moduleUrl)});
      const { spawnSync } = await import('node:child_process');
      try {
        const result = boundedSpawnSync(spawnSync, process.execPath, ['-e', ${JSON.stringify(childProgram)}],
          { encoding: 'utf8', diagnostics: ${mode !== 'disabled-failure'}, timeout: 5_000 }, 'diagnostic fixture');
        process.stdout.write(JSON.stringify({ result }));
      } catch (error) {
        const { result, outputError } = error;
        const nativeError = Object.assign(new Error('child spawn failed'), { code: 'ENOENT' });
        const originalResult = { status: null, signal: null, error: nativeError, stdout: 'captured', stderr: 'failure' };
        let identity = false;
        try {
          boundedSpawnSync(() => originalResult, 'fixture', [], { diagnostics: true }, 'identity fixture');
        } catch (both) {
          identity = both instanceof AggregateError && both.result === originalResult && both.result.error === nativeError &&
            both.errors[0] === nativeError && both.errors[1] === both.outputError;
        }
        process.stdout.write(JSON.stringify({ result, outputCode: outputError.cause.code,
          confirmedBytes: outputError.confirmedBytes, identity }));
      }`;

  const target = path.join(root, 'readonly-stderr');
  writeFileSync(target, 'unchanged');
  const descriptor = mode === 'unwritable-failure' ? fs.openSync(target, 'r') : undefined;
  let processResult: SpawnSyncReturns<string>;
  let primaryFailure: { error: unknown } | undefined;
  let retain = false;

  try {
    processResult = spawnSync(process.execPath, ['-e', program], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', descriptor ?? 'pipe'],
      env: pinnedEnvironment(process.execPath, process.env),
      timeout: 10_000,
    });
  } catch (error) {
    primaryFailure = { error };
    retain = true;
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          if (descriptor === undefined) return;

          try {
            fs.closeSync(descriptor);
          } catch (error) {
            retain = true;
            throw error;
          }
        },
        () => {
          if (retain) retainRoot();
        },
      ],
      primaryFailure,
    );
  }

  if (commandOutcomeUnknown(processResult)) {
    retainRoot();
  }

  assert.equal(commandOutcomeUnknown(processResult), false, processResult.stderr ?? undefined);
  assert.equal(processResult.status, 0, processResult.stderr ?? undefined);
  const observed: unknown = JSON.parse(processResult.stdout);
  assert.ok(isRecordValue(observed));
  const result: unknown = observed.result;
  assert.ok(isRecordValue(result));
  assert.equal(result.status, status);
  assert.equal(result.signal, null);
  assert.equal(result.stdout, 'child stdout');
  assert.equal(result.stderr, 'child stderr');

  if (mode === 'unwritable-failure') {
    assert.equal(observed.outputCode, 'EBADF');
    assert.equal(observed.confirmedBytes, 0);
    assert.equal(observed.identity, true);
    assert.equal(readFileSync(target, 'utf8'), 'unchanged');
  } else if (mode === 'disabled-failure') {
    assert.equal(processResult.stderr, '');
  } else {
    assert.ok(processResult.stderr.endsWith('\n'));
    const lines = processResult.stderr.trimEnd().split('\n');
    assert.equal(lines.length, 1);
    const diagnostic: unknown = JSON.parse(lines[0]!);
    assert.ok(isRecordValue(diagnostic));
    assert.equal(diagnostic.stage, 'diagnostic fixture');
    assert.equal(diagnostic.status, status);
    const timeout: unknown = diagnostic.timeout_ms;
    assert.ok(isNumberValue(timeout) && timeout > 0 && timeout <= 5_000);
    assert.ok(isNumberValue(diagnostic.elapsed_ms));
    assert.ok(isNumberValue(diagnostic.child_elapsed_ms));
  }
}
