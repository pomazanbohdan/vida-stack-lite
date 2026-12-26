import path from 'node:path';
import { expect } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {
  contourAttempts as observe,
  mergeContourProgress as merge,
  renderContourProgress as render,
} from '../../tooling/contour-progress.ts';
import { runContourProgress as run } from '../../tooling/contour-progress-cli.ts';
import { mutationPartitions } from '../../tooling/mutation-partitions.ts';
import * as data from './contour-progress-fixture.ts';

const { digest, receipt, empty, unclosedCoverage, coverage, frozenCrap } = data;

function retainedRunObservation() {
  const [attempt] = observe(coverage(), receipt);
  const sources = [digest('bin/run.ts')];
  const tests = ['tests/bun-cache-routing.test.ts', 'tests/run-entrypoint.test.ts'].map((file) => digest(file));

  const tools = [
    {
      path: 'tooling/mutation-partitions.ts',
      sha256: '1208186ac2f4db19f91811e675ebf54223aed63bb4a0bdcebe889ada1a52ba2b',
    },
  ];

  return {
    ...attempt!,
    contour: 'bun-cli-run',
    sources,
    tests,
    tools,
    closure: [...sources, ...tests, ...tools],
    selected_tests: tests,
    coverage_binding: { report_sha256: 'b'.repeat(64), manifest_sha256: 'c'.repeat(64) },
  };
}

export const cases = {
  'session scope evolution preserves historical reports and rejects incomplete successor selection'() {
    const registry = mutationPartitions({ includeRetired: true });
    const previous = registry.find((row) => row.name === 'bun-session-handoff')!;
    const current = mutationPartitions().find((row) => row.name === 'bun-session-handoff-v2')!;
    expect(previous.environment).toBe('retired');
    expect(previous.sources).toHaveLength(3);
    expect(current.sources).toEqual([
      'src/orchestration/local-source-authorization-reference.ts',
      ...previous.sources!,
    ]);
    expect(current.tests).toEqual(previous.tests);

    const reportFor = (partition: typeof previous) => {
      const base = coverage();

      return {
        ...base,
        run_id: 'scope-' + partition.name,
        manifest_sha256: 'c'.repeat(64),
        sources: partition.sources!.map((file) => digest(file)),
        module_inputs: partition.sources!.map((file) => digest(file)),
        test_inputs: partition.tests!.map((file) => digest(file)),
        test_selection: { contour: partition.name, tests: partition.tests! },
        metrics: partition.sources!.map((file) => ({
          ...base.metrics[0]!,
          file,
          functions: [{ ...base.metrics[0]!.functions[0]!, identity: file + '#fixture' }],
        })),
      };
    };

    const prior = reportFor(previous);
    const historical = merge(empty, observe(prior, receipt, 'd'.repeat(64)));
    expect(merge(historical, []).attempts).toEqual(historical.attempts);
    expect(render(historical)).toContain('bun-session-handoff (retired)');
    expect(render(historical)).toContain('| bun-session-handoff-v2 | unknown');
    expect(unclosedCoverage(historical)).toContain(current.name);
    expect(() =>
      observe({ ...prior, test_selection: { ...prior.test_selection, contour: current.name } }, receipt),
    ).toThrow('Contour Source selection differs');
    const successor = reportFor(current);
    expect(() =>
      observe({ ...successor, test_selection: { ...successor.test_selection, contour: previous.name } }, receipt),
    ).toThrow('Contour Source selection differs');
    const complete = merge(historical, observe(successor, receipt, 'e'.repeat(64)));
    expect(complete.attempts).toHaveLength(2);
    expect(unclosedCoverage(complete)).not.toContain(current.name);
    expect(merge(complete, observe(successor, receipt, 'e'.repeat(64)))).toEqual(complete);
    expect(() =>
      merge(complete, [{ ...complete.attempts.find((row) => row.contour === current.name)!, status: 'changed' }]),
    ).toThrow('Conflicting contour run');
  },
  'retired governance observations survive the split without closing the new active contour'() {
    const prior = coverage();
    const old = mutationPartitions({ includeRetired: true }).find((row) => row.name === 'main-governance')!;
    const source = 'src/governance/edictum-boundary.ts';
    prior.test_selection = { contour: old.name, tests: [...old.tests!] };
    prior.sources = [digest(source)];
    prior.module_inputs = [digest(source)];
    prior.test_inputs = old.tests!.map((file) => digest(file));
    prior.metrics[0]!.file = source;
    const attempts = observe(prior, receipt);
    const snapshot = merge(empty, attempts);
    expect(snapshot.attempts[0]?.accepted).toBe(true);
    const rendered = render(snapshot);
    expect(rendered).toContain('main-governance (retired)');
    expect(rendered).toContain('| main-governance-validation | unknown');
    expect(rendered).toContain(data.zeroOfActive);
    expect(() =>
      merge(empty, [
        {
          ...attempts[0]!,
          sources: [digest(source), digest('src/governance/workflow-approval-consumption-contract.ts')],
        },
      ]),
    ).toThrow('Contour Source selection differs');

    const owners = mutationPartitions().filter((row) =>
      row.sources?.includes('src/governance/workflow-approval-consumption-contract.ts'),
    );

    expect(owners.map((row) => row.name)).toEqual(['main-governance-validation']);
  },
  'installer and release have disjoint active scopes and preserve the original observation'() {
    const active = mutationPartitions();
    const installer = active.find((row) => row.name === 'bun-cli-installer')!;
    const release = active.find((row) => row.name === 'bun-cli-release')!;

    const original = mutationPartitions({ includeRetired: true }).find(
      (row) => row.name === 'bun-cli-release-and-installation',
    )!;

    expect(installer.sources).toEqual(['bin/install.ts']);
    expect(installer.tests).toEqual(['tests/install-toolchain.test.ts']);
    expect(release.tests).toEqual(original.tests);
    expect(original.sources).toEqual([...installer.sources!, ...release.sources!]);
    expect(active.filter((row) => row.sources?.includes('bin/install.ts')).map((row) => row.name)).toEqual([
      installer.name,
    ]);

    const previous = coverage();
    previous.test_selection = { contour: original.name, tests: original.tests! };
    previous.sources = original.sources!.map((file) => digest(file));
    previous.module_inputs = previous.sources;
    previous.test_inputs = original.tests!.map((file) => digest(file));
    previous.metrics = original.sources!.map((file) => ({
      ...previous.metrics[0]!,
      file,
      functions: [{ ...previous.metrics[0]!.functions[0]!, identity: file + '#fixture' }],
    }));
    const snapshot = merge(empty, observe(previous, receipt));
    expect(render(snapshot)).toContain('bun-cli-release-and-installation (retired)');
    expect(unclosedCoverage(snapshot)).toContain(installer.name);
    expect(() =>
      observe({ ...previous, test_selection: { contour: installer.name, tests: installer.tests! } }, receipt),
    ).toThrow('Contour Source selection differs');
  },
  'zero evidence keeps canonical static and executable contours visible as unknown'() {
    const report = render(merge(empty, []));
    const partitions = mutationPartitions();

    for (const partition of partitions) expect(report).toContain('| ' + partition.name + ' |');
    expect(report).toContain('**0/' + partitions.filter((row) => row.environment !== 'static').length + '**');
    expect(report).toContain('N/A: static exports');
    expect(report).toContain('exact coverage qualification');
  },
  'retired coverage retains its owner status and is idempotent historical evidence'() {
    const original = observe(data.retiredCoverage(), receipt);
    expect(original).toHaveLength(1);
    expect(original[0]).toMatchObject({ contour: 'main-contracts', status: 'focused-diagnostic', accepted: true });
    const before = structuredClone(original);
    const snapshot = merge(empty, original);
    const replay = merge(snapshot, observe(data.retiredCoverage(), receipt));
    expect(replay).toEqual(snapshot);
    expect(replay.attempts).toEqual(before);
    const report = render(replay);
    expect(report).toContain('main-contracts (retired)');
    expect(report).toContain('focused-diagnostic; owner accepted locally');
    expect(report).toContain('Child results never synthesize a parent result');
    expect(report).toContain(data.zeroOfActive);
    const conflict = structuredClone(before);
    conflict[0]!.status = 'changed';
    expect(() => merge(snapshot, conflict)).toThrow(/Conflicting/);
  },
  'a historical full selection cannot close the expanded Host coverage campaign'() {
    const host = mutationPartitions().find(({ name }) => name === 'bun-host-state');

    if (!host?.tests || !host.sources) throw new Error('Host contour is missing.');
    const [record] = data.boundCoverage(coverage());

    if (!record) throw new Error('Coverage fixture is missing.');

    const sources = host.sources.map((file) => digest(file)),
      tests = ['tests/bun/host-state.test.ts', 'tests/stopped-source-capture.test.ts'].map((file) => digest(file)),
      prior = {
        ...record,
        contour: host.name,
        sources,
        tests,
        closure: [...sources, ...tests, ...record.tools],
        selected_tests: tests,
        selection_complete: true,
      },
      history = merge(empty, [prior]);

    expect(history.attempts).toEqual([prior]);
    expect(unclosedCoverage(history)).toContain(host.name);

    const currentTests = host.tests.map((file) => digest(file));

    const finished = merge(history, [
      {
        ...prior,
        run_id: 'expanded-host-run',
        tests: currentTests,
        closure: [...sources, ...currentTests, ...prior.tools],
        selected_tests: currentTests,
      },
    ]);

    expect(unclosedCoverage(finished)).not.toContain(host.name);
  },
  'snapshot import retains the old selection of a reused contour name without closing its current campaign'() {
    const attempt = retainedRunObservation();
    const root = mkdtempSync(path.join(tmpdir(), 'contour-history-'));

    try {
      const input = path.join(root, 'retained.json');
      data.jsonFile(input, { ...empty, attempts: [attempt] });
      const output = path.join(root, 'published');
      const args = ['--snapshot', input, '--output', output];
      run(args, root);
      const json = path.join(output, 'CONTOUR-STATUS.json');
      const markdown = path.join(output, 'CONTOUR-STATUS.md');
      const bytes = readFileSync(json, 'utf8');
      const report = readFileSync(markdown, 'utf8');
      const snapshot = merge(JSON.parse(bytes), []);
      expect(snapshot.attempts).toEqual([attempt]);
      expect(report.endsWith('\n\n')).toBe(false);
      expect(report).toContain('bun-cli-run-retired (retired)');
      expect(report).toContain('| bun-cli-run | unknown |');
      expect(report).toContain(data.zeroOfActive);
      expect(unclosedCoverage(snapshot)).toContain('bun-cli-run');
      run(args, root);
      expect(readFileSync(json, 'utf8')).toBe(bytes);
      expect(readFileSync(markdown, 'utf8')).toBe(report);
    } finally {
      rmSync(root, { recursive: true });
    }
  },
  'a reused contour name cannot import mismatched historical registry, Source, or executed-test bindings'() {
    const attempt = retainedRunObservation();
    const bunCliRun = mutationPartitions().find(({ name }) => name === 'bun-cli-run');

    if (!bunCliRun?.tests || !bunCliRun.sources) throw new Error('bun-cli-run partition is missing.');

    const currentSources = bunCliRun.sources.map((file) => digest(file));
    const currentTools = [digest('tooling/mutation-partitions.ts', 'd')];
    expect(() => merge(empty, [{ ...attempt, tools: currentTools }])).toThrow(/Source selection/);
    expect(() => merge(empty, [{ ...attempt, sources: currentSources }])).toThrow(/Source selection/);
    expect(() => merge(empty, [{ ...attempt, selected_tests: attempt.tests.slice(1) }])).toThrow(
      /executed tests differ/,
    );

    const currentTests = bunCliRun.tests.map((file) => digest(file));

    const current = {
      ...attempt,
      run_id: 'current-run',
      sources: currentSources,
      tests: currentTests,
      closure: [...currentSources, ...currentTests, ...currentTools],
      selected_tests: currentTests,
      tools: currentTools,
    };

    const mixed = merge(empty, [attempt, current]);
    expect(mixed.attempts).toHaveLength(2);
    expect(unclosedCoverage(mixed)).not.toContain('bun-cli-run');
    expect(render(mixed)).toContain(data.oneOfActive);
  },
  'a retired complete pair and frozen proof never close either active child'() {
    const c = data.retiredCoverage();
    const m = data.mutation();
    m.source_inputs = structuredClone(c.sources);
    m.selected_partitions = ['main-contracts'];
    m.test_inputs = structuredClone(c.test_inputs);
    m.partition_source_bindings = [
      {
        partition: 'main-contracts',
        tests: [...c.test_selection.tests],
        source_inputs: structuredClone(c.sources),
      },
    ];

    const legacy = {
      ...m,
      partition_statuses: { 'main-contracts': { Killed: 3 } },
      runner_processes: m.runner_processes.map((row) => ({ ...row, partition: 'main-contracts' })),
    };

    const frozen = frozenCrap(c);

    const crap = {
      ...frozen,
      contour: 'main-contracts',
      original_sources: structuredClone(c.sources),
      functions: [
        ...frozen.functions,
        { ...frozen.functions[0]!, identity: 'original#second', current_identity: 'current#second' },
      ],
    };

    const observations = [...observe(c, receipt), ...observe(legacy, receipt), ...observe(crap, receipt)];

    expect(observations.every((row) => row.accepted)).toBe(true);
    const snapshot = merge(empty, observations);
    expect(merge(snapshot, observations)).toEqual(snapshot);
    const report = render(snapshot);
    expect(report).toContain(data.zeroOfActive);
    expect(report).toContain('scoped-proof-pass; owner accepted locally');
    expect(report).toContain('pilot-pass; owner accepted locally');
    expect(report).not.toContain('local triple recorded');
    const unknown = { ...legacy, run_id: 'mutation-unknown', status: 'unknown', effective_score: 0 };
    const failed = observe(unknown, receipt);
    expect(failed[0]).toMatchObject({ status: 'unknown', accepted: false });
    const after = merge(snapshot, failed);
    expect(after.attempts.slice(0, observations.length)).toEqual(snapshot.attempts);
    expect(render(after)).toContain('3/3 (unknown; raw runner Killed; unqualified)');
  },
};
