import { expect } from 'bun:test';
import {
  contourAttempts as observe,
  mergeContourProgress as merge,
  renderContourProgress as render,
  serializeContourProgress,
  selectContourCampaign as select,
} from '../../tooling/contour-progress.ts';
import * as data from './contour-progress-fixture.ts';

const { receipt, empty, coverage, projected, mutation, frozenPairs } = data;

export function mismatch(kind: string) {
  const c = coverage();
  const crap = data.frozenCrap(c);

  if (kind === 'coverage-run') {
    crap.run_id = 'coverage-other';
    crap.coverage_run_id = 'coverage-other';
  }

  if (kind === 'source') {
    crap.sources[0]!.sha256 = 'd'.repeat(64);

    for (const input of crap.module_inputs) if (input.path === crap.sources[0]!.path) input.sha256 = 'd'.repeat(64);
  }

  if (kind === 'test') crap.test_inputs[0]!.sha256 = 'd'.repeat(64);
  else if (kind === 'tool') crap.tool_inputs[0]!.sha256 = 'd'.repeat(64);
  else if (kind === 'closure') crap.module_inputs.push(data.digest('src/extra-dependency.ts', 'd'));
  else if (kind === 'functions')
    crap.functions.push({ ...crap.functions[0]!, identity: 'original#extra', current_identity: 'current#extra' });

  const snapshot = merge(empty, [...data.boundCoverage(c), ...observe(mutation(), receipt), ...observe(crap, receipt)]);

  const report = render(snapshot);
  expect(report).toContain(data.successfulPairs(1));
  expect(report).toContain(data.frozenTriples(0));
  expect(report).toContain(frozenPairs(0) + '.');
}

export function closure(kind: string) {
  const m = mutation();

  if (kind === 'source') {
    m.partition_source_bindings[0]!.source_inputs[0]!.sha256 = 'd'.repeat(64);
    m.source_inputs[0]!.sha256 = 'd'.repeat(64);
  }

  if (kind === 'dependency') m.source_inputs[1]!.sha256 = 'd'.repeat(64);
  else if (kind === 'test') m.test_inputs[0]!.sha256 = 'd'.repeat(64);
  else if (kind === 'tool') m.tool_inputs[0]!.sha256 = 'd'.repeat(64);
  else if (kind === 'missing-test') {
    m.test_inputs = [];
    m.partition_source_bindings[0]!.tests = [];
  }

  if (kind === 'missing-tool') m.tool_inputs = [];
  expect(render(projected(coverage(), m))).toContain(data.zeroOfActive);
}

export function later(kind: string) {
  const before = projected();
  const m = mutation();
  m.run_id = 'mutation-2';
  const process = m.runner_processes[0]!;

  if (kind === 'timeout') process.timed_out = true;
  else if (kind === 'signal') Object.assign(process, { signal: 'SIGKILL' });
  else if (kind === 'output') process.output_complete = false;
  else if (kind === 'custody') process.process_custody.processGroupTerminationObserved = false;
  else if (kind === 'runtime') process.observed_exit_code = 1;
  else if (kind === 'survivor')
    Object.assign(m, {
      status: 'fail',
      effective_score: 0.5,
      partition_statuses: { 'main-host': { Killed: 2, Survived: 1 } },
    });

  if (kind === 'provenance') Object.assign(m, { provenance_errors: ['unconfirmed assertion'] });

  const after = merge(before, observe(m, { ...receipt, recorded_at: '2026-10-15T01:00:00.000Z' }));

  expect(after.attempts.at(-1)!.accepted).toBe(false);
  const report = render(after);
  expect(report).toContain(data.oneOfActive);
  expect(report).toContain('unqualified');
  expect(report).toContain('mutation-1');
  expect(report).toContain('mutation-2');
}

export function parent(status: string) {
  const attempt = observe(
    { schema: 'VidaBunCoverageOperationOutcome/v1', run_id: 'parent-1', selection: { contour: 'main-host' }, status },
    { ...receipt, recorded_at: '2026-10-15T03:00:00.000Z' },
  );

  const snapshot = merge(projected(), attempt);
  expect(snapshot.attempts.at(-1)!.coverage).toBeNull();
  expect(snapshot.attempts.at(-1)!.accepted).toBe(false);
  const document = render(snapshot);
  expect(document).toContain(data.oneOfActive);
  expect(document).toContain('1/1 · 1/1 · 1/1 · 1/1');
  expect(document).toContain('| ' + status + ' | local maximum recorded');
}

export function malformed(kind: string) {
  const c = coverage();

  if (kind === 'schema') c.schema = 'foreign';
  else if (kind === 'static') c.test_selection.contour = 'main-exports';
  else if (kind === 'foreign') c.sources[0]!.path = '../foreign.ts';
  else if (kind === 'duplicate') c.test_inputs.push(c.test_inputs[0]!);
  else if (kind === 'inventory') c.metrics[0]!.functions = [];
  else if (kind === 'counter') c.metrics[0]!.coverage.lines = { covered: 2, total: 1 };
  else if (kind === 'digest') c.sources[0]!.sha256 = 'bad';
  expect(() =>
    merge(empty, observe(c, { ...receipt, recorded_at: kind === 'date' ? 'bad' : receipt.recorded_at })),
  ).toThrow();
}

export const cases = {
  'unknown mutation projects confirmed counts without admitting raw kills or closing the contour'() {
    const attempt = observe(data.unknownMutation(), receipt)[0]!;
    expect(attempt).toMatchObject({ accepted: false, killed: 722, confirmed_killed: 719, mutants: 744 });
    const document = render(merge(empty, [attempt]));
    expect(document).toContain('719/744 (unknown; assertion-confirmed count; raw runner Killed 722; unqualified)');
    expect(document).toContain(data.zeroOfActive);
    expect(document).not.toContain('local triple recorded');
  },
  'same-run confirmed counts enrich legacy rows in either order and reject contradictions'() {
    const confirmed = observe(data.unknownMutation(), receipt)[0]!;
    const legacy = { ...confirmed };
    delete legacy.confirmed_killed;

    for (const attempts of [
      [legacy, confirmed],
      [confirmed, legacy],
    ]) {
      const first = merge(empty, [attempts[0]!]);
      const enriched = merge(first, [attempts[1]!]);
      expect(enriched.attempts[0]).toMatchObject({ accepted: false, killed: 722, confirmed_killed: 719, mutants: 744 });
      expect(() => merge(enriched, [{ ...confirmed, confirmed_killed: 718 }])).toThrow(
        'Conflicting confirmed mutation count',
      );
    }

    expect(() => merge(empty, [{ ...confirmed, accepted: true }])).toThrow(
      'Accepted mutation count differs from raw runner count',
    );
    expect(() => merge(empty, [{ ...confirmed, confirmed_killed: 723 }])).toThrow('Invalid confirmed mutation count');
    expect(() => merge(empty, [{ ...observe(coverage(), receipt)[0]!, confirmed_killed: 0 }])).toThrow(
      'Invalid confirmed mutation count',
    );
  },
  'single-partition producer counters cannot contradict its raw denominator or accepted result'() {
    for (const counters of [
      { killed: 4, mutants: 3 },
      { killed: -1, mutants: 3 },
      { killed: 2, mutants: 4 },
    ]) {
      expect(() => observe({ ...mutation(), ...counters }, receipt)).toThrow(
        'Mutation producer counts differ from the sole partition',
      );
    }

    expect(() => observe({ ...mutation(), killed: 2, mutants: 3 }, receipt)).toThrow(
      'Accepted mutation count differs from raw runner count',
    );
  },
  'multi-partition producer totals are never copied onto individual contours'() {
    const original = mutation();

    const report = {
      ...data.unknownMutation(),
      selected_partitions: ['main-host', 'main-runtime-timing'],
      partition_statuses: { 'main-host': { Killed: 722, Survived: 22 }, 'main-runtime-timing': { Killed: 1 } },
      killed: 720,
      mutants: 745,
      partition_source_bindings: [
        ...original.partition_source_bindings,
        { partition: 'main-runtime-timing', source_inputs: [] },
      ],
      runner_processes: [],
    };

    const attempts = observe(report, receipt);
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toMatchObject({ contour: 'main-host', killed: 722, mutants: 744 });
    expect(attempts[1]).toMatchObject({ contour: 'main-runtime-timing', killed: 1, mutants: 1 });

    for (const attempt of attempts) expect(attempt.confirmed_killed).toBeUndefined();
  },
  'compatible complete observations record a local maximum without claiming frozen or freshness acceptance'() {
    const snapshot = projected();
    const report = render(snapshot);
    expect(report).toContain(data.oneOfActive);
    expect(report).toContain('1/1 · 1/1 · 1/1 · 1/1');
    expect(report).toContain('2 / 2');
    expect(report).toContain('3/3 (pilot-pass; assertion-confirmed)');
    expect(report).toContain('Current freshness: unverified');
    expect(report).toContain('qualification: pending');
    expect(snapshot.attempts.map((row) => row.tool_fingerprint)).toEqual(['b'.repeat(64), 'c'.repeat(64)]);
  },
  'coverage and mutation pair remains recorded when the scoped frozen CRAP receipt is absent'() {
    const report = render(projected());
    expect(report).toContain(data.fullCoverage(1) + '.');
    expect(report).toContain(frozenPairs(0) + '.');
    expect(report).toContain(data.successfulPairs(1));
    expect(report).toContain(data.frozenTriples(0));
  },
  'compatible exact coverage, scoped frozen CRAP and assertion-confirmed mutation form a separate local triple'() {
    const c = coverage();

    const snapshot = merge(empty, [
      ...data.boundCoverage(c),
      ...observe(mutation(), receipt),
      ...observe(data.frozenCrap(c), receipt),
    ]);

    const report = render(snapshot);
    expect(select(snapshot, 'all', receipt.commit)).toHaveLength(data.activeCount);
    expect(select(snapshot, 'unclosed', receipt.commit).map((row) => row.name)).not.toContain('main-host');
    expect(select(snapshot, 'unclosed', 'a-new-source-commit')).toHaveLength(data.activeCount);
    expect(
      select(snapshot, 'all', receipt.commit).some((row) => ['static', 'retired'].includes(row.environment ?? '')),
    ).toBe(false);
    expect(report).toContain(data.successfulPairs(1));
    expect(report).toContain(data.frozenTriples(1));
    expect(report).toContain(data.fullCoverage(1) + '.');
    expect(report).toContain(frozenPairs(1) + '.');
    expect(report).toContain(
      'Historical complete local coverage + mutation + frozen CRAP closure: `coverage-1` + `mutation-1` + `coverage-1`.',
    );
    expect(report).toContain('Current freshness: unverified');
    expect(report).toContain('qualification: pending');
  },
  'historic unbound frozen proof is retained and enriched only by reimporting the same exact evidence'() {
    const coverageReport = coverage();
    const proof = data.frozenCrap(coverageReport);
    const [oldProof] = observe(proof, receipt);
    delete oldProof!.coverage_binding;
    const historic = merge(empty, [...observe(coverageReport, receipt), oldProof!]);
    expect(historic.attempts).toHaveLength(2);
    expect(render(historic)).toContain(frozenPairs(0) + '.');

    const observed = [...data.boundCoverage(coverageReport), ...observe(proof, receipt)];
    const recovered = merge(serializeContourProgress(historic), observed);
    expect(recovered.attempts).toHaveLength(2);
    expect(render(recovered)).toContain(frozenPairs(1) + '.');
    expect(merge(serializeContourProgress(recovered), observed)).toEqual(recovered);
    expect(() => merge(recovered, observe({ ...proof, manifest_sha256: 'f'.repeat(64) }, receipt))).toThrow(
      'Conflicting coverage report/manifest binding',
    );
  },
  'coverage and same-run frozen proof are visible while mutation remains open'() {
    const c = coverage();
    const snapshot = merge(empty, [...data.boundCoverage(c), ...observe(data.frozenCrap(c), receipt)]);
    const report = render(snapshot);
    expect(report).toContain(data.fullCoverage(1) + '.');
    expect(report).toContain(frozenPairs(1) + '.');
    expect(report).toContain(data.frozenTriples(0));
  },
  'partial coverage retains its denominator and cannot supply missing branches from another Source'() {
    const c = coverage();
    c.metrics[0]!.coverage.branches = { covered: 0, total: 1 };
    const report = render(projected(c));
    expect(report).toContain('1/1 · 1/1 · 1/1 · 0/1');
    expect(report).toContain(data.zeroOfActive);
  },
  'captured tests outside the declared executed selection do not establish contour completion'() {
    const c = coverage();
    c.test_inputs.push(data.digest('tests/other.test.ts'));
    c.test_selection.tests = ['tests/other.test.ts'];
    expect(render(projected(c))).toContain(data.zeroOfActive);
  },
  'a dependency may be classified as a focused tool and campaign Source with the same captured bytes'() {
    const c = coverage();
    c.tool_inputs.push(data.digest('src/contracts/envelopes.ts'));
    expect(render(projected(c))).toContain(data.oneOfActive);
  },
  'UNKNOWN with no executed mutants or process receipt retains historical completion and an unknown denominator'() {
    const report = mutation();
    Object.assign(report, {
      run_id: 'mutation-not-launched',
      status: 'unknown',
      effective_score: null,
      runner_processes: [],
      partition_statuses: {},
      partition_source_bindings: [{ partition: 'main-host', source_inputs: [] }],
    });

    const snapshot = merge(projected(), observe(report, { ...receipt, recorded_at: '2026-10-15T02:00:00.000Z' }));

    expect(snapshot.attempts.at(-1)!.mutants).toBeNull();
    expect(render(snapshot)).toContain('unknown (unknown)');
    expect(render(snapshot)).toContain(data.oneOfActive);
  },
  'merge is deterministic, idempotent and rejects changed results for an existing run'() {
    const snapshot = projected();
    expect(merge(snapshot, snapshot.attempts)).toEqual(snapshot);
    expect(merge(empty, [...snapshot.attempts].reverse())).toEqual(snapshot);
    const changed = structuredClone(snapshot.attempts[0]!);
    changed.max_cc = 99;
    expect(() => merge(snapshot, [changed])).toThrow('Conflicting contour run');
    const missingCommit = { ...snapshot.attempts[0]!, commit: 'not-captured' };
    const imported = merge(empty, [missingCommit]);
    expect(merge(imported, [snapshot.attempts[0]!]).attempts[0]!.commit).toBe('fixture-commit');
    expect(merge(snapshot, [missingCommit])).toEqual(snapshot);
    expect(() => merge(snapshot, [{ ...snapshot.attempts[0]!, commit: 'other' }])).toThrow(
      'Conflicting contour commit',
    );
  },
};
