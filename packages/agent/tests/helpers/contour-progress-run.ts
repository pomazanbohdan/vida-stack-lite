import path from 'node:path';
import { expect } from 'bun:test';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mergeContourProgress as merge, selectContourCampaign as select } from '../../tooling/contour-progress.ts';
import { runContourProgress as run } from '../../tooling/contour-progress-cli.ts';
import { campaignReportArguments } from '../../tooling/contour-campaign.ts';
import * as data from './contour-progress-fixture.ts';
import { frozenCrapV3, frozenCrapV4 } from './contour-progress-budgets.ts';

const { jsonFile, coverage, verifiedFixture, receipt, frozenCrap } = data;

function measured(base = coverage()) {
  return {
    ...base,
    source_fingerprint: 'c'.repeat(64),
    test_fingerprint: 'd'.repeat(64),
    manifest_sha256: 'e'.repeat(64),
  };
}

function operation(report: Omit<ReturnType<typeof measured>, 'manifest_sha256'>, status: string) {
  return {
    schema: 'VidaBunCoverageOperationOutcome/v1',
    run_id: report.run_id,
    status,
    selection: { contour: report.test_selection.contour, fingerprint: report.test_fingerprint },
    input_fingerprints: {
      source: report.source_fingerprint,
      tests: report.test_fingerprint,
      tools: report.tool_fingerprint,
    },
  };
}

function hash(bytes: string) {
  return new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
}

function scopedFiles(root: string, report: ReturnType<typeof measured>) {
  const reportBytes = JSON.stringify(report);
  const coverageFile = path.join(root, 'coverage.json');
  const scopedFile = path.join(root, 'scoped.json');
  mkdirSync(path.join(root, 'operation-outcomes'));
  writeFileSync(coverageFile, reportBytes);

  jsonFile(path.join(root, 'operation-outcomes', report.run_id + '.json'), operation(report, 'PASS'));

  return {
    coverageFile,
    scopedFile,
    coverage_report_sha256: hash(reportBytes),
    manifest_sha256: report.manifest_sha256,
  };
}

function createPair(root: string, status: string) {
  const report = measured();
  const sourceFile = report.sources[0]!.path;
  const identity = sourceFile + '#fixture';
  report.metrics[0]!.functions[0]!.identity = identity;
  const reportBytes = JSON.stringify(report);
  const file = path.join(root, 'coverage.json');
  mkdirSync(path.join(root, 'operation-outcomes'));
  writeFileSync(file, reportBytes);
  const selected = report.test_inputs[0]!;

  const testCases =
    status === 'BLOCKED'
      ? {
          manifest_sha256: report.manifest_sha256,
          junit: [data.digest(`coverage/bun-unified/diagnostics/runs/${report.run_id}/processes/suite.junit.xml`)],
          files: [{ ...selected, sites: [{ id: 1, start: 20, end: 52, line: 3, column: 1 }] }],
          cases: [{ test_file: selected.path, site: 1, name: 'one case', outcome: 'passed' }],
        }
      : undefined;

  const outcomeFile = path.join(root, 'operation-outcomes', report.run_id + '.json');
  const outcome = operation(report, status);

  if (testCases) Object.assign(outcome, { test_cases: testCases });

  jsonFile(outcomeFile, outcome);
  const output = path.join(root, 'published');

  const args = [
    ...campaignReportArguments([{ file, lane: 'coverage' }]),
    '--output',
    output,
    '--commit',
    receipt.commit,
  ];

  if (status === 'PASS')
    expect(
      campaignReportArguments([
        { file: 'coverage.json', lane: 'coverage' },
        { file: 'frozen.json', lane: 'frozen-crap' },
        { file: 'mutation.json', lane: 'mutation' },
      ]),
    ).toEqual(['--coverage-run', 'coverage.json', '--report', 'frozen.json', '--report', 'mutation.json']);

  return { report, file, reportBytes, sourceFile, identity, outcomeFile, outcome, testCases, args, output };
}

function inspectPair(root: string, status: string, pair: ReturnType<typeof createPair>) {
  const { report, sourceFile, identity, outcomeFile, outcome, testCases, args, output } = pair;
  run(args, root);
  const bytes = readFileSync(path.join(output, 'CONTOUR-STATUS.json'), 'utf8');
  const persisted: unknown = JSON.parse(bytes);
  const snapshot = merge(persisted, []);
  expect(snapshot.attempts).toHaveLength(2);
  expect(snapshot.attempts.find((row) => row.lane === 'coverage-outcome')).toMatchObject({
    status,
    accepted: false,
  });
  expect(snapshot.attempts.find((row) => row.lane === 'coverage')).toMatchObject({
    coverage: { functions: { covered: 1, total: 1 } },
    commit: receipt.commit,
  });
  run(args, root);
  expect(readFileSync(path.join(output, 'CONTOUR-STATUS.json'), 'utf8')).toBe(bytes);
  const unrelated = path.join(root, 'coverage/bun-unified/contours/observations');
  mkdirSync(unrelated, { recursive: true });
  writeFileSync(path.join(unrelated, 'unrelated.json'), 'not a diagnostic');
  const published = path.join(output, 'CONTOUR-STATUS.json');
  const inspect = [...args, '--file', sourceFile];
  const view: unknown = JSON.parse(run(inspect, root));

  const expectedObservation = {
    operation_status: status,
    coverage_status: 'focused-diagnostic',
    binding: { manifest_sha256: report.manifest_sha256, source_sha256: report.sources[0]!.sha256 },
    functions: [{ identity, complexity: 2, coverage: 1, crap: 2 }],
  };

  if (testCases) Object.assign(expectedObservation, { test_cases: testCases });

  expect(view).toMatchObject({
    schema: 'VidaContourFileView/v1',
    file: sourceFile,
    observations: [expectedObservation],
  });
  expect(readFileSync(published, 'utf8')).toBe(bytes);

  if (testCases) {
    writeFileSync(
      outcomeFile,
      JSON.stringify({
        ...outcome,
        test_cases: { ...testCases, manifest_sha256: 'f'.repeat(64) },
      }),
    );
    expect(() => run(inspect, root)).toThrow('diagnostic input binding');
    jsonFile(outcomeFile, outcome);
  }

  return { unrelated, published, inspect, bytes };
}

function pairProof(root: string, pair: ReturnType<typeof createPair>) {
  const { report, reportBytes, identity } = pair;
  const base = frozenCrap(report);
  const frozen = path.join(root, 'frozen.json');
  const mutations = path.join(root, 'mutation.json');

  const proof = {
    ...base,
    coverage_report_sha256: hash(reportBytes),
    manifest_sha256: report.manifest_sha256,
    functions: [{ ...base.functions[0]!, current_identity: identity }],
  };

  jsonFile(frozen, proof);
  jsonFile(mutations, data.mutation());

  return { proof, frozen, mutations };
}

function comparePair(root: string, pair: ReturnType<typeof createPair>, inspection: ReturnType<typeof inspectPair>) {
  const { report, sourceFile, file, args, reportBytes } = pair;
  const { unrelated, published, inspect, bytes } = inspection;
  const { proof, frozen, mutations } = pairProof(root, pair);
  const paired = [...inspect, '--report', frozen, '--report', mutations];
  expect(JSON.parse(run(paired, root))).toMatchObject({
    observations: [
      {
        contour_proofs: {
          frozen_crap: [{ run_id: proof.run_id, status: 'scoped-proof-pass', accepted: true }],
          mutation: [{ run_id: 'mutation-1', mutants: 3, confirmed_killed: null }],
        },
      },
    ],
  });

  const mismatch = (argv = paired) =>
    expect(() => run(argv, root)).toThrow('Scoped CRAP measurements differ from bound coverage.');

  const changedFunctions = [{ ...proof.functions[0]!, complexity: 1, crap: 1 }];
  jsonFile(frozen, { ...proof, functions: changedFunctions });
  mismatch();
  mismatch(['--report', frozen, ...inspect]);
  jsonFile(frozen, {
    ...proof,
    functions: [{ ...proof.functions[0]!, current_identity: sourceFile + '#foreign' }],
  });
  mismatch();
  expect(readFileSync(published, 'utf8')).toBe(bytes);
  const rejectedCoverage = { ...report, qualification_scope: 'unknown' };
  const rejectedBytes = JSON.stringify(rejectedCoverage);
  writeFileSync(file, rejectedBytes);

  const rejectedProof = {
    ...proof,
    coverage_report_sha256: hash(rejectedBytes),
  };

  jsonFile(frozen, rejectedProof);
  expect(JSON.parse(run(paired, root))).toMatchObject({
    observations: [{ coverage_status: 'unknown', contour_proofs: { frozen_crap: [] } }],
  });

  jsonFile(frozen, { ...rejectedProof, functions: changedFunctions });
  mismatch();
  rmSync(path.join(unrelated, 'unrelated.json'));
  mismatch([...args, '--report', frozen]);
  expect(readFileSync(published, 'utf8')).toBe(bytes);
  writeFileSync(file, reportBytes);

  for (const changedValue of [{ coverage: 0 }, { crap: 1 }]) {
    const changedCoverage = structuredClone(report);
    Object.assign(changedCoverage.metrics[0]!.functions[0]!, changedValue);
    const changedBytes = JSON.stringify(changedCoverage);
    writeFileSync(file, changedBytes);

    jsonFile(frozen, { ...proof, coverage_report_sha256: hash(changedBytes) });
    mismatch();
  }

  writeFileSync(file, reportBytes);

  for (const change of [
    { tool_inputs: [data.digest('bun.lock', 'f')], functions: changedFunctions },
    { manifest_sha256: 'f'.repeat(64) },
  ]) {
    jsonFile(frozen, { ...proof, ...change });
    expect(JSON.parse(run(paired, root))).toMatchObject({
      observations: [{ contour_proofs: { frozen_crap: [] } }],
    });
  }

  expect(() => run([...inspect, '--file', 'bin/install.ts'], root)).toThrow('matching --coverage-run');
  report.metrics[0]!.functions[0]!.identity = 'bin/install.ts#foreign';
  jsonFile(file, report);
  expect(() => run(inspect, root)).toThrow('Coverage function does not bind');
  expect(readFileSync(published, 'utf8')).toBe(bytes);
}

export function importPair(status: string) {
  verifiedFixture('contour-run-pair-', (root) => {
    const pair = createPair(root, status);
    const inspection = inspectPair(root, status, pair);
    comparePair(root, pair, inspection);
  });
}

export function reject(kind: string) {
  verifiedFixture('contour-run-denial-', (root) => {
    const report = {
      ...coverage(),
      source_fingerprint: 'c'.repeat(64),
      test_fingerprint: 'd'.repeat(64),
    };

    const outcome = operation(report, 'BLOCKED');

    if (kind === 'schema') outcome.schema = 'foreign';
    else if (kind === 'run') outcome.run_id = 'foreign';
    else if (kind === 'contour') outcome.selection.contour = 'main-core';
    else if (kind === 'source' || kind === 'tests' || kind === 'tools')
      outcome.input_fingerprints[kind] = 'e'.repeat(64);
    else if (kind === 'selection') outcome.selection.fingerprint = 'e'.repeat(64);
    else if (kind === 'unsafe') report.run_id = '../foreign';
    const file = path.join(root, 'coverage.json');
    mkdirSync(path.join(root, 'operation-outcomes'));
    jsonFile(file, report);

    if (kind !== 'missing') jsonFile(path.join(root, 'operation-outcomes/coverage-1.json'), outcome);
    const output = path.join(root, 'published');
    run(['--output', output], root);
    const before = readFileSync(path.join(output, 'CONTOUR-STATUS.json'), 'utf8');
    const markdownBefore = readFileSync(path.join(output, 'CONTOUR-STATUS.md'), 'utf8');
    const args = [...campaignReportArguments([{ file, lane: 'coverage' }]), '--output', output];
    expect(() => run(args, root)).toThrow();
    expect(readFileSync(path.join(output, 'CONTOUR-STATUS.json'), 'utf8')).toBe(before);
    expect(readFileSync(path.join(output, 'CONTOUR-STATUS.md'), 'utf8')).toBe(markdownBefore);
  });
}

export function split(version: 'v3' | 'v4') {
  verifiedFixture('contour-scoped-split-', (root) => {
    const proof = version === 'v3' ? frozenCrapV3() : frozenCrapV4();
    const current = proof.functions.filter((row) => row.kind !== 'removed');

    const metrics = proof.sources.map(({ path: file }) => {
      const functions = current
        .filter((row) => row.current_identity.startsWith(`${file}#`))
        .map((row) => ({
          identity: row.current_identity,
          complexity: row.complexity,
          coverage: row.coverage,
          crap: row.crap,
        }));

      return {
        file,
        functions,
        coverage: {
          functions: { covered: functions.length, total: functions.length },
          lines: { covered: 1, total: 1 },
          statements: { covered: 1, total: 1 },
          branches: { covered: 1, total: 1 },
        },
      };
    });

    const report = {
      ...coverage(),
      sources: proof.sources,
      module_inputs: proof.module_inputs,
      test_inputs: proof.test_inputs,
      test_selection: proof.test_selection,
      metrics,
      source_fingerprint: 'c'.repeat(64),
      test_fingerprint: 'd'.repeat(64),
      manifest_sha256: 'e'.repeat(64),
    };

    const { coverageFile, scopedFile, ...binding } = scopedFiles(root, report);
    const bound = { ...proof, ...binding };
    jsonFile(scopedFile, bound);
    const args = ['--coverage-run', coverageFile, '--report', scopedFile, '--file', proof.sources[0]!.path];
    expect(JSON.parse(run(args, root))).toMatchObject({
      observations: [{ contour_proofs: { frozen_crap: [{ accepted: true }] } }],
    });
    const changed = structuredClone(bound);
    Object.assign(changed.functions[0]!, { complexity: 2, crap: 2 });
    jsonFile(scopedFile, changed);
    expect(() => run(args, root)).toThrow('Scoped CRAP measurements differ from bound coverage.');
  });
}

export function hashMismatch(field: 'coverage_report_sha256' | 'manifest_sha256') {
  verifiedFixture('contour-frozen-binding-', (root) => {
    const measured = {
      ...coverage(),
      manifest_sha256: 'b'.repeat(64),
      source_fingerprint: 'c'.repeat(64),
      test_fingerprint: 'd'.repeat(64),
    };

    const coverageFile = path.join(root, 'coverage.json');
    const frozenFile = path.join(root, 'frozen.json');
    const mutationFile = path.join(root, 'mutation.json');
    const output = path.join(root, 'published');
    const measuredBytes = JSON.stringify(measured) + '\n';
    writeFileSync(coverageFile, measuredBytes);

    const scoped = {
      ...frozenCrap(measured),
      coverage_report_sha256: hash(measuredBytes),
    };

    scoped[field] = (scoped[field][0] === 'f' ? 'e' : 'f') + scoped[field].slice(1);
    jsonFile(frozenFile, scoped);
    jsonFile(mutationFile, data.mutation());
    mkdirSync(path.join(root, 'operation-outcomes'));

    jsonFile(path.join(root, 'operation-outcomes', measured.run_id + '.json'), operation(measured, 'PASS'));
    run(
      [
        '--coverage-run',
        coverageFile,
        '--report',
        frozenFile,
        '--report',
        mutationFile,
        '--commit',
        receipt.commit,
        '--output',
        output,
      ],
      root,
    );

    const persisted: unknown = JSON.parse(readFileSync(path.join(output, 'CONTOUR-STATUS.json'), 'utf8'));
    const snapshot = merge(persisted, []);

    const displayed = readFileSync(path.join(output, 'CONTOUR-STATUS.md'), 'utf8');
    expect(snapshot.attempts).toHaveLength(4);
    expect(displayed).toContain(data.frozenPairs(0) + '.');
    expect(displayed).toContain(data.frozenTriples(0) + '.');
    expect(select(snapshot, 'unclosed', receipt.commit).map((row) => row.name)).toContain('main-host');
  });
}

export const cases = {
  'paired scoped CRAP ignores removed roles but checks every current function'() {
    verifiedFixture('contour-scoped-rows-', (root) => {
      const report = measured(data.coverageWithTwoFunctions());
      const sourceFile = report.sources[0]!.path;
      report.metrics[0]!.functions = [
        { identity: `${sourceFile}#retained`, complexity: 3, coverage: 1, crap: 3 },
        { identity: `${sourceFile}#new-function`, complexity: 2, coverage: 1, crap: 2 },
      ];

      const { coverageFile, scopedFile, ...binding } = scopedFiles(root, report);
      const proof = { ...data.frozenCrapV2(report), ...binding };
      jsonFile(scopedFile, proof);
      const output = path.join(root, 'published');
      const args = ['--coverage-run', coverageFile, '--report', scopedFile, '--output', output];
      run(args, root);
      const { unchanged } = data.snapshots(output);
      expect(JSON.parse(run([...args, '--file', sourceFile], root))).toMatchObject({
        observations: [{ contour_proofs: { frozen_crap: [{ accepted: true }] } }],
      });
      const changed = structuredClone(proof);
      Object.assign(changed.functions[1]!, { complexity: 1, crap: 1 });
      jsonFile(scopedFile, changed);
      expect(() => run(args, root)).toThrow('Scoped CRAP measurements differ from bound coverage.');
      unchanged();
      expect(() => run([...args, '--file', sourceFile], root)).toThrow(
        'Scoped CRAP measurements differ from bound coverage.',
      );
    });
  },
};
