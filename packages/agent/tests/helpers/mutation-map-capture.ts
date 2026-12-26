import { TestStatus } from '@stryker-mutator/api/test-runner';
import { expect } from 'bun:test';
import { plan } from './mutation-map-fixture.ts';
import { mutationPartitionMap, validateMutationPartitionMap } from '../../tooling/mutation-map.ts';
import {
  validateMutationPerTestJoin,
  validateMutationPerTestRegistration,
  readMutationPerTestCapture,
} from '../../tooling/mutation-per-test-evidence.ts';
import type { MutationPerTestCapture } from '../../tooling/mutation-assertion-context.ts';
import { root, binding } from './mutation-map-binding.ts';

type Invocation = MutationPerTestCapture['invocations'][number];

function bodyInvocation(file: string): Invocation {
  return { test_file: file, kind: 'body', id: 1, outcome: 'returned', elapsed_ms: 1 };
}

function hookInvocation(file: string): Invocation {
  return { test_file: file, kind: 'hook', id: 1, hook: 'beforeEach', hook_id: 1, outcome: 'returned', elapsed_ms: 1 };
}

export function perTestEvidence(file = 'tests/one.test.ts') {
  const token = Buffer.from(file).toString('base64url');
  const name = (id: number) => `[mutation-body:${id}] [mutation-file:${token}] row ${id}`;

  const planned: Pick<MutationPerTestCapture, 'describes' | 'hooks' | 'registrations'> = {
    describes: [{ test_file: file, describe_id: 1, parent_ids: [], title: 'suite' }],
    hooks: [{ test_file: file, hook_id: 1, hook: 'beforeEach', describe_ids: [1] }],
    registrations: [1, 2].map((body_id) => ({ test_file: file, body_id, expected_failure: false, describe_ids: [1] })),
  };

  const coverage = { static: { '0': 1 }, perTest: { [`${file}#body:1`]: { '0': 2 } } };

  const capture = {
    schema: 'MutationPerTestCapture/v2',
    ...structuredClone(planned),
    coverage_observed: true,
    mutant_coverage: coverage,
    invocations: [hookInvocation(file), bodyInvocation(file)],
  };

  const dryRun = {
    schema: 'MutationMapDryRun/v1',
    binding,
    confirmed_status: 'unconfirmed',
    result: {
      status: 'complete',
      mutantCoverage: structuredClone(coverage),
      tests: [1, 2].map((id) => ({
        id: `engine-${id}`,
        name: name(id),
        fileName: file,
        timeSpentMs: 1,
        status: id === 1 ? TestStatus.Success : TestStatus.Skipped,
      })),
    },
  };

  const junit = `<testsuites name="bun test" tests="2" assertions="1" failures="0" skipped="1"><testsuite file="${file}" tests="2" assertions="1" failures="0" skipped="1"><testcase name="${name(1)}" file="${file}" assertions="1"/><testcase name="${name(2)}" file="${file}" assertions="0"><skipped/></testcase></testsuite></testsuites>`;

  const localIds = validateMutationPartitionMap(
    mutationPartitionMap(root, binding, [plan(), plan('1', 'src/two.ts')]),
    root,
    binding,
  ).localIds;

  return {
    capture,
    dryRun,
    junit,
    bodyEvents: Buffer.alloc(0),
    exitCode: 0,
    expected: { root, binding, tests: [file], planned, localIds },
  };
}

export function registrationOnlyEvidence(file = 'tests/one.test.ts') {
  const input = perTestEvidence(file);
  const nested = { test_file: file, describe_id: 2, parent_ids: [1], title: 'nested suite' };
  const nestedHook = { test_file: file, hook_id: 2, hook: 'afterEach', describe_ids: [1, 2] };
  input.capture.describes.push(nested);
  input.capture.hooks.push(nestedHook);
  input.capture.registrations[0]!.expected_failure = true;
  input.capture.registrations[0]!.describe_ids = [1, 2];
  input.capture.registrations[1]!.describe_ids = [1];

  const capture: MutationPerTestCapture = {
    ...input.capture,
    schema: 'MutationPerTestCapture/v2',
    invocations: [],
    coverage_observed: false,
    mutant_coverage: { static: {}, perTest: {} },
  };

  input.expected.planned = {
    describes: structuredClone(input.capture.describes),
    hooks: structuredClone(input.capture.hooks),
    registrations: structuredClone(input.capture.registrations),
  };
  const token = Buffer.from(file).toString('base64url');
  const names = [1, 2].map((id) => `[mutation-body:${id}] [mutation-file:${token}] row ${id}`);

  const caseXml = (name: string, caseFile = file, skipped = true) =>
    `<testcase name="${name}" file="${caseFile}" assertions="0">${skipped ? '<skipped/>' : ''}</testcase>`;

  const junit = (cases: string[], caseFiles = cases.map(() => file), skippedCases = cases.length) => {
    const count = cases.length;
    const testcases = cases.map((name, index) => caseXml(name, caseFiles[index], index < skippedCases)).join('');

    return `<testsuites name="bun test" tests="${count}" assertions="0" failures="0" skipped="${skippedCases}"><testsuite file="${file}" tests="${count}" assertions="0" failures="0" skipped="${skippedCases}">${testcases}</testsuite></testsuites>`;
  };

  input.junit = junit(names);

  return { ...input, capture, junitFor: junit, names };
}

export function detached(input: ReturnType<typeof registrationOnlyEvidence>) {
  const file = input.expected.tests[0]!;

  const planned = {
    describes: structuredClone(input.capture.describes),
    hooks: structuredClone(input.capture.hooks),
    registrations: structuredClone(input.capture.registrations),
  };

  const result = validateRegistration(input);

  expect(result).toEqual({
    qualification: 'registration-only',
    origin_qualified: false,
    filtered_runner_qualified: false,
    tests: [file],
    planned,
  });
  expect(result.planned).not.toBe(input.capture);
  expect(result.planned.describes).not.toBe(input.capture.describes);
  expect(result.planned.hooks).not.toBe(input.capture.hooks);
  expect(result.planned.registrations).not.toBe(input.capture.registrations);
  result.planned.registrations[0]!.expected_failure = false;
  expect(input.capture.registrations[0]!.expected_failure).toBe(true);
}

export function staticCoverage(input: ReturnType<typeof registrationOnlyEvidence>) {
  input.capture.coverage_observed = true;
  input.capture.mutant_coverage.static['0'] = 1;
  expect(validateRegistration(input)).toMatchObject({
    qualification: 'registration-only',
    origin_qualified: false,
    filtered_runner_qualified: false,
  });
}

export function baseline(input: ReturnType<typeof registrationOnlyEvidence>) {
  const file = input.expected.tests[0]!;

  const planned = validateRegistration(input).planned;

  const baseline = perTestEvidence(file);
  baseline.expected.planned = structuredClone(planned);
  baseline.capture.describes = structuredClone(planned.describes);
  baseline.capture.hooks = structuredClone(planned.hooks);
  baseline.capture.registrations = structuredClone(planned.registrations);
  baseline.capture.invocations[1]!.outcome = 'threw';
  baseline.capture.invocations.push({
    test_file: file,
    kind: 'hook',
    id: 2,
    hook: 'afterEach',
    hook_id: 2,
    outcome: 'returned',
    elapsed_ms: 1,
  });
  expect(validateMutationPerTestJoin(baseline).qualification).toBe('diagnostic-only');
  expect(() => validateMutationPerTestJoin(input)).toThrow();
}

export function skippedAssertions(input: ReturnType<typeof registrationOnlyEvidence>) {
  // Root, suite and the first skipped case agree on one asserted expression.

  for (let index = 0; index < 3; index++) input.junit = input.junit.replace('assertions="0"', 'assertions="1"');
  expect(() => validateRegistration(input)).toThrow('without execution');
}

export function diagnostic(input: ReturnType<typeof perTestEvidence>) {
  const covered = input.expected.localIds.get('0');
  const uncovered = input.expected.localIds.get('1');

  if (!covered || !uncovered) throw new Error('Fixture mutant universe is incomplete.');
  expect(validateMutationPerTestJoin(input)).toEqual({
    qualification: 'diagnostic-only',
    origin_qualified: false,
    filtered_runner_qualified: false,
    binding,
    tests: input.expected.tests,
    body_mutants: [{ body: 'tests/one.test.ts#body:1', mutants: [covered] }],
    static_mutants: [covered],
    uncovered_mutants: [uncovered],
  });
}

export function repeatedIds(input: ReturnType<typeof perTestEvidence>) {
  input.dryRun.result.tests[1]!.id = input.dryRun.result.tests[0]!.id;
  expect(() => validateMutationPerTestJoin(input)).not.toThrow();
}

export function unobserved(input: ReturnType<typeof perTestEvidence>) {
  input.capture.coverage_observed = false;
  const value: unknown = JSON.parse(JSON.stringify(input.capture));
  expect(readMutationPerTestCapture(value).coverage_observed).toBe(false);
  expect(() => validateMutationPerTestJoin(input)).toThrow('not observed');
  expect(() => readMutationPerTestCapture({ ...input.capture, schema: 'MutationPerTestCapture/v1' })).toThrow();

  for (const malformed of [
    { ...input.capture, registrations: [{ body_id: 1 }] },
    { ...input.capture, invocations: [{ ...input.capture.invocations[0], outcome: 'foreign' }] },
    { ...input.capture, mutant_coverage: { static: { '0': -1 }, perTest: {} } },
    { ...input.capture, extra: true },
  ])
    expect(() => readMutationPerTestCapture(malformed)).toThrow('Per-test capture is malformed or unsupported.');
}

export function differentFiles(input: ReturnType<typeof perTestEvidence>) {
  const second = perTestEvidence('tests/two.test.ts');
  input.expected.tests.push(...second.expected.tests);
  input.expected.planned.describes.push(...second.expected.planned.describes);
  input.expected.planned.hooks.push(...second.expected.planned.hooks);
  input.expected.planned.registrations.push(...second.expected.planned.registrations);
  input.capture.describes.push(...second.capture.describes);
  input.capture.hooks.push(...second.capture.hooks);
  input.capture.registrations.push(...second.capture.registrations);
  input.capture.invocations.push(...second.capture.invocations);
  Object.assign(input.capture.mutant_coverage.perTest, second.capture.mutant_coverage.perTest);
  Object.assign(input.dryRun.result.mutantCoverage.perTest, second.dryRun.result.mutantCoverage.perTest);
  input.dryRun.result.tests.push(...second.dryRun.result.tests);

  const suites = [input.junit, second.junit]
    .map((xml) => xml.replace(/^<testsuites[^>]*>/u, '').replace(/<\/testsuites>$/u, ''))
    .join('');

  input.junit = `<testsuites name="bun test" tests="4" assertions="2" failures="0" skipped="2">${suites}</testsuites>`;
  expect(validateMutationPerTestJoin(input).body_mutants.map((row) => row.body)).toEqual([
    'tests/one.test.ts#body:1',
    'tests/two.test.ts#body:1',
  ]);
  input.expected.tests.push('tests/missing.test.ts');
  expect(() => validateMutationPerTestJoin(input)).toThrow('original selected file');
}

export function suiteHooks(input: ReturnType<typeof perTestEvidence>) {
  const file = input.expected.tests[0]!;
  const sibling = { test_file: file, describe_id: 2, parent_ids: [], title: 'skipped sibling' };
  input.capture.describes.push(sibling);
  input.expected.planned.describes.push(structuredClone(sibling));
  input.capture.registrations[1]!.describe_ids = [2];
  input.expected.planned.registrations[1]!.describe_ids = [2];

  for (const [index, hook] of ['beforeAll', 'afterAll', 'beforeAll', 'afterAll'].entries()) {
    const row = { test_file: file, hook_id: index + 2, hook, describe_ids: index < 2 ? [1] : [2] };
    input.capture.hooks.push(row);
    input.expected.planned.hooks.push(structuredClone(row));

    if (index < 2)
      input.capture.invocations.push({
        test_file: file,
        kind: 'hook',
        id: index + 2,
        hook,
        hook_id: index + 2,
        outcome: 'returned',
        elapsed_ms: 1,
      });
  }

  expect(() => validateMutationPerTestJoin(input)).not.toThrow();
}

export function expectedThrow(input: ReturnType<typeof perTestEvidence>) {
  input.capture.registrations[0]!.expected_failure = true;
  input.expected.planned.registrations[0]!.expected_failure = true;
  input.capture.invocations[1]!.outcome = 'threw';
  expect(validateMutationPerTestJoin(input).qualification).toBe('diagnostic-only');
  input.capture.invocations[1]!.outcome = 'returned';
  expect(() => validateMutationPerTestJoin(input)).toThrow('invocation');
  input.capture.invocations[1]!.outcome = 'threw';

  for (const coverage of [input.capture.mutant_coverage, input.dryRun.result.mutantCoverage]) {
    for (const key of Object.keys(coverage.static)) Reflect.deleteProperty(coverage.static, key);

    for (const key of Object.keys(coverage.perTest)) Reflect.deleteProperty(coverage.perTest, key);
  }

  expect(validateMutationPerTestJoin(input)).toMatchObject({
    body_mutants: [],
    static_mutants: [],
    uncovered_mutants: [...input.expected.localIds.values()].sort(),
  });
}

export function validateRegistration(
  input: ReturnType<typeof registrationOnlyEvidence>,
  exitCode: number | null = input.exitCode,
) {
  const { capture, junit, bodyEvents, expected } = input;

  return validateMutationPerTestRegistration({ capture, junit, bodyEvents, exitCode, tests: expected.tests });
}

export function registrationFaults(input: ReturnType<typeof registrationOnlyEvidence>) {
  const file = input.expected.tests[0]!;
  const cases = [...input.names];

  return {
    'nonzero-exit': () => {
      input.exitCode = 1;
    },
    'body-invocation': () => input.capture.invocations.push(bodyInvocation(file)),
    'hook-invocation': () => input.capture.invocations.push(hookInvocation(file)),
    'body-event': () => {
      input.bodyEvents = Buffer.from(
        `${JSON.stringify({
          schema: 'MutationBodyEvent/v1',
          test_file: file,
          kind: 'body',
          body_id: 1,
          assertion_cause: true,
          assertion_source: 'bun-expect',
        })}\n`,
      );
    },
    'executed-case': () => {
      input.junit = input.junitFor(cases, undefined, 1);
    },
    'omitted-case': () => {
      input.junit = input.junitFor(cases.slice(0, 1));
    },
    'foreign-case': () => {
      input.junit = input.junitFor([cases[0]!, cases[1]!.replace('[mutation-body:2]', '[mutation-body:3]')]);
    },
    'duplicate-case': () => {
      input.junit = input.junitFor([...cases, cases[1]!]);
    },
    'missing-selected-file': () => input.expected.tests.push('tests/missing.test.ts'),
    'empty-selected-files': () => {
      input.expected.tests = [];
    },
    'duplicate-selected-file': () => {
      input.expected.tests = [file, file];
    },
    'wrong-token': () => {
      input.junit = input.junitFor(
        cases.map((name) => name.replace(/\[mutation-file:[^\]]+\]/u, '[mutation-file:Zm9yZWlnbi50ZXN0LnRz]')),
      );
    },
    'wrong-scope': () => {
      input.capture.registrations[0]!.describe_ids = [404];
    },
    'duplicate-registration': () => input.capture.registrations.push(structuredClone(input.capture.registrations[0]!)),
    'per-test-coverage-key': () => {
      input.capture.mutant_coverage.perTest[`${file}#body:1`] = { '0': 1 };
    },
    'unobserved-static-counter': () => {
      input.capture.mutant_coverage.static['0'] = 1;
    },
  };
}

export function joinFaults(input: ReturnType<typeof perTestEvidence>) {
  const {
    capture,
    expected,
    dryRun: { result },
  } = input;

  return {
    'missing-body': () => capture.registrations.pop(),
    'extra-body': () => capture.registrations.push({ ...capture.registrations[0]!, body_id: 3 }),
    'pending-body': () => {
      capture.invocations[1]!.outcome = 'pending';
    },
    'foreign-body': () => {
      capture.invocations[1]!.test_file = 'tests/foreign.test.ts';
    },
    'foreign-mutant': () => expected.localIds.delete('0'),
    'missing-mutant': () => Reflect.deleteProperty(result.mutantCoverage.static, '0'),
    'foreign-per-test': () => Object.assign(capture.mutant_coverage.perTest, { foreign: { '0': 1 } }),
    'negative-counter': () => {
      capture.mutant_coverage.static['0'] = -1;
    },
    'coverage-absent': () => {
      capture.coverage_observed = false;
    },
    'coverage-drift': () => capture.mutant_coverage.static['0']++,
    'scope-drift': () => {
      capture.registrations[0]!.describe_ids = [];
    },
    'missing-hook': () => capture.invocations.shift(),
    'duplicate-hook-call': () => capture.invocations.push({ ...capture.invocations[0]!, id: 2 }),
    'pending-hook': () => {
      capture.invocations[0]!.outcome = 'pending';
    },
    'dry-binding': () => {
      input.dryRun.binding = { ...binding, test_fingerprint: '0'.repeat(64) };
    },
    'dry-test': () => {
      result.tests[0]!.name = 'foreign';
    },
    'dry-file': () => {
      result.tests[0]!.fileName = 'tests/foreign.test.ts';
    },
    'junit-body': () => {
      input.junit = input.junit.replace('[mutation-body:2]', '[mutation-body:3]');
    },
    'junit-missing': () => {
      input.junit = '';
    },
    'nonzero-exit': () => {
      input.exitCode = 1;
    },
    'body-event': () => {
      input.bodyEvents = Buffer.from('{}\n');
    },
    'wrong-schema': () => {
      capture.schema = 'MutationPerTestCapture/v1';
    },
    'negative-duration': () => {
      capture.invocations[1]!.elapsed_ms = -1;
    },
    'fractional-counter': () => {
      capture.mutant_coverage.static['0'] = 0.5;
    },
    'invalid-parent': () => {
      capture.describes[0]!.parent_ids = [99];
      expected.planned.describes[0]!.parent_ids = [99];
    },
    'duplicate-registration': () => {
      capture.registrations.push({ ...capture.registrations[0]! });
      expected.planned.registrations.push({ ...expected.planned.registrations[0]! });
    },
    'duplicate-junit': () => {
      input.junit = input.junit.replace('[mutation-body:2]', '[mutation-body:1]');
    },
    'duplicate-dry-body': () => result.tests.push({ ...result.tests[0]! }),
  };
}
