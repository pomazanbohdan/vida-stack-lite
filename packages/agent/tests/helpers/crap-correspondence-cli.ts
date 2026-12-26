import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  captureRuntimeInputClosure,
  coverageToolInputs,
  instrumentSource,
  sha256,
} from '../../tooling/bun-coverage-evidence.ts';
import { functionInventory } from '../../tooling/function-inventory.js';
import { prepareCrapRuntimeFixture } from './crap-gate-fixture.ts';
import { linkCoverageDependencies } from './coverage-fixture.ts';

const packageRoot = fileURLToPath(new URL('../../', import.meta.url));

const tools = new Map(
  coverageToolInputs
    .filter((file) => file.startsWith('tooling/'))
    .map((file) => [file, readFileSync(path.join(packageRoot, file))]),
);

await captureRuntimeInputClosure(packageRoot, [...tools.keys()], [], [], tools);

function unitCoverage(file: string, source: string) {
  const original = instrumentSource(file, source).fileCoverage;
  const data = structuredClone(original);

  for (const counters of [data.s, data.f]) for (const id of Object.keys(counters)) counters[id] = 1;

  for (const values of Object.values(data.b)) values.fill(1);

  return { original, data };
}

function write(target: string, value: string | Uint8Array) {
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, value);
}

function prepareSources(root: string, scenario: string) {
  const candidate = path.join(root, 'packages/agent');
  const baseline = path.join(root, 'baseline/packages/agent');
  const oldFile = 'src/old.ts';

  const file = ['plan-byte-swap', 'uncovered', 'frozen-ceiling', 'missing-map', 'baseline-cc-drift'].includes(scenario)
    ? oldFile
    : 'src/new.ts';

  const source = 'export function compute(): number { return 1; }\n';

  const newSource =
    scenario === 'removal'
      ? 'export function added(): number { return 1; }\n'
      : scenario === 'frozen-ceiling'
        ? 'export function compute(flag: boolean): number { if (flag) return 1; else return 2; }\n'
        : source;

  const oldRow = functionInventory(source, oldFile)[0];
  const newRow = functionInventory(newSource, file)[0];

  if (!oldRow || !newRow) throw new Error('Missing owned unit function.');

  for (const [relative, bytes] of tools) write(path.join(candidate, relative), bytes);
  write(path.join(candidate, 'package.json'), JSON.stringify({ type: 'module', files: ['src/**'] }));
  write(path.join(candidate, 'bunfig.toml'), '[test]\n');
  write(path.join(candidate, file), newSource);
  linkCoverageDependencies(candidate, packageRoot);

  return { candidate, baseline, oldFile, file, source, newSource, oldRow, newRow };
}

export function runCorrespondence(root: string, scenario: string) {
  const { candidate, baseline, oldFile, file, source, newSource, oldRow, newRow } = prepareSources(root, scenario);
  const baselineFile = path.join(baseline, oldFile);
  const candidateFile = path.join(candidate, file);
  const { original, data: currentData } = unitCoverage(candidateFile, newSource);
  const testFile = 'tests/unit.test.ts';
  const testSource = '// controlled selected input, not a real executed baseline\n';

  const oldInputs = {
    sources: [{ path: oldFile, sha256: sha256(source) }],
    tests: [testFile],
    test_inputs: [{ path: testFile, sha256: sha256(testSource) }],
    tool_inputs: [],
    source_fingerprint: 'unit-source',
    test_fingerprint: 'unit-test',
    tool_fingerprint: 'unit-tool',
    test_selection: { mode: 'published-baseline-bun-native', tests: [testFile] },
    input_bytes: {},
  };

  const baselineReport = {
    ...oldInputs,
    coverage: { [baselineFile]: unitCoverage(baselineFile, source).data },
  };

  const baselinePath = path.join(baseline, 'coverage/bun-unified/coverage-final.json');
  const baselineBytes = JSON.stringify(baselineReport);
  write(baselinePath, baselineBytes);

  if (scenario === 'uncovered') currentData.f['0'] = 0;

  const currentReport = {
    ...oldInputs,
    schema: 'unit-only',
    run_id: 'unit-only',
    coverage: { [candidateFile]: currentData },
  };

  const currentInputs = { ...oldInputs, input_bytes: { [file]: newSource } };
  const { runtimeScenario, retainedRuntimePath, runtimeReference } = prepareCrapRuntimeFixture(scenario, root);

  const ceiling = scenario === 'baseline-cc-drift' ? 2 : 1;
  const removal = scenario === 'removal';

  const plan = {
    schema: 'VidaCrapBudgetPlan/v1',
    baseline_ref: 'b549951',
    baseline_coverage_report_ref: path.relative(root, baselinePath),
    baseline_coverage_report_sha256: sha256(baselineBytes),
    baseline_runtime_executable_ref: runtimeReference,
    baseline_functions: removal
      ? []
      : [
          {
            identity: oldRow.identity,
            current_identity: newRow.identity,
            baseline_complexity: ceiling,
            baseline_coverage: 1,
            baseline_crap: ceiling,
            max_complexity: ceiling,
            max_crap: ceiling,
            rationale: 'reviewed unit correspondence',
          },
        ],
    new_functions: removal
      ? [{ identity: newRow.identity, max_complexity: 1, max_crap: 1, rationale: 'reviewed unit addition' }]
      : [],
    removed_functions: removal ? [{ identity: oldRow.identity, rationale: 'reviewed unit removal' }] : [],
    new_sources: file === oldFile ? [] : [{ path: file, rationale: 'reviewed unit source addition' }],
    removed_sources: file === oldFile ? [] : [{ path: oldFile, rationale: 'reviewed unit source removal' }],
  };

  const planPath = path.join(root, 'unit-plan.json');
  const planBytes = JSON.stringify(plan);
  write(planPath, planBytes);

  const payload = {
    root,
    currentFile: file,
    baselinePath,
    oldInputs,
    currentInputs,
    baselineReport,
    currentReport,
    canonicalSourceMaps: scenario === 'missing-map' ? {} : { [candidateFile]: original },
    planPath,
    runtimeScenario,
    expectedHistoricalRuntimePath: scenario === 'runtime-valid' ? retainedRuntimePath : null,
    replacement: JSON.stringify({ ...plan, schema: 'changed-after-plan-read' }),
    swap: scenario === 'plan-byte-swap',
    gitFiles: { 'package.json': JSON.stringify({ files: ['src/**'] }), [oldFile]: source, [testFile]: testSource },
  };

  write(path.join(candidate, 'unit-payload.json'), JSON.stringify(payload));
  const preload = path.join(candidate, 'unit-preload.ts');
  write(preload, preloadSource);

  const result = spawnSync(process.execPath, ['--preload', preload, path.join(candidate, 'tooling/crap-gate.ts')], {
    cwd: candidate,
    encoding: 'utf8',
    timeout: 20_000,
    maxBuffer: 1024 * 1024,
    env: { ...process.env, BUN_OPTIONS: '', VIDA_BUN_COVERAGE_ROOT: candidate, VIDA_CRAP_BUDGET_PLAN: planPath },
  });

  write(path.join(root, 'child.stdout'), result.stdout);
  write(path.join(root, 'child.stderr'), result.stderr);

  const calls = (name: 'git' | 'historical-runtime') =>
    readFileSync(path.join(candidate, 'unit-' + name + '-calls.json'), 'utf8');

  return { result, calls, oldFile, oldRow, newRow, plan, planBytes, baselineBytes, payload };
}

const preloadSource = `import { mock } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const data = JSON.parse(readFileSync(new URL('./unit-payload.json', import.meta.url), 'utf8'));
const gitCalls = new Map<string, number>();
const historicalRuntimeCalls: string[] = [];
const actual = await import('node:child_process');
const inventoryPath = fileURLToPath(new URL('./tooling/maintained-source-inventory.ts', import.meta.url));
const actualInventory = await import(inventoryPath);
mock.module(inventoryPath, () => ({ ...actualInventory, maintainedSourceInventory() {
  return { mutationSources: [data.currentFile] };
} }));
mock.module('node:child_process', () => ({ ...actual, spawnSync(command: string, args: string[], options: {encoding?: string}) {
  if (command !== 'git') throw new Error('Unexpected unit command: ' + command);
  const key = JSON.stringify(args); gitCalls.set(key, (gitCalls.get(key) ?? 0) + 1);
  let text: string;
  if (args[0] === 'rev-parse') text = args.includes('--show-toplevel') ? data.root + '\\n' : 'b549951-unit-commit\\n';
  else if (args[0] === 'ls-tree') text = args.includes('packages/agent/tests') ? 'packages/agent/tests/unit.test.ts\\n' : 'packages/agent/src/old.ts\\n';
  else if (args[0] === 'show') {
    const relative = args[1]!.replace('b549951:packages/agent/', '');
    if (relative === 'src/new.ts') return { status: 128, signal: null, stdout: Buffer.alloc(0), stderr: 'path does not exist in b549951' };
    if (!(relative in data.gitFiles)) throw new Error('Unexpected unit Git input: ' + relative);
    text = data.gitFiles[relative];
  } else throw new Error('Unexpected unit Git operation.');
  return { status: 0, signal: null, stdout: options.encoding === 'utf8' ? text : Buffer.from(text), stderr: '' };
} }));
mock.module(fileURLToPath(new URL('./tooling/bun-coverage-report-validator.ts', import.meta.url)), () => ({ async validateCoverageReport(reportPath: string) {
  if (reportPath === data.baselinePath) {
    if (data.swap) writeFileSync(data.planPath, data.replacement);
    return { report: data.baselineReport, coverage: data.baselineReport.coverage, inputs: data.oldInputs };
  }
  return { report: data.currentReport, coverage: data.currentReport.coverage, canonical_source_maps: data.canonicalSourceMaps, inputs: { ...data.currentInputs, input_bytes: Object.fromEntries(Object.entries(data.currentInputs.input_bytes).map(([file, text]) => [file, Buffer.from(text as string)])) } };
}, async validateHistoricalBaselineCoverageReport(reportPath: string, _packageRoot: string, runtimePath: string) {
  historicalRuntimeCalls.push(runtimePath);
  if (reportPath !== data.baselinePath) throw new Error('Historical runtime override used for the wrong report.');
  return { report: data.baselineReport, coverage: data.baselineReport.coverage, inputs: data.oldInputs };
} }));
process.on('exit', () => {
  writeFileSync(new URL('./unit-git-calls.json', import.meta.url), JSON.stringify([...gitCalls]));
  writeFileSync(new URL('./unit-historical-runtime-calls.json', import.meta.url), JSON.stringify(historicalRuntimeCalls));
});
`;
