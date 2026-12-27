import { createHash } from 'node:crypto';
import { closeSync, constants, openSync } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { parse } from '@babel/parser';
import { typescriptSyntaxPlugins } from './babel-syntax.js';
import { XMLParser, XMLValidator, type X2jOptions } from 'fast-xml-parser';
import { observeOwnedProcessGroup } from './owned-process-group.ts';
import {
  spawnWindowsOwnedProcess,
  WindowsSpawnFailure,
  type WindowsJobEvidence,
  type WindowsOwnedGroup,
} from './windows-owned-process.ts';
import { isRecord as evidenceRecord } from '../src/contracts/forward-controller-values.ts';
import { isBooleanValue, isObjectValue, isStringValue } from '../src/contracts/predicate-primitives.js';
import { structuredJsonValue, type CanonicalJsonValue } from '../src/contracts/canonical-json-core.js';
import { sha256Hex as evidenceSha256, SHA256_HEX } from '../src/contracts/check-primitives.js';

export type MutationBodyEvent =
  | {
      schema: 'MutationBodyEvent/v1';
      test_file: string;
      kind: 'body';
      body_id: number;
      assertion_cause: boolean;
      assertion_source: 'bun-expect' | 'node-assert' | null;
      activation?: { mutant_id: string; hit_count: number };
    }
  | { schema: 'MutationBodyEvent/v1'; test_file: string; kind: 'hook'; hook: string; error_observed: true };

export type MutationJUnitCase = { test_file: string; name: string; outcome: 'passed' | 'skipped' | 'failed' | 'error' };

export type MutationPerTestCaptureReceipt = {
  mode: 'diagnostic-v2';
  file: 'per-test-coverage.json';
  bytes: number;
  sha256: string;
};

type CaseObserver = (testcase: MutationJUnitCase, classname: string, line: string) => void;

export type MutationEvidenceReceipt = Record<string, CanonicalJsonValue> & {
  junit_file: string;
  junit_sha256: string;
  junit_bytes: number;
  exit_code: number;
  stdout_capture: CapturedOutput;
  stderr_capture: CapturedOutput;
  per_test_capture?: MutationPerTestCaptureReceipt;
};

type ObservedExit = { observed: true; exitCode: number } | { observed: false };

export type TimedOutChild = Pick<Bun.Subprocess, 'pid' | 'exited' | 'signalCode' | 'kill' | 'unref'> & {
  nativeGroup?: WindowsOwnedGroup;
};

type OutputChild = Pick<Bun.ReadableSubprocess, 'stdout' | 'stderr'> & TimedOutChild;

type OutputReader = {
  read: () => Promise<{ done: true; value?: Uint8Array | undefined } | { done: false; value: Uint8Array }>;
  cancel: () => Promise<void>;
  releaseLock: () => void;
};

export type CapturedOutput = { bytes: number; sha256: string; retained_bytes: number; truncated: boolean };

export type ProcessCustody = {
  pid: number | null;
  scope: 'child' | 'owned-process-group';
  terminationObserved: boolean;
  processGroupTerminationObserved: boolean | null;
  unrefCalled: boolean;
  unrefError?: string | null;
  attempts: { signal: NodeJS.Signals; target: 'child' | 'process-group'; outcome: string; error?: string }[];
  native_job?: WindowsJobEvidence;
};

export type MutationProcessResult = {
  native_status_file?: string;
  native_status_error?: string | null;
  exitCode: number | null;
  signal: Bun.Subprocess['signalCode'];
  spawnError: string | null;
  timedOut: boolean;
  processCustody: ProcessCustody | null;
  output_capture?:
    | { complete: true; stdout: CapturedOutput; stderr: CapturedOutput }
    | { complete: false; errors?: { stream: 'stdout' | 'stderr'; codes: string[] }[] };
};

const parserOptions: X2jOptions = {
  ignoreAttributes: false,
  isArray: (name) => name === 'testcase' || name === 'testsuite',
  parseAttributeValue: false,
  processEntities: false,
};

const parser = new XMLParser(parserOptions);
const literalParser = new XMLParser({ ...parserOptions, trimValues: false });

function entries(value: unknown): unknown[] {
  return value === undefined ? [] : Array.isArray(value) ? value : [value];
}

function isCanonicalRecord(value: unknown): value is Record<string, CanonicalJsonValue> {
  if (!evidenceRecord(value)) return false;

  try {
    structuredJsonValue(value);

    return true;
  } catch {
    return false;
  }
}

function emptyTotals() {
  return { tests: 0, assertions: 0, failures: 0, errors: 0, skipped: 0, assertionFailures: 0, hookFailures: 0 };
}

function assertTestcaseBinding(testcase: Record<string, CanonicalJsonValue>, suiteFile: string): string {
  const name = testcase['@_name'];

  if (
    !isStringValue(name) ||
    name.length === 0 ||
    !isStringValue(testcase['@_file']) ||
    (process.platform === 'win32' ? testcase['@_file'].replaceAll('\\', '/') : testcase['@_file']) !== suiteFile
  )
    throw new Error('JUnit testcase name or source binding is invalid.');

  return name;
}

function countAssertionFailures(failures: unknown[]) {
  let count = 0;

  for (const failure of failures) {
    if (!evidenceRecord(failure) || failure['@_type'] !== 'AssertionError')
      throw new Error('JUnit failure is not proven to be a Bun assertion failure.');
    count += 1;
  }

  return count;
}

function failureHasBodyProof(
  testcase: Record<string, CanonicalJsonValue>,
  suiteFile: string,
  failures: unknown[],
  assertionFailures: number,
  assertionCount: number,
  bodyEvents: MutationBodyEvent[],
): boolean {
  if (failures.length !== 1 || assertionFailures !== 1 || !isStringValue(testcase['@_name'])) return false;
  const match = /^\[mutation-body:(\d+)\] /u.exec(testcase['@_name']);

  if (!match) return false;

  const matches = bodyEvents.filter(
    (event) => event.kind === 'body' && event.test_file === suiteFile && event.body_id === Number(match[1]),
  );

  if (matches.length !== 1 || matches[0]?.kind !== 'body' || !matches[0].assertion_cause) return false;

  return assertionCount > 0 || matches[0].assertion_source === 'node-assert';
}

type JUnitObservation = {
  observe: CaseObserver | undefined;
  mutation?: { hookFiles: Set<string>; bodyEvents: MutationBodyEvent[] };
};

function countTestcase(
  testcase: Record<string, CanonicalJsonValue>,
  suiteFile: string,
  { observe, mutation }: JUnitObservation,
) {
  const testcaseName = assertTestcaseBinding(testcase, suiteFile);
  const assertionText = testcase['@_assertions'];

  if (!isStringValue(assertionText) || !/^\d+$/u.test(assertionText))
    throw new Error('JUnit testcase assertion count is missing or invalid.');
  const failures = entries(testcase.failure);
  const errors = entries(testcase.error);
  const skipped = entries(testcase.skipped);

  if (failures.length + errors.length + skipped.length > 1) throw new Error('JUnit testcase has conflicting outcomes.');

  const bodyProven =
    mutation &&
    failureHasBodyProof(
      testcase,
      suiteFile,
      failures,
      countAssertionFailures(failures),
      Number(assertionText),
      mutation.bodyEvents,
    );

  const hookFailed =
    mutation &&
    ((failures.length > 0 && mutation.hookFiles.has(suiteFile)) ||
      mutation.bodyEvents.some((event) => event.kind === 'hook' && event.test_file === suiteFile));

  observe?.(
    {
      test_file: suiteFile,
      name: testcaseName,
      outcome: skipped.length ? 'skipped' : errors.length ? 'error' : failures.length ? 'failed' : 'passed',
    },
    isStringValue(testcase['@_classname']) ? testcase['@_classname'] : '',
    isStringValue(testcase['@_line']) ? testcase['@_line'] : '',
  );

  return {
    tests: 1,
    assertions: Number(assertionText),
    failures: failures.length,
    errors: errors.length,
    skipped: skipped.length,
    assertionFailures: bodyProven ? 1 : 0,
    hookFailures: hookFailed ? 1 : 0,
  };
}

function addTotals(
  totals: {
    tests: number;
    assertions: number;
    failures: number;
    errors: number;
    skipped: number;
    assertionFailures: number;
    hookFailures: number;
  },
  extra: typeof totals,
) {
  totals.tests += extra.tests;
  totals.assertions += extra.assertions;
  totals.failures += extra.failures;
  totals.errors += extra.errors;
  totals.skipped += extra.skipped;
  totals.assertionFailures += extra.assertionFailures;
  totals.hookFailures += extra.hookFailures;
}

function countTestcases(cases: unknown, suiteFile: string, observation: JUnitObservation) {
  const totals = emptyTotals();

  for (const testcase of entries(cases)) {
    if (!isCanonicalRecord(testcase)) throw new Error('JUnit testcase is not an object.');
    addTotals(totals, countTestcase(testcase, suiteFile, observation));
  }

  return totals;
}

function countNestedSuites(suites: unknown, suiteFile: string, observation: JUnitObservation) {
  const totals = emptyTotals();

  for (const nested of entries(suites)) {
    if (!isCanonicalRecord(nested)) throw new Error('Nested JUnit suite is malformed.');
    addTotals(totals, countSuite(nested, suiteFile, observation));
  }

  return totals;
}

function countSuite(
  suite: Record<string, CanonicalJsonValue>,
  suiteFile: string,
  observation: JUnitObservation,
): {
  tests: number;
  assertions: number;
  failures: number;
  errors: number;
  skipped: number;
  assertionFailures: number;
  hookFailures: number;
} {
  if (
    !isStringValue(suite['@_file']) ||
    (process.platform === 'win32' ? suite['@_file'].replaceAll('\\', '/') : suite['@_file']) !== suiteFile
  )
    throw new Error('JUnit nested suite is not bound to its selected source file.');
  const totals = countTestcases(suite.testcase, suiteFile, observation);
  addTotals(totals, countNestedSuites(suite.testsuite, suiteFile, observation));
  assertCounters(suite, totals);

  return totals;
}

function assertCounters(
  value: Record<string, CanonicalJsonValue>,
  totals: { tests: number; failures: number; errors: number; skipped: number },
) {
  for (const [name, expected] of Object.entries(totals)) {
    if (name === 'assertionFailures' || name === 'hookFailures') continue;
    const raw = value[`@_${name}`];

    if (raw === undefined && name === 'errors') continue;

    if (!isStringValue(raw) || !/^\d+$/u.test(raw) || Number(raw) !== expected)
      throw new Error(`JUnit ${name} counter does not match its testcases.`);
  }
}

function suiteRoots(document: Record<string, CanonicalJsonValue>) {
  if (!isCanonicalRecord(document)) throw new Error('JUnit root is malformed.');
  const direct = entries(document.testsuite);
  const roots = entries(document.testsuites);

  if (direct.length + roots.length !== 1) throw new Error('JUnit must contain one suite root.');
  let root: Record<string, CanonicalJsonValue>;
  let suites: Record<string, CanonicalJsonValue>[];

  if (direct.length === 1 && isCanonicalRecord(direct[0])) {
    root = direct[0];
    suites = [root];
  } else if (roots.length === 1 && isCanonicalRecord(roots[0])) {
    root = roots[0];
    const values = entries(root.testsuite);

    suites = [];

    for (const value of values) {
      if (!isCanonicalRecord(value)) throw new Error('JUnit child suite is malformed.');
      suites.push(value);
    }
  } else throw new Error('JUnit suite root is malformed.');

  if (!suites.length) throw new Error('JUnit report contains no test suites.');

  return { root, suites };
}

function assertSelectedTestFiles(
  suites: Record<string, CanonicalJsonValue>[],
  expectedTests: string[],
  allowIncompleteKilled = false,
) {
  const expected = new Set(expectedTests.map((file) => file.replaceAll('\\', '/').replace(/^\.\//u, '')));

  const boundSuites = suites.map((suite) => {
    if (!isCanonicalRecord(suite) || !isStringValue(suite['@_file']))
      throw new Error('JUnit test suite has no source file binding.');

    return { suite, suiteFile: suite['@_file'].replaceAll('\\', '/') };
  });

  const actual = boundSuites.map(({ suiteFile }) => suiteFile.replace(/^\.\//u, ''));

  if (
    expected.size !== expectedTests.length ||
    new Set(actual).size !== actual.length ||
    actual.some((file) => !expected.has(file))
  )
    throw new Error('JUnit suite files do not match the selected test files.');
  const complete = actual.length === expected.size;

  if (!complete && !allowIncompleteKilled) throw new Error('JUnit suite files do not match the selected test files.');

  return { complete, boundSuites };
}

function countTopLevelSuites(
  suites: ReturnType<typeof assertSelectedTestFiles>['boundSuites'],
  observation: JUnitObservation,
) {
  const totals = emptyTotals();

  for (const { suite, suiteFile } of suites) {
    addTotals(totals, countSuite(suite, suiteFile, observation));
  }

  return totals;
}

function outcomeFromJUnitTotals(
  totals: {
    tests: number;
    assertions: number;
    failures: number;
    errors: number;
    skipped: number;
    assertionFailures: number;
    hookFailures: number;
  },
  bodyEvents: MutationBodyEvent[],
) {
  if (totals.tests === 0) throw new Error('JUnit report contains no test cases.');

  if (totals.hookFailures > 0 || bodyEvents.some((event) => event.kind === 'hook')) return 'unproven';

  if (totals.errors > 0) return 'unproven';
  const bodyEventCount = bodyEvents.filter((event) => event.kind === 'body').length;

  if (totals.failures > 0) return failureOutcome(totals, bodyEventCount);

  if (bodyEventCount > 0) return 'unproven';

  if (totals.errors === 0 && totals.tests > totals.skipped) return 'passed';

  return 'unproven';
}

function failureOutcome(totals: { failures: number; assertionFailures: number }, bodyEventCount: number) {
  return totals.failures === totals.assertionFailures && bodyEventCount === totals.failures ? 'killed' : 'unproven';
}

function collectJUnitReport(
  document: Record<string, CanonicalJsonValue>,
  expectedTests: string[],
  observation: JUnitObservation,
  allowIncomplete = false,
) {
  const { root, suites } = suiteRoots(document);
  const selected = assertSelectedTestFiles(suites, expectedTests, allowIncomplete);
  const totals = countTopLevelSuites(selected.boundSuites, observation);

  if (root !== suites[0] || root['@_name'] === 'bun test') assertCounters(root, totals);

  return { totals, completeSelectedFiles: selected.complete };
}

function junitOutcomeFromDocument(
  document: Record<string, CanonicalJsonValue>,
  expectedTests: string[],
  unattributedHookFiles: string[] = [],
  bodyEvents: MutationBodyEvent[] = [],
  observe?: CaseObserver,
  allowIncompleteKilled = false,
) {
  const { totals, completeSelectedFiles } = collectJUnitReport(
    document,
    expectedTests,
    {
      observe,
      mutation: { hookFiles: new Set(unattributedHookFiles), bodyEvents },
    },
    allowIncompleteKilled,
  );

  const outcome = outcomeFromJUnitTotals(totals, bodyEvents);

  return { ...totals, outcome: !completeSelectedFiles && outcome !== 'killed' ? 'unproven' : outcome };
}

function bodyEventHeader(value: unknown, allowed: Set<string>): value is Record<string, CanonicalJsonValue> {
  return (
    evidenceRecord(value) &&
    value.schema === 'MutationBodyEvent/v1' &&
    isStringValue(value.test_file) &&
    allowed.has(value.test_file)
  );
}

function bodyAssertionEvent(
  value: Record<string, CanonicalJsonValue>,
): value is Extract<MutationBodyEvent, { kind: 'body' }> {
  const keys = Object.keys(value).sort();
  const legacyKeys = 'assertion_cause,assertion_source,body_id,kind,schema,test_file';
  const activationKeys = `activation,${legacyKeys}`;
  const hasActivation = keys.join(',') === activationKeys;
  const activation = value.activation;

  const validActivation =
    evidenceRecord(activation) &&
    Object.keys(activation).sort().join(',') === 'hit_count,mutant_id' &&
    isStringValue(activation.mutant_id) &&
    activation.mutant_id.length > 0 &&
    Number.isSafeInteger(activation.hit_count) &&
    Number(activation.hit_count) >= 0;

  return (
    (keys.join(',') === legacyKeys || hasActivation) &&
    value.kind === 'body' &&
    Number.isSafeInteger(value.body_id) &&
    Number(value.body_id) > 0 &&
    isBooleanValue(value.assertion_cause) &&
    (value.assertion_source === 'bun-expect' ||
      value.assertion_source === 'node-assert' ||
      value.assertion_source === null) &&
    (!hasActivation || validActivation)
  );
}

function bodyHookEvent(
  value: Record<string, CanonicalJsonValue>,
): value is Extract<MutationBodyEvent, { kind: 'hook' }> {
  const keys = Object.keys(value).sort();

  return (
    value.kind === 'hook' &&
    keys.join(',') === 'error_observed,hook,kind,schema,test_file' &&
    isStringValue(value.hook) &&
    ['beforeAll', 'beforeEach', 'afterAll', 'afterEach'].includes(value.hook) &&
    value.error_observed === true
  );
}

function parseBodyEventLine(line: string, allowed: Set<string>, ids: Set<string>): MutationBodyEvent {
  if (!line) throw new Error('Mutation body receipt has an empty event line.');
  const value: unknown = JSON.parse(line);

  if (!bodyEventHeader(value, allowed)) throw new Error('Mutation body receipt has an invalid test binding.');

  if (value.kind === 'body') {
    if (!bodyAssertionEvent(value)) throw new Error('Mutation body receipt has an invalid body event.');
    const event = value;
    const id = `${event.test_file}:${event.body_id}`;

    if (ids.has(id)) throw new Error('Mutation body receipt repeats a body ID.');
    ids.add(id);

    return event;
  }

  if (!bodyHookEvent(value)) throw new Error('Mutation body receipt has an invalid hook event.');

  return value;
}

export function parseMutationBodyEvents(bytes: Uint8Array, expectedTests: string[]): MutationBodyEvent[] {
  if (bytes.byteLength > 4 * 1024 * 1024) throw new Error('Mutation body receipts exceeded their size bound.');
  const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);

  if (!source) return [];
  const allowed = new Set(expectedTests.map((file) => file.replaceAll('\\', '/').replace(/^\.\//u, '')));
  const lines = source.split('\n');

  if (lines.at(-1) === '') lines.pop();
  const ids: Set<string> = new Set();

  return lines.map((line) => parseBodyEventLine(line, allowed, ids));
}

export function nativeMutationActivationHitCount(
  bodyEvents: MutationBodyEvent[],
  mutantId: string | null,
  requireNativeActivation = true,
) {
  if (!requireNativeActivation) return undefined;
  let hitCount: number | undefined;

  for (const event of bodyEvents) {
    if (event.kind !== 'body' || !event.activation) continue;

    if (mutantId === null) throw new Error('Baseline receipt contains a mutant activation observation.');

    if (event.activation.mutant_id !== mutantId)
      throw new Error('Runner body event contains a foreign mutant activation observation.');

    if (event.assertion_cause) hitCount = Math.max(hitCount ?? 0, event.activation.hit_count);
  }

  return hitCount;
}

function readJUnitDocument(xml: string, preserveWhitespace = false): Record<string, CanonicalJsonValue> {
  if (XMLValidator.validate(xml) !== true) throw new Error('JUnit XML is malformed.');
  const document: unknown = (preserveWhitespace ? literalParser : parser).parse(xml);

  if (!isCanonicalRecord(document)) throw new Error('JUnit root is malformed.');

  return document;
}

/** Read observed test outcomes using the same selected-file and counter checks as mutation. */
export function observeJUnitCases(
  xml: string,
  expectedTests: string[],
  observe: CaseObserver,
  preserveWhitespace = false,
) {
  return collectJUnitReport(readJUnitDocument(xml, preserveWhitespace), expectedTests, { observe }).totals;
}

export function junitOutcome(
  xml: string,
  expectedTests: string[],
  unattributedHookFiles: string[] = [],
  bodyEvents: MutationBodyEvent[] = [],
  observe?: CaseObserver,
  allowIncompleteKilled = false,
) {
  return junitOutcomeFromDocument(
    readJUnitDocument(xml),
    expectedTests,
    unattributedHookFiles,
    bodyEvents,
    observe,
    allowIncompleteKilled,
  );
}

function declarationModuleSpecifier(current: unknown): string | null {
  if (!evidenceRecord(current)) return null;
  const sourceNode = current.source;
  const declarations = ['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration'];

  if (!evidenceRecord(sourceNode) || !declarations.includes(String(current.type))) return null;

  return isStringValue(sourceNode.value) ? sourceNode.value : null;
}

function callModuleSpecifier(current: unknown): string | null {
  if (!evidenceRecord(current) || current.type !== 'CallExpression') return null;
  const callee = current.callee;
  const args = current.arguments;

  if (!evidenceRecord(callee) || !Array.isArray(args)) return null;

  if (callee.type !== 'Import' && !(callee.type === 'Identifier' && callee.name === 'require')) return null;

  return evidenceRecord(args[0]) && isStringValue(args[0].value) ? args[0].value : null;
}

function nodeModuleSpecifiers(current: Record<string, unknown>): string[] {
  return [declarationModuleSpecifier(current), callModuleSpecifier(current)].filter((specifier) => specifier !== null);
}

function unknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function collectModuleSpecifiers(tree: unknown): string[] {
  const pending = [tree];
  const specifiers = [];

  while (pending.length) {
    const current = pending.pop();

    if (!evidenceRecord(current)) continue;
    specifiers.push(...nodeModuleSpecifiers(current));

    for (const value of Object.values(current)) {
      if (unknownArray(value)) {
        for (const child of value) pending.push(child);
      } else if (evidenceRecord(value) && isStringValue(value.type)) pending.push(value);
    }
  }

  return specifiers;
}

function moduleSpecifiers(source: string, file: string): string[] {
  if (file.endsWith('.json')) {
    JSON.parse(source);

    return [];
  }

  const tree: unknown = parse(source, { sourceType: 'unambiguous', plugins: typescriptSyntaxPlugins(file) });

  return collectModuleSpecifiers(tree);
}

function resolveTestImport(importer: string, specifier: string, files: Set<string>): string | null {
  if (!specifier.startsWith('.')) return null;
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(importer), specifier));
  const candidates = [base, ...['.mjs', '.js', '.cjs', '.mts', '.ts', '.tsx', '.jsx'].map((ext) => base + ext)];

  for (const extension of ['.mjs', '.js', '.cjs', '.mts', '.ts', '.tsx', '.jsx'])
    candidates.push(path.posix.join(base, 'index' + extension));

  return candidates.find((file) => files.has(file)) ?? null;
}

export function testFilesWithLifecycleHooks(testFiles: string[], testInputs: Record<string, Buffer>): string[] {
  const inputFiles = new Set(Object.keys(testInputs).map((file) => file.replaceAll('\\', '/')));

  return testFiles.filter((testFile) => {
    const pending = [testFile];
    const visited = new Set();

    while (pending.length) {
      const file = pending.pop();

      if (!file || visited.has(file)) continue;
      visited.add(file);
      const bytes = testInputs[file];

      if (!bytes) return true;
      const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      let specifiers;

      try {
        specifiers = moduleSpecifiers(source, file);
      } catch {
        return true;
      }

      if (
        !file.startsWith('tests/') &&
        !file.endsWith('.json') &&
        /\b(?:beforeAll|beforeEach|afterAll|afterEach)\b/u.test(source)
      )
        return true;

      for (const specifier of specifiers) {
        const imported = resolveTestImport(file, specifier, inputFiles);

        if (imported) pending.push(imported);
      }
    }

    return false;
  });
}

export function confirmedRunnerOutcome(exitCode: number | null, outcome: string, activationHitCount?: number) {
  if (exitCode === 0 && outcome === 'passed') return 'passed';

  if (
    exitCode === 1 &&
    outcome === 'killed' &&
    (activationHitCount === undefined || (Number.isSafeInteger(activationHitCount) && activationHitCount > 0))
  )
    return 'killed';

  return 'unknown';
}

/** Canonical evidence identity contains only execution inputs, never ambient secrets. */

const canonicalEvidenceJson = (value: unknown) => JSON.stringify(value);

export const mutationToolInputs = [
  'stryker.config.ts',
  'tooling/mutation-gate.ts',
  'tooling/mutation-partitions.ts',
  'tooling/mutation-map.ts',
  'tooling/mutation-generation.ts',
  'tooling/mutation-batch-pilot.ts',
  'tooling/native-mutation-output.ts',
  'tooling/mutation-map-reporter.ts',
  'tooling/mutation-command-runner.ts',
  'tooling/mutation-evidence.ts',
  'tooling/owned-process-group.ts',
  'tooling/mutation-per-test-evidence.ts',
  'tooling/mutation-assertion-context.ts',
  'tooling/mutation-test-adapter.ts',
  'tooling/mutation-test-preload.ts',
  'tooling/mutation-cli-child.ts',
  'tooling/mutation-cli-child-preload.ts',
  'bin/bun.ts',
];

export function executionIdentityDigest(identity: Record<string, CanonicalJsonValue>) {
  return evidenceSha256(canonicalEvidenceJson(identity));
}

function matchesExecutionIdentity(actual: unknown, expected: Record<string, CanonicalJsonValue>, sandboxRoot: string) {
  if (!evidenceRecord(actual) || !isStringValue(actual.cwd) || actual.package_root !== actual.cwd) return false;
  const cwd = path.resolve(actual.cwd);
  const sandbox = path.resolve(sandboxRoot);
  const relative = path.relative(sandbox, cwd);

  if (relative.split(path.sep).length !== 1 || !path.basename(relative).startsWith('sandbox-')) return false;
  const actualIdentity = { ...actual };
  delete actualIdentity.cwd;
  delete actualIdentity.package_root;
  const expectedIdentity = { ...expected };
  delete expectedIdentity.cwd;
  delete expectedIdentity.package_root;

  return canonicalEvidenceJson(actualIdentity) === canonicalEvidenceJson(expectedIdentity);
}

export function mutationReceiptMatches(
  value: unknown,
  expected: {
    runId: string;
    partition: string;
    mutantId: string | null;
    tests: string[];
    bodyEventsFile: string;
    inputs: { source_fingerprint: string; test_fingerprint: string; tool_fingerprint: string };
    fingerprint: string;
    junitFile: string;
    stdoutFile: string;
    stderrFile: string;
    command: string[];
    sandboxRoot: string;
    executionIdentity: Record<string, CanonicalJsonValue>;
    testContext?: { root: string; inputs: { path: string; sha256: string }[] } | null;
    perTestCapture?: MutationPerTestCaptureReceipt;
  },
): value is MutationEvidenceReceipt {
  if (!isCanonicalRecord(value) || !isCanonicalRecord(value.execution_identity)) return false;
  const actualCapture = value.per_test_capture;

  const captureMatches =
    expected.perTestCapture === undefined
      ? !Object.hasOwn(value, 'per_test_capture')
      : evidenceRecord(actualCapture) &&
        Object.keys(actualCapture).length === 4 &&
        actualCapture.mode === 'diagnostic-v2' &&
        actualCapture.file === 'per-test-coverage.json' &&
        Number.isSafeInteger(actualCapture.bytes) &&
        Number(actualCapture.bytes) > 0 &&
        Number(actualCapture.bytes) <= 4 * 1024 * 1024 &&
        isStringValue(actualCapture.sha256) &&
        SHA256_HEX.test(actualCapture.sha256) &&
        canonicalEvidenceJson(actualCapture) === canonicalEvidenceJson(expected.perTestCapture);

  return [
    value.schema === 'MutationRunnerReceipt/v3',
    value.run_id === expected.runId,
    value.partition === expected.partition,
    value.active_mutant_id === expected.mutantId,
    Array.isArray(value.test_files) &&
      canonicalEvidenceJson(value.test_files) === canonicalEvidenceJson(expected.tests),
    value.input_fingerprint === expected.fingerprint,
    value.source_fingerprint === expected.inputs.source_fingerprint,
    value.test_fingerprint === expected.inputs.test_fingerprint,
    value.tool_fingerprint === expected.inputs.tool_fingerprint,
    executionIdentityDigest(value.execution_identity) === value.execution_identity_digest,
    value.execution_identity_after_digest === value.execution_identity_digest,
    matchesExecutionIdentity(value.execution_identity, expected.executionIdentity, expected.sandboxRoot),
    canonicalEvidenceJson(value.test_context ?? null) === canonicalEvidenceJson(expected.testContext ?? null),
    value.junit_file === expected.junitFile,
    value.body_events_file === expected.bodyEventsFile,
    isStringValue(value.body_events_sha256) && SHA256_HEX.test(value.body_events_sha256),
    Number.isSafeInteger(value.body_events_bytes) &&
      Number(value.body_events_bytes) >= 0 &&
      Number(value.body_events_bytes) <= 4 * 1024 * 1024,
    value.stdout_file === expected.stdoutFile,
    value.stderr_file === expected.stderrFile,
    validCapturedOutput(value.stdout_capture),
    validCapturedOutput(value.stderr_capture),
    captureMatches,
    canonicalEvidenceJson(value.command) === canonicalEvidenceJson(recordedMutationCommand(expected.command)),
    value.spawn_error === null,
    value.timed_out === false,
    value.signal === null,
    Number.isSafeInteger(value.exit_code),
    validObservedProcessCustody(value.process_custody),
    isStringValue(value.junit_sha256) && SHA256_HEX.test(value.junit_sha256),
    Number.isSafeInteger(value.junit_bytes) && Number(value.junit_bytes) > 0,
  ].every(Boolean);
}

export function validCapturedOutput(value: unknown): boolean {
  return (
    evidenceRecord(value) &&
    Number.isSafeInteger(value.bytes) &&
    Number(value.bytes) >= 0 &&
    Number.isSafeInteger(value.retained_bytes) &&
    value.retained_bytes === value.bytes &&
    value.truncated === false &&
    isStringValue(value.sha256) &&
    SHA256_HEX.test(value.sha256)
  );
}

function validObservedProcessCustody(value: unknown): boolean {
  return (
    evidenceRecord(value) &&
    Number.isSafeInteger(value.pid) &&
    Number(value.pid) > 0 &&
    value.terminationObserved === true &&
    value.unrefCalled === false &&
    Array.isArray(value.attempts) &&
    value.attempts.length === 0
  );
}

export function buildMutationTestCommand(executable: string, tests: string[], junitFile: string): string[] {
  return [
    executable,
    'test',
    ...tests,
    '--max-concurrency=1',
    '--bail=1',
    '--timeout',
    '5000',
    '--preload=./tooling/mutation-test-preload.ts',
    '--reporter=junit',
    `--reporter-outfile=${junitFile}`,
  ];
}

export function recordedMutationCommand(command: string[]): string[] {
  const reporterArgument = command.at(-1);

  if (!isStringValue(reporterArgument) || !reporterArgument.startsWith('--reporter-outfile='))
    throw new Error('Mutation command has no JUnit output argument.');

  return [
    ...command.slice(0, -1),
    `--reporter-outfile=<${reporterArgument.slice('--reporter-outfile='.length).split(/[\\/]/u).at(-1)}>`,
  ];
}

function childErrorCode(error: unknown): string {
  return error !== null && isObjectValue(error) && 'code' in error && isStringValue(error.code)
    ? error.code
    : 'runner-error';
}

async function observeExit(exited: Promise<number>, durationMs: number): Promise<ObservedExit> {
  let timer;

  try {
    const childExit: Promise<ObservedExit> = exited.then((exitCode) => ({ observed: true, exitCode }));

    const timeout: Promise<ObservedExit> = new Promise((resolve) => {
      timer = setTimeout(() => resolve({ observed: false }), durationMs);
    });

    return await Promise.race([childExit, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function waitForOwnedProcessGroup(pid: number | null, durationMs: number): Promise<boolean> {
  const deadline = Date.now() + durationMs;

  while (true) {
    const state = observeOwnedProcessGroup(pid);

    if (state !== 'present') return state === 'gone';
    const remaining = deadline - Date.now();

    if (remaining <= 0) return false;
    await new Promise((resolve) => setTimeout(resolve, Math.min(100, remaining)));
  }
}

function processCustodyScope(ownedProcessGroup: boolean, child?: TimedOutChild): 'child' | 'owned-process-group' {
  return (ownedProcessGroup && process.platform !== 'win32') || child?.nativeGroup ? 'owned-process-group' : 'child';
}

async function waitForChildGroup(child: TimedOutChild, waitMs: number): Promise<boolean> {
  if (child.nativeGroup) return child.nativeGroup.waitForEmpty(waitMs);

  return waitForOwnedProcessGroup(Number.isSafeInteger(child.pid) ? child.pid : null, waitMs);
}

/** Internal completion seam; native group ownership remains with the caller. */
export async function observeCompletedOwnedGroup(input: {
  graceMs: number;
  now: () => number;
  waitForGroup: (waitMs: number) => Promise<boolean>;
  waitForOutput: (waitMs: number) => Promise<void>;
  cleanup: (remainingGraceMs: number) => Promise<MutationProcessResult>;
}): Promise<{ closedBeforeSignal: boolean; spawnError: string | null; cleanup?: MutationProcessResult }> {
  const deadline = input.now() + input.graceMs;
  const remaining = () => Math.max(0, deadline - input.now());

  const failed = async () => ({
    closedBeforeSignal: false,
    spawnError: 'process-group-termination-unobserved',
    cleanup: await input.cleanup(remaining()),
  });

  let initial: boolean;

  try {
    initial = await input.waitForGroup(0);
  } catch {
    await input.waitForOutput(Math.min(500, remaining()));

    return failed();
  }

  await input.waitForOutput(Math.min(500, remaining()));

  if (initial) return { closedBeforeSignal: true, spawnError: null };

  try {
    if (await input.waitForGroup(remaining())) return { closedBeforeSignal: true, spawnError: null };
  } catch {
    return failed();
  }

  return failed();
}

function closeNativeGroupIfSettled(child: TimedOutChild, result: MutationProcessResult): MutationProcessResult {
  if (!child.nativeGroup) return result;
  const native_job = child.nativeGroup.evidence();

  if (!result.processCustody) return result;
  const processCustody: ProcessCustody = { ...result.processCustody, native_job };

  if (result.processCustody.terminationObserved && result.processCustody.processGroupTerminationObserved === true) {
    try {
      child.nativeGroup.closeIfSettled();
    } catch {
      return { ...result, spawnError: result.spawnError ?? 'windows-job-close-failed', processCustody };
    }
  } else {
    try {
      child.unref();
    } catch (error) {
      return {
        ...result,
        processCustody: { ...processCustody, unrefCalled: false, unrefError: childErrorCode(error) },
      };
    }
  }

  return { ...result, processCustody };
}

function assertObservableChildExit(child: TimedOutChild) {
  if (typeof child.exited?.then !== 'function') throw new Error('Timed-out child has no observable exit promise.');
}

function sendTimeoutSignal(
  child: TimedOutChild,
  signal: NodeJS.Signals,
  ownedProcessGroup: boolean,
): ProcessCustody['attempts'][number] {
  const pid = Number.isSafeInteger(child.pid) ? child.pid : null;

  const target: 'child' | 'process-group' = child.nativeGroup
    ? 'process-group'
    : ownedProcessGroup && process.platform !== 'win32' && pid !== null
      ? 'process-group'
      : 'child';

  try {
    if (child.nativeGroup) return child.nativeGroup.signal(signal);

    if (target === 'process-group') {
      if (pid === null) throw new Error('Mutation process group has no safe process ID.');
      process.kill(-pid, signal);
    } else child.kill(signal);

    return { signal, target, outcome: 'sent' };
  } catch (error) {
    return { signal, target, outcome: 'failed', error: childErrorCode(error) };
  }
}

async function signalAndObserveTimeout(
  child: TimedOutChild,
  signal: NodeJS.Signals,
  waitMs: number,
  ownedProcessGroup: boolean,
): Promise<{ observed: ObservedExit; processGroupGone: boolean; attempt: ProcessCustody['attempts'][number] }> {
  const pid = Number.isSafeInteger(child.pid) ? child.pid : null;

  const target =
    child.nativeGroup || (ownedProcessGroup && process.platform !== 'win32' && pid !== null)
      ? 'process-group'
      : 'child';

  const deadline = Date.now() + waitMs;
  const attempt = sendTimeoutSignal(child, signal, ownedProcessGroup);
  const processGroupGone = target === 'process-group' ? await waitForChildGroup(child, waitMs) : false;
  const exitWaitMs = child.nativeGroup ? Math.max(0, deadline - Date.now()) : target === 'process-group' ? 0 : waitMs;
  const observed = await observeExit(child.exited, exitWaitMs);

  return { observed, processGroupGone, attempt };
}

async function escalateTimedOutChild(
  child: TimedOutChild,
  terminationGraceMs: number,
  forceWaitMs: number,
  ownedProcessGroup: boolean,
): Promise<{ observed: ObservedExit; processGroupGone: boolean; attempts: ProcessCustody['attempts'] }> {
  const attempts = [];
  let observed = await observeExit(child.exited, 0);
  let processGroupGone = false;
  const groupCleanup = (ownedProcessGroup && process.platform !== 'win32') || Boolean(child.nativeGroup);

  const signals: readonly (readonly [NodeJS.Signals, number])[] = [
    ['SIGTERM', terminationGraceMs],
    ['SIGKILL', forceWaitMs],
  ];

  for (const [signal, waitMs] of signals) {
    if (observed.observed && !groupCleanup) break;
    const result = await signalAndObserveTimeout(child, signal, waitMs, ownedProcessGroup);
    attempts.push(result.attempt);
    observed = result.observed;
    processGroupGone = result.processGroupGone;

    if (processGroupGone) break;
  }

  return { observed, processGroupGone, attempts };
}

function observedTimedOutResult(
  child: TimedOutChild,
  pid: number | null,
  scope: 'child' | 'owned-process-group',
  settled: Awaited<ReturnType<typeof escalateTimedOutChild>>,
): MutationProcessResult {
  return {
    exitCode: settled.observed.observed ? settled.observed.exitCode : null,
    signal: child.signalCode ?? null,
    spawnError: null,
    timedOut: true,
    processCustody: {
      pid,
      scope,
      terminationObserved: settled.observed.observed,
      processGroupTerminationObserved: scope === 'owned-process-group' ? settled.processGroupGone : null,
      unrefCalled: false,
      attempts: settled.attempts,
    },
  };
}

function unobservedTimedOutResult(
  child: TimedOutChild,
  pid: number | null,
  scope: 'child' | 'owned-process-group',
  settled: Awaited<ReturnType<typeof escalateTimedOutChild>>,
): MutationProcessResult {
  let unrefCalled = false;
  let unrefError = null;

  try {
    child.unref();
    unrefCalled = true;
  } catch (error) {
    unrefError = childErrorCode(error);
  }

  return {
    exitCode: null,
    signal: null,
    spawnError: scope === 'owned-process-group' ? 'process-group-termination-unobserved' : 'termination-unobserved',
    timedOut: true,
    processCustody: {
      pid,
      scope,
      terminationObserved: settled.observed.observed,
      processGroupTerminationObserved: scope === 'owned-process-group' ? false : null,
      unrefCalled,
      unrefError,
      attempts: settled.attempts,
    },
  };
}

async function makeTimedOutChildResult(
  child: TimedOutChild,
  settled: Awaited<ReturnType<typeof escalateTimedOutChild>>,
  ownedProcessGroup: boolean,
): Promise<MutationProcessResult> {
  const pid = Number.isSafeInteger(child.pid) ? child.pid : null;
  const scope = processCustodyScope(ownedProcessGroup, child);

  const result =
    settled.processGroupGone || (settled.observed.observed && scope === 'child')
      ? observedTimedOutResult(child, pid, scope, settled)
      : unobservedTimedOutResult(child, pid, scope, settled);

  return closeNativeGroupIfSettled(child, result);
}

export async function settleTimedOutChild(
  child: TimedOutChild,
  terminationGraceMs: number,
  forceWaitMs: number,
  ownedProcessGroup: boolean = false,
): Promise<MutationProcessResult> {
  assertObservableChildExit(child);
  const settled = await escalateTimedOutChild(child, terminationGraceMs, forceWaitMs, ownedProcessGroup);

  return makeTimedOutChildResult(child, settled, ownedProcessGroup);
}

/** Upper bound on the time our own capture-file I/O may add to the output drain window. */
const OUTPUT_LOCAL_IO_ALLOWANCE_MS = 3_000;

function localIoMeter() {
  let spent = 0;
  let since: number | null = null;

  return {
    spentMs: () => spent + (since === null ? 0 : Date.now() - since),
    async track<T>(operation: Promise<T>): Promise<T> {
      since = Date.now();

      try {
        return await operation;
      } finally {
        spent += Date.now() - since;
        since = null;
      }
    },
  };
}

type LocalIoMeter = ReturnType<typeof localIoMeter>;

/**
 * The drain window detects an output pipe that stays open after the child. Opening, writing and syncing the capture
 * files is local work, so a slow disk extends the window instead of turning a drained stream into a lost capture.
 */
async function awaitCapturedOutput<T>(results: Promise<T>, meters: readonly LocalIoMeter[], waitMs: number) {
  const startedAt = Date.now();
  const baseline = meters.map((meter) => meter.spentMs());
  const completed = results.then((value) => ({ complete: true as const, results: value }));

  for (;;) {
    const localIoMs = Math.max(...meters.map((meter, index) => meter.spentMs() - baseline[index]!));
    const remaining = waitMs + Math.min(OUTPUT_LOCAL_IO_ALLOWANCE_MS, localIoMs) - (Date.now() - startedAt);
    let timer: ReturnType<typeof setTimeout> | undefined;

    const observation = await Promise.race([
      completed,
      new Promise<{ complete: false }>((resolve) => {
        timer = setTimeout(() => resolve({ complete: false }), Math.max(0, remaining));
      }),
    ]).finally(() => clearTimeout(timer));

    if (observation.complete || remaining <= 0) return observation;
  }
}

function captureMutationOutput(stream: ReadableStream<Uint8Array>, file: string, limit: number = 4 * 1024 * 1024) {
  const reader = stream.getReader();
  const localIo = localIoMeter();

  return { cancel: () => reader.cancel(), localIo, result: consumeOutput(reader, file, limit, localIo) };
}

async function consumeOutput(
  reader: OutputReader,
  file: string,
  limit: number,
  localIo: LocalIoMeter,
): Promise<CapturedOutput> {
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  const hash = createHash('sha256');
  let bytes = 0;
  let retained = 0;
  const failures: unknown[] = [];

  try {
    handle = file ? await localIo.track(open(file, 'wx', 0o600)) : null;

    while (true) {
      const { done, value } = await reader.read();

      if (done) break;
      bytes += value.byteLength;
      hash.update(value);
      const length = Math.min(value.byteLength, Math.max(0, limit - retained));

      if (length && handle) await localIo.track(handle.writeFile(value.subarray(0, length)));
      retained += length;
    }
  } catch (error) {
    failures.push(error);

    try {
      await reader.cancel();
    } catch (cancellation) {
      failures.push(cancellation);
    }
  }

  try {
    reader.releaseLock();
  } catch (error) {
    failures.push(error);
  }

  if (handle) {
    for (const operation of ['sync', 'close'] as const) {
      try {
        await localIo.track(handle[operation]());
      } catch (error) {
        failures.push(error);
      }
    }
  }

  if (failures.length === 1) throw failures[0];

  if (failures.length > 1) throw new AggregateError(failures, 'Mutation output capture and cleanup failed');

  return { bytes, sha256: hash.digest('hex'), retained_bytes: retained, truncated: retained !== bytes };
}

export async function executeMutationCommand(
  command: string[],
  cwd: string,
  timeoutMs: number,
  limits: {
    terminationGraceMs?: number;
    forceWaitMs?: number;
    stdoutFile?: string;
    stderrFile?: string;
    outputByteLimit?: number;
    env?: NodeJS.ProcessEnv;
    ownedProcessGroup?: boolean;
    nativeStatusFile?: string;
  } = {},
): Promise<MutationProcessResult> {
  if (!command.length || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1)
    return { exitCode: null, signal: null, spawnError: 'invalid-command', timedOut: false, processCustody: null };

  if (process.platform === 'win32' && limits.ownedProcessGroup === true && limits.nativeStatusFile !== undefined)
    return {
      exitCode: null,
      signal: null,
      spawnError: 'windows-native-status-unsupported',
      timedOut: false,
      processCustody: null,
      native_status_file: limits.nativeStatusFile,
      native_status_error: 'windows-native-status-unsupported',
    };
  let child;
  let nativeFd: number | undefined;

  try {
    if (limits.nativeStatusFile !== undefined) nativeFd = openSync(limits.nativeStatusFile, 'wx', 0o600);
    const spawnLimits = { ...limits };

    if (nativeFd !== undefined) Object.assign(spawnLimits, { nativeStatusFd: nativeFd });
    child = await spawnMutationChild(command, cwd, spawnLimits);
  } catch (error) {
    let nativeCloseError: string | null = null;

    if (nativeFd !== undefined) {
      try {
        closeSync(nativeFd);
      } catch (closeError) {
        nativeCloseError = childErrorCode(closeError);
      }
    }

    const spawnFailure = error instanceof WindowsSpawnFailure ? error : null;

    const failureResult: MutationProcessResult = {
      exitCode: null,
      signal: null,
      spawnError: spawnFailure ? 'windows-native-spawn-failed' : childErrorCode(error),
      timedOut: false,
      processCustody: spawnFailure ? { ...spawnFailure.custody, native_job: spawnFailure.custody.native_job } : null,
    };

    if (limits.nativeStatusFile !== undefined)
      Object.assign(failureResult, {
        native_status_file: limits.nativeStatusFile,
        native_status_error: nativeCloseError,
      });

    return failureResult;
  }

  let nativeCloseError: string | null = null;

  if (nativeFd !== undefined) {
    try {
      closeSync(nativeFd);
    } catch (error) {
      nativeCloseError = childErrorCode(error);
    }
  }

  const result = await observeMutationProcess(child, timeoutMs, limits);

  return limits.nativeStatusFile === undefined
    ? result
    : {
        ...result,
        native_status_file: limits.nativeStatusFile,
        native_status_error: nativeCloseError,
      };
}

async function spawnMutationChild(
  command: string[],
  cwd: string,
  limits: { env?: NodeJS.ProcessEnv; ownedProcessGroup?: boolean; nativeStatusFd?: number; forceWaitMs?: number },
): Promise<OutputChild> {
  if (process.platform === 'win32' && limits.ownedProcessGroup === true) {
    if (limits.nativeStatusFd !== undefined) throw new Error('windows-native-status-fd-unsupported');

    return spawnWindowsOwnedProcess(command, cwd, limits.env ?? process.env, limits.forceWaitMs ?? 1_000);
  }

  const stdio: ['ignore', 'pipe', 'pipe', number] | undefined =
    limits.nativeStatusFd === undefined ? undefined : ['ignore', 'pipe', 'pipe', limits.nativeStatusFd];

  const spawnOptions = {
    cmd: command,
    cwd,
    env: limits.env ?? process.env,
    stdin: 'ignore' as const,
    stdout: 'pipe' as const,
    stderr: 'pipe' as const,
  };

  if (stdio) Object.assign(spawnOptions, { stdio });
  Object.assign(spawnOptions, { detached: limits.ownedProcessGroup ?? false });

  return Bun.spawn(spawnOptions);
}

async function observeMutationProcess(
  child: OutputChild,
  timeoutMs: number,
  limits: {
    terminationGraceMs?: number;
    forceWaitMs?: number;
    stdoutFile?: string;
    stderrFile?: string;
    outputByteLimit?: number;
    env?: NodeJS.ProcessEnv;
    ownedProcessGroup?: boolean;
  },
): Promise<MutationProcessResult> {
  const ownedProcessGroup = limits.ownedProcessGroup === true;
  const outputLimit = limits.outputByteLimit ?? 4 * 1024 * 1024;
  const stdout = captureMutationOutput(child.stdout, limits.stdoutFile ?? '', outputLimit);
  const stderr = captureMutationOutput(child.stderr, limits.stderrFile ?? '', outputLimit);
  const outputResults = Promise.allSettled([stdout.result, stderr.result]);

  let outputObservation:
    | Promise<{ complete: false } | { complete: true; results: Awaited<typeof outputResults> }>
    | undefined;

  const observeOutput = (waitMs: number) =>
    awaitCapturedOutput(outputResults, [stdout.localIo, stderr.localIo], waitMs);

  let result: MutationProcessResult;

  try {
    const initial = await observeExit(child.exited, timeoutMs);

    if (initial.observed) {
      const group = ownedProcessGroup
        ? await observeCompletedOwnedGroup({
            graceMs: limits.terminationGraceMs ?? 1_000,
            now: Date.now,
            waitForGroup: (waitMs) => waitForChildGroup(child, waitMs),
            waitForOutput: async (waitMs) => {
              outputObservation = observeOutput(waitMs);
              await outputObservation;
            },
            cleanup: (remainingGraceMs) =>
              settleTimedOutChild(child, remainingGraceMs, limits.forceWaitMs ?? 1_000, true),
          })
        : null;

      const processGroupTerminationObserved = group ? group.closedBeforeSignal : null;
      result = {
        exitCode: initial.exitCode,
        signal: child.signalCode,
        spawnError: group?.spawnError ?? null,
        timedOut: false,
        processCustody: {
          pid: child.pid,
          scope: processCustodyScope(ownedProcessGroup, child),
          terminationObserved: true,
          processGroupTerminationObserved,
          unrefCalled: false,
          attempts: [],
        },
      };

      if (group?.cleanup) {
        // Settlement does not turn the unexpected group into a clean completion
        // or change the already observed leader exit into a timeout.
        result = { ...result, processCustody: group.cleanup.processCustody };
      }
    } else {
      result = await settleTimedOutChild(
        child,
        limits.terminationGraceMs ?? 1_000,
        limits.forceWaitMs ?? 1_000,
        ownedProcessGroup,
      );
    }

    result = closeNativeGroupIfSettled(child, result);
  } catch (error) {
    if (!child.nativeGroup) throw error;
    const attempts: ProcessCustody['attempts'] = [];
    attempts.push(sendTimeoutSignal(child, 'SIGKILL', true));

    const processGroupTerminationObserved = await child.nativeGroup
      .waitForEmpty(limits.forceWaitMs ?? 1_000)
      .catch(() => false);

    const directExit = await observeExit(child.exited, 0).catch(() => ({ observed: false as const }));
    const native_job = child.nativeGroup.evidence();

    if (directExit.observed && processGroupTerminationObserved) {
      try {
        child.nativeGroup.closeIfSettled();
      } catch {}
    }

    let unrefCalled = false;
    let unrefError: string | null = null;

    try {
      child.unref();
      unrefCalled = true;
    } catch (unrefFailure) {
      unrefError = childErrorCode(unrefFailure);
    }

    const captureDeadline = Date.now() + 500;
    let cancelTimer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled([
        Promise.resolve().then(() => stdout.cancel()),
        Promise.resolve().then(() => stderr.cancel()),
      ]),
      new Promise<void>((resolve) => {
        cancelTimer = setTimeout(resolve, 500);
      }),
    ]).finally(() => clearTimeout(cancelTimer));
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      outputResults,
      new Promise<void>((resolve) => {
        settleTimer = setTimeout(resolve, Math.max(0, captureDeadline - Date.now()));
      }),
    ]).finally(() => clearTimeout(settleTimer));

    return {
      exitCode: directExit.observed ? directExit.exitCode : null,
      signal: child.signalCode ?? null,
      spawnError: 'windows-job-observation-failed',
      timedOut: false,
      processCustody: {
        pid: Number.isSafeInteger(child.pid) ? child.pid : null,
        scope: 'owned-process-group',
        terminationObserved: directExit.observed,
        processGroupTerminationObserved,
        unrefCalled,
        unrefError,
        attempts,
        native_job,
      },
      output_capture: { complete: false },
    };
  }

  let settled = await (outputObservation ?? observeOutput(500));

  if (!settled.complete && outputObservation) {
    settled = await Promise.race([
      outputResults.then((results) => ({ complete: true as const, results })),
      Promise.resolve({ complete: false as const }),
    ]);
  }

  if (!settled.complete) {
    stdout.cancel().catch(() => {
      /* best-effort stream cancel on timeout; capture is already marked incomplete */
    });
    stderr.cancel().catch(() => {
      /* best-effort stream cancel on timeout; capture is already marked incomplete */
    });

    return {
      ...result,
      spawnError: result.spawnError ?? 'output-capture-incomplete',
      output_capture: { complete: false },
    };
  }

  const [out, err] = settled.results;

  if (out.status === 'rejected' || err.status === 'rejected')
    return {
      ...result,
      spawnError: result.spawnError ?? 'output-capture-failed',
      output_capture: {
        complete: false,
        errors: settled.results.flatMap((capture, index) =>
          capture.status === 'rejected'
            ? [
                {
                  stream: index === 0 ? 'stdout' : 'stderr',
                  codes: (capture.reason instanceof AggregateError ? capture.reason.errors : [capture.reason]).map(
                    childErrorCode,
                  ),
                },
              ]
            : [],
        ),
      },
    };

  return { ...result, output_capture: { complete: true, stdout: out.value, stderr: err.value } };
}

async function hashExecutable(
  handle: import('node:fs/promises').FileHandle,
  expected: import('node:fs').BigIntStats,
): Promise<string> {
  const hash = createHash('sha256');
  const buffer = Buffer.alloc(1024 * 1024);
  let position = 0;

  while (position < Number(expected.size)) {
    const { bytesRead } = await handle.read(
      buffer,
      0,
      Math.min(buffer.length, Number(expected.size) - position),
      position,
    );

    if (!bytesRead) throw new Error('Pinned Bun executable ended while hashing.');
    hash.update(buffer.subarray(0, bytesRead));
    position += bytesRead;
  }

  return hash.digest('hex');
}

export async function collectExecutionIdentity(input: {
  executable: string;
  cwd: string;
  packageRoot: string;
  sandboxRoot: string;
  command: string[];
  tests: string[];
  sourceFingerprint: string;
  testFingerprint: string;
  toolFingerprint: string;
  bunVersion: string;
  platform: string;
  arch: string;
}) {
  const executablePath = await realpath(input.executable);
  const beforeInfo = await stat(executablePath, { bigint: true });

  if (!beforeInfo.isFile()) throw new Error('Pinned Bun executable is not a regular file.');
  const handle = await open(executablePath, constants.O_RDONLY | constants.O_NONBLOCK);
  const executableInfo = await handle.stat({ bigint: true });

  if (executableInfo.dev !== beforeInfo.dev || executableInfo.ino !== beforeInfo.ino || !executableInfo.isFile()) {
    await handle.close();
    throw new Error('Pinned Bun executable changed while opening.');
  }

  let executableSha256;

  try {
    executableSha256 = await hashExecutable(handle, executableInfo);
  } finally {
    await handle.close();
  }

  const currentInfo = await stat(executablePath, { bigint: true });

  if (
    currentInfo.dev !== executableInfo.dev ||
    currentInfo.ino !== executableInfo.ino ||
    currentInfo.size !== executableInfo.size ||
    currentInfo.mtimeNs !== executableInfo.mtimeNs ||
    currentInfo.ctimeNs !== executableInfo.ctimeNs
  )
    throw new Error('Pinned Bun executable changed while hashing.');

  return {
    schema: 'MutationExecutionIdentity/v2',
    bun_executable: executablePath,
    bun_executable_sha256: executableSha256,
    bun_executable_file: {
      device: executableInfo.dev.toString(),
      inode: executableInfo.ino.toString(),
      size: executableInfo.size.toString(),
      modified_ns: executableInfo.mtimeNs.toString(),
      changed_ns: executableInfo.ctimeNs.toString(),
    },
    bun_version: input.bunVersion,
    platform: input.platform,
    arch: input.arch,
    cwd: path.resolve(input.cwd),
    package_root: path.resolve(input.packageRoot),
    sandbox_root: path.resolve(input.sandboxRoot),
    command: input.command,
    test_files: input.tests,
    source_fingerprint: input.sourceFingerprint,
    test_fingerprint: input.testFingerprint,
    tool_fingerprint: input.toolFingerprint,
  };
}

/** Parent projection only; the byte observation needs fresh full hashes at both validation boundaries. */
export function executionIdentityForInvocation(
  observation: Awaited<ReturnType<typeof collectExecutionIdentity>>,
  command: readonly string[],
  tests: readonly string[],
) {
  return {
    ...observation,
    bun_executable_file: { ...observation.bun_executable_file },
    command: [...command],
    test_files: [...tests],
  };
}
