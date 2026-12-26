import { assertionBody } from './mutation-map-fixture.ts';
import type { junitOutcome, MutationBodyEvent } from '../../tooling/mutation-evidence.ts';

const one = 'tests/one.test.mjs';
const a = 'tests/a.test.ts';
const selected = [a, 'tests/b.test.ts'];
const omitted = 'tests/two.test.mjs';

const report = ({
  tests = 1,
  assertions = 1,
  failures = 0,
  errors = 0,
  skipped = 0,
  testcase = '<testcase name="ok" classname="" file="tests/one.test.mjs" assertions="1" />',
} = {}) => {
  const errorCounter = errors ? ` errors="${errors}"` : '';

  return `<testsuites name="bun test" tests="${tests}" assertions="${assertions}" failures="${failures}" skipped="${skipped}"${errorCounter}><testsuite name="tests/one.test.mjs" file="tests/one.test.mjs" tests="${tests}" assertions="${assertions}" failures="${failures}" skipped="${skipped}"${errorCounter}>${testcase}</testsuite></testsuites>`;
};

function hookError(hook: string, file = 'tests/one.test.mjs'): MutationBodyEvent {
  return { schema: 'MutationBodyEvent/v1', test_file: file, kind: 'hook', hook, error_observed: true };
}

const singleFailure = (file: string, id: number, rootTests = 1, suiteTests = 1) =>
  `<testsuites name="bun test" tests="${rootTests}" assertions="1" failures="1" skipped="0"><testsuite file="${file}" tests="${suiteTests}" assertions="1" failures="1" skipped="0"><testcase name="[mutation-body:${id}] assert" file="${file}" assertions="1"><failure type="AssertionError">expected value</failure></testcase></testsuite></testsuites>`;

const passing = (file: string) =>
  `<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0"><testsuite file="${file}" tests="1" assertions="1" failures="0" skipped="0"><testcase name="ok" file="${file}" assertions="1"/></testsuite></testsuites>`;

const success = report();
const failure = singleFailure(a, 7);
const body = assertionBody(a, 7);

const assertion = report({
  failures: 1,
  testcase:
    '<testcase name="[mutation-body:1] assert" classname="" file="tests/one.test.mjs" assertions="1"><failure type="AssertionError">expected 2</failure></testcase>',
});

const hook = assertion.replace('] assert', '] body passes').replace('expected 2', 'hook expect failed');

const node = report({
  assertions: 0,
  failures: 1,
  testcase:
    '<testcase name="[mutation-body:1] node assertion" classname="" file="tests/one.test.mjs" assertions="0"><failure type="AssertionError">node assertion failed</failure></testcase>',
});

const duplicateSuite = `<testsuites name="bun test" tests="2" assertions="2" failures="0" skipped="0"><testsuite file="tests/a.test.ts" tests="1" assertions="1" failures="0" skipped="0"><testcase name="one" file="tests/a.test.ts" assertions="1"/></testsuite><testsuite file="tests/a.test.ts" tests="1" assertions="1" failures="0" skipped="0"><testcase name="two" file="tests/a.test.ts" assertions="1"/></testsuite></testsuites>`;
const runtimeError = `<testsuites name="bun test" tests="1" assertions="0" failures="0" errors="1" skipped="0"><testsuite file="tests/a.test.ts" tests="1" assertions="0" failures="0" errors="1" skipped="0"><testcase name="runtime error" file="tests/a.test.ts" assertions="0"><error type="Error">runtime failed</error></testcase></testsuite></testsuites>`;

function duplicateSelection() {
  const expected = ['tests/a.test.ts', 'tests/b.test.ts', 'tests/c.test.ts', 'tests/d.test.ts'];

  const suites = [expected[0], expected[0], expected[1], expected[2]]
    .map(
      (file) =>
        `<testsuite file="${file}" tests="1" assertions="1" failures="0" skipped="0"><testcase file="${file}" name="ok" assertions="1" /></testsuite>`,
    )
    .join('');

  const xml = `<testsuites name="bun test" tests="4" assertions="4" failures="0" skipped="0">${suites}</testsuites>`;

  return [xml, expected] satisfies Parameters<typeof junitOutcome>;
}

const partial = (xml: string, events: MutationBodyEvent[] = [], files = selected): Parameters<typeof junitOutcome> => [
  xml,
  files,
  [],
  events,
  undefined,
  true,
];

type Outcome = 'killed' | 'passed' | 'unproven';

type Check = [Parameters<typeof junitOutcome>, RegExp | Outcome, ...[number, 'unknown' | 'passed' | 'killed'][]];

function pathChecks(): Check[] {
  const file = process.platform === 'win32' ? 'tests\\one.test.ts' : 'tests/one.test.ts';

  const xml = (nested = file, testcase = file) =>
    `<testsuites tests="1" assertions="1" failures="0" errors="0" skipped="0"><testsuite file="${file}" tests="1" assertions="1" failures="0" errors="0" skipped="0"><testsuite file="${nested}" tests="1" assertions="1" failures="0" errors="0" skipped="0"><testcase name="ok" file="${testcase}" assertions="1"/></testsuite></testsuite></testsuites>`;

  const selectedFile = ['tests/one.test.ts'];
  const checks: Check[] = [[[xml(), selectedFile], 'passed']];

  for (const foreign of ['tests\\two.test.ts', 'tests\\One.test.ts', 'tests\\..\\one.test.ts']) {
    checks.push([[xml(foreign), selectedFile], /nested suite/], [[xml(file, foreign), selectedFile], /source binding/]);
  }

  return checks;
}

export const attribution = Object.entries<Check[]>({
  'binds Windows JUnit separators while rejecting different nested and testcase paths': pathChecks(),
  'accepts a nonempty passing report with reconciled suite counters': [[[success, [one]], 'passed']],
  'permits selected-suite subsets only for causally confirmed assertion kills': [
    [[failure, selected, [], [body]], /selected test files/u],
    [partial(failure, [body]), 'killed', [1, 'killed']],
    [partial(passing(a)), 'unproven', [0, 'unknown']],
  ],
  'subset mode retains foreign, duplicate, counter, body, hook, runtime and XML denials': [
    [partial(singleFailure('tests/foreign.test.ts', 7), [body]), /selected test files/u],
    [partial(duplicateSuite), /selected test files/u],
    [partial(singleFailure(a, 7, 2), [body]), /counter/u],
    [partial(failure, [{ ...body, body_id: 8 }]), 'unproven', [1, 'unknown']],
    [partial(failure, [body, hookError('afterEach', a)]), 'unproven'],
    [partial(runtimeError), 'unproven', [1, 'unknown']],
    [partial('<testsuites><'), /malformed/u],
  ],
  'accepts a passing baseline with uninstrumented lifecycle hooks': [
    [[success, [one], [one]], 'passed', [0, 'passed'], [1, 'unknown']],
  ],
  'keeps failed reports with uninstrumented lifecycle hooks unproven': [
    [[assertion, [one], [one], [assertionBody()]], 'unproven', [1, 'unknown']],
  ],
  'rejects an observed hook error even when JUnit reports passing cases': [
    [[success, [one], [], [hookError('afterAll')]], 'unproven', [0, 'unknown']],
  ],
  'accepts only explicit Bun AssertionError failures as assertion evidence': [
    [[assertion, [one]], 'unproven'],
    [[assertion, [one], [], [assertionBody()]], 'killed'],
    [[node, [one], [], [assertionBody(one, 1, 'node-assert')]], 'killed'],
  ],
  'keeps hook AssertionError outcomes unproven despite positive assertion counters': [
    [[hook, [one], [], [assertionBody(), hookError('afterEach')]], 'unproven'],
    [partial(hook, [assertionBody()], [one, omitted]), 'killed'],
    [partial(hook, [assertionBody(), hookError('beforeAll', omitted)], [one, omitted]), 'unproven', [1, 'unknown']],
  ],
  'keeps runtime, loader, setup, and worker Error failures unproven': [
    [
      [
        report({
          assertions: 0,
          failures: 1,
          testcase:
            '<testcase name="(worker crashed)" classname="" file="tests/one.test.mjs" assertions="0"><failure type="Error">worker process crashed before reporting results</failure></testcase>',
        }),
        [one],
      ],
      /not proven/u,
    ],
  ],
  'rejects duplicate selected suites that conceal a missing file': [[duplicateSelection(), /selected test files/u]],
  'rejects a malformed suite even when counters match the remaining valid suite': [
    [
      [success.replace('</testsuites>', '<testsuite>discarded malformed suite</testsuite></testsuites>'), [one]],
      /malformed/u,
    ],
  ],
  'rejects suite counters that disagree with testcase evidence': [[[report({ tests: 2 }), [one]], /counter/u]],
  'rejects empty, all-skipped, malformed, and mixed assertion/error reports': [
    [[report({ tests: 0, assertions: 0, testcase: '' }), [one]], /no test cases/u],
    [
      [
        report({
          assertions: 0,
          skipped: 1,
          testcase:
            '<testcase name="skip" classname="" file="tests/one.test.mjs" assertions="0"><skipped /></testcase>',
        }),
        [one],
      ],
      'unproven',
    ],
    [['<testsuites><', [one]], /malformed/u],
    [
      [
        report({
          failures: 1,
          errors: 1,
          assertions: 1,
          testcase:
            '<testcase name="mixed" classname="" file="tests/one.test.mjs" assertions="1"><failure type="AssertionError"/><error type="Error"/></testcase>',
        }),
        [one],
      ],
      /conflicting/u,
    ],
    [[success, ['tests/other.test.mjs']], /selected test files/u],
  ],
});

const entry = 'tests/cedar.test.ts';
const runtimeConfig = 'src/config/runtime-config.ts';
const schema = 'schemas/runtime-config.schema.json';
const types = 'tests/typescript-owner.test.ts';
const dep = 'src/generic-owner.ts';
const generic = 'export const choose = <T>(value: T): T => value;';
const jsx = 'tests/jsx-owner.test.tsx';

const plain = 'tests/helpers/plain.mjs';
const beforeHook = "import { beforeEach } from 'bun:test'; beforeEach(() => {});";

const direct = {
  [one]: "import './helpers/hooks.mjs'; test('body', () => {});",
  'tests/helpers/hooks.mjs': beforeHook,
  [plain]: 'export const value = 1;',
};

const json = (content: string) => ({
  [entry]: "import '../src/config/runtime-config.ts';",
  [runtimeConfig]: "import schema from '../../schemas/runtime-config.schema.json'; export { schema };",
  [schema]: content,
});

const owner = (source: string) => ({ [types]: "import '../src/generic-owner.ts';", [dep]: source });

type ImportRow = [string, Record<string, string>, boolean];

export const imports = {
  'follows relative test helpers when locating lifecycle hooks': [
    [one, direct, false],
    [one, { [one]: "import '../src/hooks.mjs'; test('body', () => {});", 'src/hooks.mjs': beforeHook }, true],
    [plain, direct, false],
  ],
  'treats valid imported JSON as data and keeps malformed JSON fail-closed': [
    [entry, json('{"description":"The word beforeEach here is data."}'), false],
    [entry, json('{"description":"beforeEach"'), true],
  ],
  'distinguishes TypeScript generics from JSX while retaining hook and parse denials': [
    [types, owner(generic), false],
    [types, owner(generic + "\nimport { afterEach } from 'bun:test'; afterEach(() => {});"), true],
    [types, owner('export const = ;'), true],
    [jsx, { [jsx]: 'const element = <section />;' }, false],
  ],
} satisfies Record<string, ImportRow[]>;
