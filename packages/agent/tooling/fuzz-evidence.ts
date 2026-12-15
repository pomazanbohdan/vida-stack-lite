import { isRecord } from '../src/contracts/forward-controller-values.ts';
import { canonicalJson } from '../src/contracts/canonical-json-core.ts';
import path from 'node:path';
import { readBoundedInput, sha256 } from './bun-coverage-evidence.ts';
import { maintainedFuzzSelections } from './mutation-partitions.ts';
import { coverageCaseSites, observeLabelledJUnit, readCoverageTestCases } from './coverage-test-cases.ts';
import { observeJUnitCases } from './mutation-evidence.ts';
import { isBooleanValue, isNumberValue, isStringValue } from '../src/contracts/predicate-primitives.js';

const protocol = 'VidaFuzzRun/v1';
export const fuzzResultFile = 'fuzz-results.jsonl';
const fuzzResultLimit = 1024 * 1024;

export function isFuzzRun(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && value.schema === protocol;
}

function count(value: unknown): value is number {
  return isNumberValue(value) && Number.isSafeInteger(value) && value >= 0;
}

function propertyResults(bytes: Uint8Array | undefined) {
  const report = {
    properties: 0,
    trials: 0,
    skips: 0,
    shrinks: 0,
    failures: 0,
    interrupted: 0,
    replays: 0,
    incomplete: 0,
    seeds: new Set<number>(),
  };

  if (bytes) {
    if (bytes.byteLength > fuzzResultLimit) throw new Error('Fuzz property output limit exceeded.');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);

    if (!text.endsWith('\n')) throw new Error('Incomplete fuzz property output.');

    for (const line of text.slice(0, -1).split('\n')) {
      const row: unknown = JSON.parse(line);

      if (
        !isRecord(row) ||
        !isNumberValue(row.seed) ||
        !Number.isSafeInteger(row.seed) ||
        !count(row.runs) ||
        !count(row.skips) ||
        !count(row.shrinks) ||
        (row.requested !== null && (!count(row.requested) || row.requested < 1)) ||
        !isBooleanValue(row.failed) ||
        !isBooleanValue(row.interrupted) ||
        !isBooleanValue(row.replay) ||
        (row.counterexample_path !== null && !isStringValue(row.counterexample_path))
      )
        throw new Error('Invalid fuzz property observation.');
      report.properties += 1;
      report.trials += row.runs;
      report.skips += row.skips;
      report.shrinks += row.shrinks;
      report.failures += Number(row.failed);
      report.interrupted += Number(row.interrupted);
      report.replays += Number(row.replay);
      report.incomplete += Number(row.runs !== row.requested);
      report.seeds.add(row.seed);
    }
  }

  if (![report.trials, report.skips, report.shrinks].every(count)) throw new Error('Fuzz counters overflowed.');

  return { ...report, seeds: [...report.seeds].sort((left, right) => left - right) };
}

export function fuzzTerminalReceipt(input: {
  runId: string;
  contour: string;
  manifestSha256: string;
  tests: unknown;
  outcomeBytes: Uint8Array | string;
  outcome: unknown;
  resultBytes?: Uint8Array;
}) {
  const { runId, contour, manifestSha256, outcomeBytes, outcome, resultBytes } = input;

  if (
    !isRecord(outcome) ||
    outcome.schema !== 'VidaBunCoverageOperationOutcome/v1' ||
    outcome.run_id !== runId ||
    !isRecord(outcome.selection) ||
    outcome.selection.contour !== contour ||
    (outcome.execution_complete !== null && !isBooleanValue(outcome.execution_complete))
  )
    throw new Error('Fuzz operation differs from its captured selection.');

  const tests = readCoverageTestCases(outcome.test_cases, runId, {
    manifest_sha256: manifestSha256,
    tests: input.tests,
  });

  const measured = propertyResults(resultBytes);
  const failingCase = tests?.cases.some((test) => test.outcome === 'failed' || test.outcome === 'error');

  const allObservedPassed =
    tests?.cases.length && tests.cases.every((test) => test.site !== null && test.outcome === 'passed');

  const producers: unknown[] = [];

  if (Array.isArray(outcome.producer_outcomes))
    for (const entry of outcome.producer_outcomes) {
      const producerEntry: unknown = entry;
      producers.push(producerEntry);
    }

  const producer = producers[0];

  const passedProducer =
    producers.length === 1 &&
    isRecord(producer) &&
    producer.shard_id === 'bun-test' &&
    producer.status === 0 &&
    producer.signal === null &&
    producer.error === null &&
    producer.unknown === false &&
    producer.producerTerminalKnown === true &&
    producer.directProducerAccounted === true;

  const status =
    outcome.status === 'FAIL' || failingCase || measured.failures > 0
      ? 'FAIL'
      : passedProducer &&
          outcome.execution_complete &&
          outcome.phase === 'complete' &&
          allObservedPassed &&
          measured.properties > 0 &&
          measured.interrupted === 0 &&
          measured.incomplete === 0 &&
          measured.replays === 0
        ? 'PASS'
        : 'UNKNOWN';

  const report = {
    schema: protocol,
    run_id: runId,
    contour,
    status,
    manifest_sha256: manifestSha256,
    operation_sha256: sha256(outcomeBytes),
    results_sha256: resultBytes === undefined ? null : sha256(resultBytes),
    execution_complete: outcome.execution_complete,
    test_cases: tests?.cases.length ?? 0,
    measured,
  };

  return { report, cases: tests };
}

export type FuzzRun = ReturnType<typeof fuzzTerminalReceipt>['report'];

/** Reconcile a reported run with its bound serial producer, property records and JUnit. */
export function readRetainedFuzzRun(file: string, report: Record<string, unknown>) {
  const { run_id: runId, contour } = report;

  if (
    !isStringValue(runId) ||
    !/^[a-zA-Z0-9_-]+$/u.test(runId) ||
    path.basename(file) !== runId + '.fuzz.json' ||
    !isStringValue(contour)
  )
    throw new Error('Invalid retained fuzz identity.');
  const plan = maintainedFuzzSelections().find((selection) => selection.contour === contour);

  if (!plan) throw new Error('Unknown fuzz contour: ' + contour);
  const directory = path.dirname(file);
  const run = path.join(directory, 'runs', runId);

  const read = (name: string): Buffer => {
    const bytes = readBoundedInput(name, directory, 'Retained fuzz proof', false);

    if (!bytes) throw new Error('Retained fuzz proof is missing: ' + name);

    return bytes;
  };

  const manifestBytes = read(path.join(run, 'manifest.json'));
  const manifest: unknown = JSON.parse(manifestBytes.toString('utf8'));

  if (
    !isRecord(manifest) ||
    manifest.run_id !== runId ||
    manifest.schema !== 'VidaBunCoverageRun/v2' ||
    !isRecord(manifest.test_selection) ||
    manifest.test_selection.contour !== contour ||
    manifest.test_selection.mode !== plan.mode ||
    JSON.stringify(manifest.tests) !== JSON.stringify(plan.tests) ||
    JSON.stringify(manifest.test_selection.tests) !== JSON.stringify(plan.tests) ||
    JSON.stringify(manifest.test_selection.sources) !== JSON.stringify(plan.sources) ||
    !Array.isArray(manifest.test_inputs)
  )
    throw new Error('Fuzz manifest differs from the maintained selection.');
  const outcomeBytes = read(path.join(directory, 'operation-outcomes', runId + '.json'));
  const outcome: unknown = JSON.parse(outcomeBytes.toString('utf8'));

  if (
    !isRecord(outcome) ||
    !isRecord(outcome.input_fingerprints) ||
    !isRecord(outcome.selection) ||
    outcome.selection.fingerprint !== manifest.test_fingerprint ||
    outcome.input_fingerprints.source !== manifest.source_fingerprint ||
    outcome.input_fingerprints.tests !== manifest.test_fingerprint ||
    outcome.input_fingerprints.tools !== manifest.tool_fingerprint
  )
    throw new Error('Fuzz outcome and manifest input fingerprints differ.');

  const tests: Record<string, unknown>[] = [];

  if (Array.isArray(manifest.test_inputs))
    for (const rawEntry of manifest.test_inputs) {
      const entry: unknown = rawEntry;

      if (isRecord(entry) && plan.tests.some((name) => name === entry.path)) tests.push(entry);
    }

  const manifestSha256 = sha256(manifestBytes);
  const resultBytes = report.results_sha256 === null ? undefined : read(path.join(run, 'processes', fuzzResultFile));

  const receiptInput: Parameters<typeof fuzzTerminalReceipt>[0] = {
    runId,
    contour,
    manifestSha256,
    tests,
    outcome,
    outcomeBytes,
  };

  if (resultBytes !== undefined) Object.assign(receiptInput, { resultBytes });

  const { report: observed, cases } = fuzzTerminalReceipt(receiptInput);

  if (canonicalJson(observed) !== canonicalJson(report)) throw new Error('Fuzz receipt differs from retained results.');

  if (cases) {
    const xml = read(path.join(run, 'processes', 'suite.junit.xml'));

    if (
      cases.junit.length !== 1 ||
      cases.junit[0]?.path !== 'coverage/bun-unified/diagnostics/runs/' + runId + '/processes/suite.junit.xml' ||
      cases.junit[0].sha256 !== sha256(xml)
    )
      throw new Error('Fuzz JUnit differs from captured test cases.');

    const observedCases = observeLabelledJUnit(
      xml,
      plan.tests,
      runId,
      coverageCaseSites(cases.files),
      observeJUnitCases,
    );

    if (canonicalJson(observedCases.cases) !== canonicalJson(cases.cases))
      throw new Error('Fuzz JUnit case results differ from the operation.');
  }

  return { report: observed, manifest, cases };
}
