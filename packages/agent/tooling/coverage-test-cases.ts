import { createHash } from 'node:crypto';
import path from 'node:path';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import type { CoverageInputs, InputDigest } from './bun-coverage-evidence.ts';
import { coverageTestMarkerPrefix } from './captured-module-contents.ts';
import { observedCoverageProducerExit } from './coverage-run-outcome.ts';
import type { MutationJUnitCase } from './mutation-evidence.ts';
import type { CoverageProducerOutcome } from './run-bun-coverage.ts';
import type { TestRegistrationSite } from './test-function-audit.ts';
import { isNumberValue, isStringValue } from '../src/contracts/predicate-primitives.js';

type CaseLocation = Omit<TestRegistrationSite, 'title_start' | 'title_end'> & { id: number };

export type TestCasePlan = InputDigest & { sites: Array<TestRegistrationSite & { id: number }> };

export type CoverageTestCasePlan = Readonly<Record<string, TestCasePlan>>;

export type CoverageTestCases = {
  manifest_sha256: string;
  junit: InputDigest[];
  files: Array<InputDigest & { sites: CaseLocation[] }>;
  cases: Array<MutationJUnitCase & { site: number | null }>;
};

type CoverageTestCaseReport = { path: string; bytes: Uint8Array; tests: string[] };

const xmlTitleEntities = new Map([
  ['&amp;', '&'],
  ['&apos;', "'"],
  ['&gt;', '>'],
  ['&lt;', '<'],
  ['&quot;', '"'],
]);

export function junitTitle(value: string): string {
  return value.replace(/&(?:amp|apos|gt|lt|quot);/gu, (entity) => xmlTitleEntities.get(entity) ?? entity);
}

export async function prepareCoverageTestCases(inputs: CoverageInputs): Promise<CoverageTestCasePlan> {
  const { testRegistrationSites } = await import('./test-function-audit.ts');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const hashes = new Map(inputs.test_inputs.map((file) => [file.path, file.sha256]));
  let nextId = 1;

  return Object.fromEntries(
    inputs.tests.map((file) => {
      const bytes = inputs.input_bytes[file];
      const sha256 = hashes.get(file);

      if (!bytes || !sha256) throw new Error('Selected test is absent from the captured input: ' + file);
      const sites: TestCasePlan['sites'] = [];
      let titleEnd = 0;

      for (const site of testRegistrationSites(decoder.decode(bytes), file).sort(
        (a, b) => a.title_start - b.title_start,
      )) {
        // A registration inside another registration's title cannot be tagged by this pass.
        if (site.title_start < titleEnd) continue;
        sites.push({ ...site, id: nextId++ });
        titleEnd = site.title_end;
      }

      return [file, { path: file, sha256, sites }];
    }),
  );
}

export async function captureCoverageTestCases(input: {
  runId: string;
  manifestSha256: string;
  plan: CoverageTestCasePlan;
  outcomes: readonly CoverageProducerOutcome[];
  readReport(shardId: string): CoverageTestCaseReport;
}): Promise<CoverageTestCases | undefined> {
  const { runId, manifestSha256, plan, outcomes } = input;
  const reports: Array<CoverageTestCaseReport & { status: 0 | 1 }> = [];
  const observedFiles = new Map<string, TestCasePlan>();

  for (const outcome of outcomes) {
    const status = observedCoverageProducerExit(outcome);

    if (status !== 0 && status !== 1) continue;
    const report = input.readReport(outcome.shard_id);

    for (const test of report.tests) {
      const file = plan[test];

      if (!Object.hasOwn(plan, test) || file?.path !== test || observedFiles.has(test))
        throw new Error('JUnit report does not bind to a unique captured test file: ' + test);
      observedFiles.set(test, file);
    }

    reports.push({ ...report, status });
  }

  if (!reports.length) return undefined;
  const { observeJUnitCases } = await import('./mutation-evidence.ts');

  const files = [...observedFiles.values()].map(({ sites, ...file }) => ({
    ...file,
    sites: sites.map(({ id, start, end, line, column }) => ({ id, start, end, line, column })),
  }));

  const sites = coverageCaseSites(files);
  const cases: CoverageTestCases['cases'] = [];

  const junit = reports.map(({ path, bytes, tests, status }) => {
    const { cases: observed, failed } = observeLabelledJUnit(bytes, tests, runId, sites, observeJUnitCases);

    if (failed !== (status === 1)) throw new Error('JUnit failures do not agree with the captured producer exit.');
    cases.push(...observed);

    return { path, sha256: createHash('sha256').update(bytes).digest('hex') };
  });

  return { manifest_sha256: manifestSha256, junit, files, cases };
}

export function coverageCaseSites(files: readonly CoverageTestCases['files'][number][]) {
  return new Map(files.flatMap((file) => file.sites.map((site) => [site.id, file.path] as const)));
}

export function observeLabelledJUnit(
  bytes: Uint8Array,
  tests: string[],
  runId: string,
  sites: ReadonlyMap<number, string>,
  observe: typeof import('./mutation-evidence.ts').observeJUnitCases,
) {
  const cases: CoverageTestCases['cases'] = [];
  const prefix = coverageTestMarkerPrefix(runId);

  const outcome = observe(new TextDecoder('utf-8', { fatal: true }).decode(bytes), tests, (row) => {
    if (!row.name.startsWith(prefix)) {
      cases.push({ ...row, name: junitTitle(row.name), site: null });

      return;
    }

    const end = row.name.indexOf('] ', prefix.length);
    const id = end < 0 ? '' : row.name.slice(prefix.length, end);
    const site = Number(id);

    if (!/^[1-9][0-9]*$/u.test(id) || sites.get(site) !== row.test_file)
      throw new Error('JUnit test case marker does not bind to its captured file.');
    cases.push({ ...row, site, name: junitTitle(row.name.slice(end + 2)) });
  });

  return { cases, failed: outcome.failures + outcome.errors > 0 };
}

function sha256(value: unknown): value is string {
  return isStringValue(value) && /^[0-9a-f]{64}$/u.test(value);
}

function relativePath(value: unknown): value is string {
  return isStringValue(value) && path.posix.normalize(value) === value && !/^[/.]|[\\:\0]/u.test(value);
}

function digest(value: unknown): value is InputDigest & Record<string, unknown> {
  return isRecord(value) && relativePath(value.path) && sha256(value.sha256);
}

function natural(value: unknown): value is number {
  return isNumberValue(value) && Number.isSafeInteger(value) && value >= 0;
}

function unknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function mutationOutcome(value: unknown): value is MutationJUnitCase['outcome'] {
  return value === 'passed' || value === 'skipped' || value === 'failed' || value === 'error';
}

function caseSite(value: unknown, testFile: string, sites: ReadonlyMap<number, string>): value is number | null {
  return value === null || (natural(value) && sites.get(value) === testFile);
}

function location(value: unknown): value is CaseLocation {
  return (
    isRecord(value) &&
    natural(value.id) &&
    value.id > 0 &&
    natural(value.start) &&
    natural(value.end) &&
    value.end > value.start &&
    natural(value.line) &&
    value.line > 0 &&
    natural(value.column) &&
    value.column > 0
  );
}

/** Project the retained results without reopening JUnit or rescanning test Source. */
export function readCoverageTestCases(
  value: unknown,
  runId: string,
  report?: {
    manifest_sha256: unknown;
    tests: unknown;
  },
): CoverageTestCases | undefined {
  if (value === undefined) return undefined;

  if (
    !/^[A-Za-z0-9_-]+$/u.test(runId) ||
    !isRecord(value) ||
    !sha256(value.manifest_sha256) ||
    !unknownArray(value.junit) ||
    !value.junit.length ||
    !unknownArray(value.files) ||
    !value.files.length ||
    !unknownArray(value.cases)
  )
    throw new Error('Invalid retained coverage test case results.');
  const reportPrefix = 'coverage/bun-unified/diagnostics/runs/' + runId + '/';
  const paths = new Set<string>();
  const junit: InputDigest[] = [];

  for (const entry of value.junit) {
    if (
      !digest(entry) ||
      !entry.path.startsWith(reportPrefix) ||
      !entry.path.endsWith('/suite.junit.xml') ||
      paths.has(entry.path)
    )
      throw new Error('Coverage test results have a foreign JUnit binding.');
    paths.add(entry.path);
    junit.push(entry);
  }

  const files = new Map<string, string>();
  const sites = new Map<number, string>();
  const capturedFiles: CoverageTestCases['files'] = [];

  for (const file of value.files) {
    if (!isRecord(file) || !digest(file) || files.has(file.path) || !unknownArray(file.sites))
      throw new Error('Invalid captured test file binding.');
    files.set(file.path, file.sha256);
    const capturedSites: CaseLocation[] = [];

    for (const site of file.sites) {
      if (!location(site) || sites.has(site.id)) throw new Error('Invalid captured test AST site.');
      sites.set(site.id, file.path);
      capturedSites.push(site);
    }

    capturedFiles.push({ ...file, sites: capturedSites });
  }

  const cases: CoverageTestCases['cases'] = [];

  for (const observed of value.cases) {
    if (!isRecord(observed)) throw new Error('Coverage test result does not bind to its captured file.');
    const testFile = observed.test_file;
    const name = observed.name;
    const outcome = observed.outcome;
    const site = observed.site;

    if (
      !isStringValue(testFile) ||
      !files.has(testFile) ||
      !isStringValue(name) ||
      !mutationOutcome(outcome) ||
      !caseSite(site, testFile, sites)
    )
      throw new Error('Coverage test result does not bind to its captured file.');

    cases.push({ ...observed, test_file: testFile, name, outcome, site });
  }

  if (report) {
    const observed = new Map(files);

    if (
      report.manifest_sha256 !== value.manifest_sha256 ||
      !unknownArray(report.tests) ||
      !report.tests.every(
        (test) => digest(test) && observed.get(test.path) === test.sha256 && observed.delete(test.path),
      ) ||
      observed.size
    )
      throw new Error('Coverage test results differ from the diagnostic input binding.');
  }

  const result: CoverageTestCases = {
    ...value,
    manifest_sha256: value.manifest_sha256,
    junit,
    files: capturedFiles,
    cases,
  };

  return result;
}
