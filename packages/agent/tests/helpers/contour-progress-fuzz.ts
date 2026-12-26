import path from 'node:path';
import { expect } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mergeContourProgress, renderContourProgress } from '../../tooling/contour-progress.ts';
import { runContourProgress } from '../../tooling/contour-progress-cli.ts';
import { fuzzResultFile, fuzzTerminalReceipt } from '../../tooling/fuzz-evidence.ts';
import { sha256 } from '../../tooling/bun-coverage-evidence.ts';
import { digest, coverage, verifiedFixture } from './contour-progress-fixture.ts';

function scenario(root: string) {
  const runId = 'fuzz-proof-1';
  const contour = 'bun-cli-installer';
  const source = digest('bin/install.ts');
  const selected = digest('tests/fuzz-install-toolchain.test.ts');
  const tools = [digest('bun.lock')];
  const run = path.join(root, 'runs', runId);
  const directory = path.join(run, 'processes');
  const outcomes = path.join(root, 'operation-outcomes');
  mkdirSync(directory, { recursive: true });
  mkdirSync(outcomes);

  const fingerprints = {
    source_fingerprint: 'a'.repeat(64),
    test_fingerprint: 'b'.repeat(64),
    tool_fingerprint: 'c'.repeat(64),
  };

  const manifest = JSON.stringify({
    schema: 'VidaBunCoverageRun/v2',
    run_id: runId,
    tests: [selected.path],
    test_selection: { mode: 'focused-diagnostic', contour, sources: [source.path], tests: [selected.path] },
    sources: [source],
    test_inputs: [selected],
    tool_inputs: tools,
    module_inputs: [source, selected],
    ...fingerprints,
  });

  const manifestSha256 = sha256(manifest);

  const counts = 'tests="1" assertions="1" failures="0" skipped="0"';

  const xml = [
    '<testsuites ' + counts + '>',
    '<testsuite ' + counts + ' name="' + selected.path + '" file="' + selected.path + '">',
    `<testcase name="[vida-test-case:${runId}:1] fixture fuzz case" file="${selected.path}" assertions="1" />`,
    '</testsuite></testsuites>',
  ].join('');

  const junit = path.join(directory, 'suite.junit.xml');
  writeFileSync(junit, xml);

  const outcome = {
    schema: 'VidaBunCoverageOperationOutcome/v1',
    run_id: runId,
    status: 'BLOCKED',
    phase: 'complete',
    execution_complete: true,
    selection: { contour, fingerprint: fingerprints.test_fingerprint },
    input_fingerprints: {
      source: fingerprints.source_fingerprint,
      tests: fingerprints.test_fingerprint,
      tools: fingerprints.tool_fingerprint,
    },
    producer_outcomes: [
      {
        shard_id: 'bun-test',
        status: 0,
        signal: null,
        error: null,
        unknown: false,
        producerTerminalKnown: true,
        directProducerAccounted: true,
      },
    ],
    test_cases: {
      manifest_sha256: manifestSha256,
      junit: [
        {
          path: 'coverage/bun-unified/diagnostics/runs/' + runId + '/processes/suite.junit.xml',
          sha256: sha256(xml),
        },
      ],
      files: [{ ...selected, sites: [{ id: 1, start: 20, end: 52, line: 3, column: 1 }] }],
      cases: [{ test_file: selected.path, site: 1, name: 'fixture fuzz case', outcome: 'passed' }],
    },
  };

  const outcomeBytes = JSON.stringify(outcome);

  return {
    runId,
    contour,
    source,
    selected,
    run,
    directory,
    outcomes,
    fingerprints,
    manifest,
    manifestSha256,
    xml,
    junit,
    outcome,
    outcomeBytes,
  };
}

const property = {
  seed: 20260830,
  requested: 7,
  runs: 7,
  skips: 2,
  shrinks: 0,
  failed: false,
  interrupted: false,
  replay: false,
  counterexample_path: null,
};

const propertyBytes = (change: Partial<typeof property> = {}) =>
  Buffer.from(JSON.stringify({ ...property, ...change }) + '\n');

function publishProof(root: string, fixture: ReturnType<typeof scenario>) {
  const { runId, contour, manifestSha256, selected, outcome, outcomeBytes, run, manifest, outcomes, directory } =
    fixture;

  const input = { runId, contour, manifestSha256, tests: [selected], outcome, outcomeBytes };
  const resultBytes = propertyBytes();
  const { report: fuzz } = fuzzTerminalReceipt({ ...input, resultBytes });
  expect(fuzz).toMatchObject({
    status: 'PASS',
    test_cases: 1,
    measured: { properties: 1, trials: 7, skips: 2, seeds: [20260830] },
  });
  expect(fuzzTerminalReceipt({ ...input, resultBytes: propertyBytes({ runs: 6 }) }).report.status).toBe('UNKNOWN');
  expect(fuzzTerminalReceipt({ ...input, resultBytes: propertyBytes({ replay: true }) }).report.status).toBe('UNKNOWN');
  expect(fuzzTerminalReceipt({ ...input, resultBytes: propertyBytes({ failed: true }) }).report.status).toBe('FAIL');
  writeFileSync(path.join(run, 'manifest.json'), manifest);
  writeFileSync(path.join(outcomes, runId + '.json'), outcomeBytes);
  const propertyLog = path.join(directory, fuzzResultFile);
  writeFileSync(propertyLog, resultBytes);
  const file = path.join(root, runId + '.fuzz.json');
  writeFileSync(file, JSON.stringify(fuzz));
  const output = path.join(root, 'published');
  runContourProgress(['--report', file, '--output', output], root);
  const snapshot = path.join(output, 'CONTOUR-STATUS.json');
  const published = readFileSync(snapshot, 'utf8');
  const persisted: unknown = JSON.parse(published);
  const imported = mergeContourProgress(persisted, []);
  expect(imported.attempts).toHaveLength(1);
  expect(imported.attempts[0]).toMatchObject({ lane: 'fuzz', status: 'PASS', accepted: true });
  expect(renderContourProgress(imported)).toContain('7 trials across 1 properties');
  runContourProgress(['--report', file, '--output', output], root);
  expect(readFileSync(snapshot, 'utf8')).toBe(published);

  return { snapshot, published, output, input, resultBytes, propertyLog, file, fuzz };
}

function bindings(root: string, fixture: ReturnType<typeof scenario>, proof: ReturnType<typeof publishProof>) {
  const { runId, contour, source, fingerprints, outcome, outcomes } = fixture;
  const { snapshot, published, output } = proof;

  const checkCoverage = (tool: string) => {
    const fixture = coverage();
    fixture.test_selection = { contour, tests: ['tests/install-toolchain.test.ts'] };
    fixture.sources = [source];
    fixture.module_inputs = [source];
    fixture.test_inputs = [digest('tests/install-toolchain.test.ts')];
    fixture.tool_inputs = [digest('bun.lock', tool)];
    fixture.metrics[0]!.file = source.path;
    fixture.metrics[0]!.functions[0]!.identity = source.path + '#fixture';
    const measured = { ...fixture, ...fingerprints, manifest_sha256: 'e'.repeat(64) };
    const coverageFile = path.join(root, 'coverage.json');
    writeFileSync(coverageFile, JSON.stringify(measured));
    writeFileSync(
      path.join(outcomes, measured.run_id + '.json'),
      JSON.stringify({
        schema: 'VidaBunCoverageOperationOutcome/v1',
        run_id: measured.run_id,
        status: 'BLOCKED',
        selection: outcome.selection,
        input_fingerprints: outcome.input_fingerprints,
      }),
    );
    const inspect = ['--coverage-run', coverageFile, '--file', source.path];
    const fromSnapshot = runContourProgress(['--snapshot', snapshot, ...inspect], root);
    const sameOutput = ['--output', output, '--snapshot', snapshot, ...inspect];
    expect(runContourProgress(sameOutput, root)).toBe(fromSnapshot);
    expect(JSON.parse(runContourProgress(['--output', output, ...inspect], root))).toMatchObject({
      observations: [{ contour_proofs: { fuzz: [] } }],
    });
    expect(readFileSync(snapshot, 'utf8')).toBe(published);
    writeFileSync(snapshot, '{}');
    expect(() => runContourProgress(sameOutput, root)).toThrow('Invalid contour snapshot');
    expect(readFileSync(snapshot, 'utf8')).toBe('{}');
    writeFileSync(snapshot, published);
    const report: unknown = JSON.parse(fromSnapshot);

    return report;
  };

  for (const [tool, inputsMatch] of [
    ['a', true],
    ['f', false],
  ] as const) {
    expect(checkCoverage(tool)).toMatchObject({
      observations: [
        {
          contour_proofs: {
            fuzz: [
              {
                run_id: runId,
                inputs_match: inputsMatch,
                measured: { trials: 7 },
                cases: { cases: [{ name: 'fixture fuzz case', site: 1, outcome: 'passed' }] },
              },
            ],
          },
        },
      ],
    });
  }
}

export const cases = {
  'fuzz receipts retain exact property observations and show differing input bindings'() {
    verifiedFixture('contour-fuzz-results-', (root) => {
      const fixture = scenario(root);
      const proof = publishProof(root, fixture);
      bindings(root, fixture, proof);
      const { junit, xml, runId, run, manifest, selected, outcome, outcomeBytes, outcomes } = fixture;
      const { propertyLog, file, fuzz, snapshot, published, output, input, resultBytes } = proof;
      const publish = () => runContourProgress(['--report', file, '--output', output], root);
      writeFileSync(propertyLog, propertyBytes({ runs: 6 }));
      expect(publish).toThrow('Fuzz receipt differs from retained results');
      writeFileSync(propertyLog, resultBytes);
      writeFileSync(junit, xml.replace('assertions="1"', 'assertions="2"'));
      expect(publish).toThrow('Fuzz JUnit differs from captured test cases');
      writeFileSync(junit, xml);

      const changedCase = {
        ...outcome,
        test_cases: {
          ...outcome.test_cases,
          cases: [{ ...outcome.test_cases.cases[0]!, name: 'misbound case' }],
        },
      };

      const changedOutcome = JSON.stringify(changedCase);

      const { report: changedProof } = fuzzTerminalReceipt({
        ...input,
        outcome: changedCase,
        outcomeBytes: changedOutcome,
        resultBytes,
      });

      writeFileSync(path.join(outcomes, runId + '.json'), changedOutcome);
      writeFileSync(file, JSON.stringify(changedProof));
      expect(publish).toThrow('Fuzz JUnit case results differ from the operation');
      writeFileSync(path.join(outcomes, runId + '.json'), outcomeBytes);
      writeFileSync(file, JSON.stringify(fuzz));
      writeFileSync(path.join(run, 'manifest.json'), manifest.replace(selected.path, 'tests/other.test.ts'));
      expect(publish).toThrow('Fuzz manifest differs from the maintained selection');
      expect(readFileSync(snapshot, 'utf8')).toBe(published);
    });
  },
};
