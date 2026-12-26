import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expectReturned } from './expect-rejection.ts';
import { checkManifest, executionBudget, readPin, runPinnedBun } from '../../bin/bun.ts';

import { isRecord as isRecordValue } from '../../src/contracts/forward-controller-values.ts';
import { isNumberValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';
import {
  recordLaunch,
  type LauncherCall,
  temporaryRoots,
  fixture,
  success,
  retainFailedFixture,
  moduleUrl,
  runProgram,
} from './bun-toolchain-fixture.ts';

export const policyCases = {
  'ordinary launcher preserves a positive ambient command ceiling'() {
    retainFailedFixture(({ root, pin }) => {
      const program = `import assert from 'node:assert/strict';
      const { runPinnedBun } = await import(${JSON.stringify(moduleUrl)});
      const root = ${JSON.stringify(root)};
      const pin = ${JSON.stringify(pin)};
      const calls = [];
      runPinnedBun(['ordinary.ts'], {
        root, cwd: root, executable: ${JSON.stringify(path.join(root, 'coverage-bun'))}, timeoutMs: 400_000,
        spawn(command, argv, options) {
          calls.push({ command, argv, options });
          return calls.length === 1 ? { status: 0, stdout: pin } : { status: 0, stdout: '' };
        },
      });
      assert.equal(calls.length, 2);
      const command = calls[1];
      assert.ok(command);
      assert.deepEqual(command.argv, ['ordinary.ts']);
      assert.ok(typeof command.options.timeout === 'number' && command.options.timeout > 0 && command.options.timeout <= 240_000);
      assert.equal(command.options.env?.VIDA_PINNED_COMMAND_BUDGET_MS, String(command.options.timeout));
      assert.ok(Number(command.options.env?.VIDA_PINNED_COMMAND_DEADLINE_MS) <= Number(process.env.VIDA_PINNED_COMMAND_DEADLINE_MS));
      console.log('ambient-command-ceiling-preserved');`;

      const ambientBudgetEnv = {
        ...process.env,
        VIDA_PINNED_COMMAND_BUDGET_MS: '240000',
        VIDA_PINNED_COMMAND_DEADLINE_MS: String(Date.now() + 240_000),
      };

      assert.equal(runProgram(program, 10_000, ambientBudgetEnv), 'ambient-command-ceiling-preserved');
    });
  },
  'native wrapper issuance opts into review clocks while a direct ambient claim keeps exact hashing'() {
    const { root } = fixture();
    let passed = false;

    try {
      const entry = path.join(root, 'tooling/run-bun-coverage.ts');
      const output = path.join(root, 'clock-observation.json');
      const owner = pathToFileURL(path.resolve(import.meta.dirname, '../../tooling/bun-coverage-evidence.ts')).href;
      mkdirSync(path.dirname(entry), { recursive: true });
      writeFileSync(
        entry,
        `import {writeFileSync} from 'node:fs';
import {coverageReviewEnvironmentSha256,coverageEnvironmentSha256} from ${JSON.stringify(owner)};
const argv=process.argv.slice(2);
writeFileSync(${JSON.stringify(output)},JSON.stringify({argv,
  policy:process.env.VIDA_COVERAGE_REVIEW_CLOCK_POLICY,
  budget:process.env.VIDA_PINNED_COMMAND_BUDGET_MS,deadline:process.env.VIDA_PINNED_COMMAND_DEADLINE_MS,
  exact:coverageEnvironmentSha256(process.env),
  review:coverageReviewEnvironmentSha256(process.env,argv.length===1&&argv[0]==='--wrapper-review-clocks')}));\n`,
      );
      assert.equal(
        runPinnedBun(['tooling/run-bun-coverage.ts'], {
          root,
          cwd: root,
          executable: process.execPath,
          timeoutMs: 2000,
        }),
        0,
      );
      const observation: unknown = JSON.parse(readFileSync(output, 'utf8'));
      assert.ok(isRecordValue(observation));
      assert.deepEqual(observation.argv, ['--wrapper-review-clocks']);
      assert.notEqual(observation.review, observation.exact);
      const nativePolicy: unknown = observation.policy;
      const nativeBudget: unknown = observation.budget;
      const nativeDeadline: unknown = observation.deadline;
      assert.ok(isStringValue(nativePolicy) && isStringValue(nativeBudget) && isStringValue(nativeDeadline));

      const direct = spawnSync(process.execPath, [entry], {
        cwd: root,
        encoding: 'utf8',
        timeout: 2000,
        env: {
          ...process.env,
          VIDA_COVERAGE_REVIEW_CLOCK_POLICY: nativePolicy,
          VIDA_PINNED_COMMAND_BUDGET_MS: nativeBudget,
          VIDA_PINNED_COMMAND_DEADLINE_MS: nativeDeadline,
        },
      });

      assert.equal(direct.error, undefined);
      assert.equal(direct.signal, null);
      assert.equal(direct.status, 0);
      const directObservation: unknown = JSON.parse(readFileSync(output, 'utf8'));
      assert.ok(isRecordValue(directObservation));
      assert.deepEqual(directObservation.argv, []);
      assert.equal(directObservation.policy, observation.policy);
      assert.equal(directObservation.review, directObservation.exact);
      passed = true;
    } finally {
      if (!passed) {
        temporaryRoots.delete(root);
        console.error('Retained failed native wrapper clock fixture: ' + root);
      }
    }
  },
  'malformed caller timeout is rejected before resolution even with a supplied budget'() {
    const { root, pin } = fixture();
    assert.equal(
      expectReturned(() => readPin(root)),
      pin,
    );
    assert.doesNotThrow(() => checkManifest(root, pin), 'negative timeout case starts from a valid pinned package');
    let calls = 0;
    assert.throws(
      () =>
        runPinnedBun([], {
          root,
          executable: path.join(root, 'resolved-bun'),
          timeoutMs: Number.NaN,
          budget: executionBudget(10_000, 0),
          spawn() {
            calls += 1;

            return success(pin);
          },
        }),
      { message: 'Execution budget and reserve must be bounded integer durations.' },
    );
    assert.equal(calls, 0);
  },
  'coverage iteration cannot raise a stricter explicit caller timeout'() {
    const { root, pin } = fixture();
    const executable = path.join(root, 'coverage-bun');
    const calls: LauncherCall[] = [];
    runPinnedBun(['tooling/run-bun-coverage.ts', '--published-baseline=b549951'], {
      root,
      executable,
      timeoutMs: 123,
      spawn: recordLaunch(calls, (attempt) => (attempt === 1 ? success(pin) : success(''))),
    });
    assert.equal(calls.length, 2);
    const command = calls[1];
    assert.ok(command);
    const timeout = command.options.timeout;
    assert.ok(isNumberValue(timeout) && timeout > 0 && timeout <= 123);
    assert.equal(command.options.env?.VIDA_PINNED_COMMAND_BUDGET_MS, String(timeout));
  },
  'spent caller budget prevents coverage version probes and command spawns'() {
    const { root } = fixture();
    let calls = 0;
    assert.throws(
      () =>
        runPinnedBun(['tooling/run-bun-coverage.ts'], {
          root,
          executable: path.join(root, 'coverage-bun'),
          budget: executionBudget(1_000, 0, performance.now() - 1),
          spawn() {
            calls += 1;

            return success('unexpected');
          },
        }),
      /Execution budget exhausted before child launch/u,
    );
    assert.equal(calls, 0);
  },
};
