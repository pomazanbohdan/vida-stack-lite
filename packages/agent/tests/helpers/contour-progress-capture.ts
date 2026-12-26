import path from 'node:path';
import { expect, spyOn } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { readContourArtifact } from '../../tooling/contour-progress-cli.ts';
import { expectRejection } from './expect-rejection.ts';
import { labelCoverageTestCases } from '../../tooling/captured-module-contents.ts';
import { captureCoverageTestCases, readCoverageTestCases } from '../../tooling/coverage-test-cases.ts';
import { type CoverageProducerOutcome } from '../../tooling/run-bun-coverage.ts';
import { testRegistrationSites } from '../../tooling/test-function-audit.ts';
import { digest, verifiedFixture } from './contour-progress-fixture.ts';

function caseSource() {
  const source = [
    'import { describe, test as run } from "bun:test";',
    'for (const item of [1, 2]) run(`repeated ${item % 1}`, () => {});',
    'run.each([[1], [2]])("row %d", () => {});',
    'run("same line", () => {}); run("same line", () => {});',
    'run.skip("skipped", () => {});',
    'run("failed", () => { throw new Error("fixture failure"); });',
    "const alias = run; alias('unbound &quot; \"<&>', () => {});",
    'function shadow(run: (name: string) => void) { run("shadowed"); }',
    'shadow(() => {});',
    'const fixture = (title: string, grouped: boolean) => {',
    '  if (grouped) describe(() => { run(title, () => {}); });',
    '  else run(title, () => {});',
    '};',
    'fixture("wrapped", true); fixture("wrapped", true); fixture("ungrouped", false);',
    'function hidden(fixture: (title: string) => void) { fixture("hidden"); }',
    'hidden(() => {});',
    'const rewritten = (title: string) => run(title.toUpperCase(), () => {});',
    'rewritten("rewritten");',
    'const changed = (title: string) => { title = "changed"; run(title, () => {}); };',
    'changed("renamed");',
  ].join('\n');

  return source;
}

function runSuite(root: string, source: string) {
  const file = 'case.test.ts';
  const runId = 'case-evidence';
  const captured = digest(file);
  const sites = testRegistrationSites(source, file).map((site, index) => ({ ...site, id: index + 1 }));
  expect(sites).toHaveLength(11);
  const plan = { [file]: { ...captured, sites } };
  const labeled = labelCoverageTestCases(source, runId, plan[file]);
  expect(labeled.split('\n')).toHaveLength(source.split('\n').length);
  writeFileSync(path.join(root, file), labeled);

  const processResult = spawnSync(
    process.execPath,
    ['test', '--no-env-file', '--reporter=junit', '--reporter-outfile=suite.junit.xml', './' + file],
    { cwd: root, timeout: 4_000, windowsHide: true, encoding: 'utf8' },
  );

  expect(processResult.error).toBeUndefined();
  expect(processResult.status).toBe(1);
  const manifestSha256 = 'b'.repeat(64);

  const junit = {
    path: 'coverage/bun-unified/diagnostics/runs/' + runId + '/processes/suite.junit.xml',
    tests: [file],
    bytes: readFileSync(path.join(root, 'suite.junit.xml')),
  };

  const outcome: CoverageProducerOutcome = {
    shard_id: 'completed',
    status: processResult.status,
    signal: processResult.signal,
    error: null,
    unknown: false,
    producer_pid: processResult.pid,
    launch_attempted: true,
    producerTerminalKnown: true,
    directProducerAccounted: true,
    resourceSafeToAdvance: false,
  };

  const input = { runId, manifestSha256, plan, outcomes: [outcome], readReport: () => junit };

  return { sites, input, junit, manifestSha256, runId, file, captured, outcome, plan, processResult };
}

export const cases = {
  async 'native case outcomes bind dynamic, parameterized, and same-line tests to their own AST sites'() {
    const source = caseSource();
    const root = mkdtempSync(path.join(tmpdir(), 'contour-case-results-'));
    let passed = false;

    try {
      const { sites, input, junit, manifestSha256, runId, file, captured, outcome, plan, processResult } = runSuite(
        root,
        source,
      );

      const observed = await captureCoverageTestCases(input);

      if (!observed) throw new Error('Completed case fixture must produce observed results.');

      const sitesFor = (pattern: RegExp) =>
        observed.cases.filter((row) => pattern.test(row.name)).map((row) => row.site);

      expect(sitesFor(/^repeated 0$/u)).toEqual([1, 1]);
      expect(sitesFor(/^row [12]$/u)).toEqual([2, 2]);
      expect(new Set(sitesFor(/^same line$/u))).toEqual(new Set([3, 4]));
      const origins = new Map(sites.map(({ id, start, end }) => [id, source.slice(start, end)]));
      const wrapped = sitesFor(/^(?:wrapped|ungrouped)$/u);
      expect(wrapped).toHaveLength(3);
      expect(new Set(wrapped).size).toBe(3);

      for (const site of wrapped) expect(origins.get(site!)).toStartWith('fixture(');
      const rewritten = sitesFor(/^(?:REWRITTEN|changed)$/u);
      expect(rewritten).toHaveLength(2);

      for (const site of rewritten) expect(origins.get(site!)).toStartWith('run(');
      expect(observed.cases).toContainEqual({ test_file: file, site: 5, name: 'skipped', outcome: 'skipped' });
      expect(observed.cases).toContainEqual({ test_file: file, site: 6, name: 'failed', outcome: 'failed' });
      expect(observed.cases).toContainEqual({
        test_file: file,
        site: null,
        name: 'unbound &quot; "<&>',
        outcome: 'passed',
      });
      expect(readCoverageTestCases(observed, runId, { manifest_sha256: manifestSha256, tests: [captured] })).toEqual(
        observed,
      );
      expect(() =>
        readCoverageTestCases(observed, runId, {
          manifest_sha256: manifestSha256,
          tests: [digest(file, 'e')],
        }),
      ).toThrow('diagnostic input binding');
      const foreign = Buffer.from(junit.bytes.toString('utf8').replace(':case-evidence:1]', ':case-evidence:100]'));
      await expectRejection(
        captureCoverageTestCases({ ...input, readReport: () => ({ ...junit, bytes: foreign }) }),
        'marker does not bind',
      );
      const pendingFile = digest('pending.test.ts');

      const pending: CoverageProducerOutcome = {
        ...outcome,
        shard_id: 'timed-out',
        status: null,
        signal: 'SIGKILL',
        producer_pid: processResult.pid + 1,
        unknown: true,
        timeout_observed: true,
      };

      const reads: string[] = [];

      const partial = await captureCoverageTestCases({
        ...input,
        plan: { ...plan, [pendingFile.path]: { ...pendingFile, sites: [] } },
        outcomes: [pending, outcome, { ...outcome, shard_id: 'unaccounted', directProducerAccounted: false }],
        readReport(shardId) {
          reads.push(shardId);

          return junit;
        },
      });

      expect(reads).toEqual(['completed']);
      expect(partial).toEqual(observed);
      expect(() =>
        readCoverageTestCases(partial, runId, { manifest_sha256: manifestSha256, tests: [captured, pendingFile] }),
      ).toThrow('diagnostic input binding');
      passed = true;
    } finally {
      if (passed) rmSync(root, { recursive: true });
    }
  },
  'shared contour reads bound native allocation even for a huge sparse artifact'() {
    verifiedFixture(
      'contour-bounded-artifact-',
      (root) => {
        const file = path.join(root, 'artifact');
        const exact = Buffer.from([0, 1, 255]);
        writeFileSync(file, exact);
        expect(readContourArtifact(file, exact.length)).toEqual(exact);
        writeFileSync(file, '');
        truncateSync(file, 1024 ** 3);
        const allocate = Buffer.allocUnsafe.bind(Buffer);
        const allocations: number[] = [];

        const allocating = spyOn(Buffer, 'allocUnsafe').mockImplementation((size) => {
          allocations.push(size);

          return allocate(size);
        });

        let failure: { error: unknown } | undefined;

        try {
          readContourArtifact(file, 16);
        } catch (error) {
          failure = { error };
        } finally {
          allocating.mockRestore();
        }

        expect(failure?.error).toBeInstanceOf(Error);
        expect(String(failure?.error)).toMatch(/limit/u);
        expect(allocations.length).toBeGreaterThan(0);
        expect(allocations.every((size) => size <= 17)).toBe(true);
      },
      'bounded contour artifact',
    );
  },
};
