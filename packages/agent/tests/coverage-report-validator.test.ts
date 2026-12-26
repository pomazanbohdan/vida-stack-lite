import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import z from 'zod';
import { linkFixturePath, replaceFixtureFile } from '../tooling/admission-gate-fixture.js';
import {
  assertCoverageSnapshotBytes,
  validateCoverageReport,
  validateHistoricalBaselineCoverageReport,
} from '../tooling/bun-coverage-report-validator.ts';
import { capturedModuleInputs } from '../tooling/bun-coverage-evidence.ts';
import { createSyntheticCoverageFixture, type SyntheticFixture } from './synthetic-coverage-fixture.ts';
import { expectRejection, rejectionReason } from './helpers/expect-rejection.ts';

const packageRoot = path.resolve(import.meta.dirname, '..');

const text = z.string();
const digestListSchema = z.array(z.object({ path: text, sha256: text }).catchall(z.json()));
const receiptSchema = z.object({ file: text, pid: z.number() });
const provider = 'tooling/bun-coverage-evidence.ts';
const mode = 'published-baseline-bun-native';
const encode = <T>(data: T) => Buffer.from(JSON.stringify(data));

function writeFixture(file: string, bytes: Buffer) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, bytes);
}

const reference = {
  schema: 'PublishedBaselineReference/v1',
  kind: 'measurement_admitted',
  suite_passed: false,
  quality_passed: false,
  failure_id: 'b549951/mutation-inventory-gap-37',
};

function testSha256(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

const syntheticHistoricalTests = [
  'tests/bun/host-state.test.mjs',
  'tests/bun/lifecycle-state.test.mjs',
  'tests/bun/persistent-session-handoff.test.mjs',
  'tests/bun-coverage.test.mjs',
];

const syntheticFixtureSubjects = [
  'tooling/coverage-gate.mjs',
  'tooling/crap-gate.mjs',
  'tooling/mutation-gate.mjs',
  'tooling/run-bun-native-coverage.mjs',
];

function syntheticHistoricalJunit(): Buffer {
  const failure = 'mutation inventory assigns every maintained source, including production CLIs, to a partition';
  const skip = 'Bun native coverage finalizes a durable report after the exact four-file command';

  const mismatch =
    '<failure type="AssertionError" message="Expected values to be strictly equal:&#10;&#10;1 !== 0&#10;"/>';

  const suites = syntheticHistoricalTests.map((file, fileIndex) => {
    const exceptional = file === 'tests/bun-coverage.test.mjs';
    const count = Number(exceptional);

    const cases = Array.from({ length: 72 }, (_, index) => {
      const entry = (name: string, outcome = '') =>
        `<testcase name="${name}" assertions="1" file="${file}">${outcome}</testcase>`;

      if (exceptional && index === 0) return entry(failure, mismatch);

      if (exceptional && index === 1) return entry(skip, '<skipped></skipped>');

      return entry(`synthetic-${fileIndex}-${index}`);
    }).join('');

    return `<testsuite name="${file}" file="${file}" tests="72" assertions="72" failures="${count}" skipped="${count}" errors="0">${cases}</testsuite>`;
  });

  return Buffer.from(
    `<?xml version="1.0"?><testsuites name="bun test" tests="288" assertions="288" failures="1" skipped="1" errors="0">${suites.join('')}</testsuites>`,
  );
}

function syntheticPublishedFixture(inputBytes: Map<string, Buffer>) {
  const entries = [...inputBytes]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([file, bytes]) => ({
      path: file,
      mode: '100644',
      blob_oid: createHash('sha1').update(`blob ${bytes.byteLength}\0`).update(bytes).digest('hex'),
      sha256: testSha256(bytes),
    }));

  return {
    schema: 'PublishedCoverageFixture/v1',
    commit: 'b5499511e64b2165a8c97ae3d2b455b25b1ac5b6',
    directory: 'published-fixture',
    inputs: entries,
  };
}

function syntheticFixtureChildren(
  runId: string,
  parentPid: number,
  fixtureRoot: string,
  published: ReturnType<typeof syntheticPublishedFixture>,
  executableSha: string,
) {
  const emptySha = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
  const inventoryOutputSha = '96eb4bf4b21263b198d39225d59d46e6ce1b750dfdb797f73b50ac6d1c92b476';

  const output = {
    representation: 'returned-text-utf8',
    bytes: 0,
    sha256: emptySha,
    truncated: false,
    available: true,
  };

  const children = syntheticFixtureSubjects.map((file, index) => {
    const inventory = file === 'tooling/mutation-gate.mjs';
    const digest = published.inputs.find((entry) => entry.path === file)?.sha256;

    if (!digest) throw new Error(`Synthetic published fixture input is missing: ${file}`);

    return {
      id: index + 1,
      command: 'bun',
      argv: inventory ? [file, '--inventory'] : [file],
      cwd: fixtureRoot,
      environment_sha256: 'a'.repeat(64),
      executable_path: path.resolve(process.execPath),
      executable_sha256: executableSha,
      entrypoint: { kind: 'file', value_sha256: digest, path: path.join(fixtureRoot, file) },
      pid: parentPid + index + 1,
      exit_code: inventory ? 1 : 0,
      signal: null,
      termination_request: null,
      terminal_observed: true,
      error_observed: false,
      inputs_stable: true,
      stdout: inventory ? { ...output, bytes: 10544, sha256: inventoryOutputSha } : output,
      stderr: output,
    };
  });

  return {
    schema: 'PublishedFixtureChildren/v1',
    scope: 'direct-child-process-api',
    run_id: runId,
    parent_pid: parentPid,
    fixture_fingerprint: testSha256(JSON.stringify(published)),

    launch_count: children.length,
    unsupported_calls: 0,
    complete: true,
    children,
  };
}

type Providers = 'missing' | 'legacy' | 'both' | 'foreign';

function preparePublishedInputs({ inputs, snapshotDirectory, child }: SyntheticFixture, providers: Providers) {
  const files = new Map<string, Buffer>();

  for (const source of inputs.sources) files.set(source.path, readFileSync(path.join(snapshotDirectory, source.path)));

  const tests = syntheticHistoricalTests.map((file) => {
    const bytes = Buffer.from(`synthetic selected test subject: ${file}\n`);
    files.set(file, bytes);
    writeFixture(path.join(snapshotDirectory, file), bytes);

    return { path: file, sha256: testSha256(bytes) };
  });

  for (const file of syntheticFixtureSubjects)
    files.set(file, Buffer.from(`synthetic published fixture subject: ${file}\n`));

  const published = syntheticPublishedFixture(files);
  const root = path.join(snapshotDirectory, published.directory);

  for (const [file, bytes] of files) writeFixture(path.join(root, file), bytes);

  const tools = inputs.tool_inputs.filter(({ path }) => path !== provider || providers === 'both');

  if (providers === 'both' && !tools.some((entry) => entry.path === provider))
    throw new Error('Synthetic current evidence provider is missing.');

  const loaded = digestListSchema
    .parse(child.loaded_inputs)
    .filter(({ path }) => path !== provider && !path.startsWith('tests/'));

  loaded.push(...tests);

  if (providers !== 'missing') {
    const bytes = Buffer.from('synthetic frozen legacy coverage evidence module');
    const legacy = { path: 'tooling/bun-coverage-evidence.mjs', sha256: testSha256(bytes) };
    tools.push(legacy);
    loaded.push(legacy);
    writeFixture(path.join(snapshotDirectory, legacy.path), bytes);
  }

  if (providers === 'foreign') loaded.push({ path: 'foreign/bun-coverage-evidence.mjs', sha256: 'f'.repeat(64) });
  child.loaded_inputs = loaded;
  tests.sort((a, b) => a.path.localeCompare(b.path));
  tools.sort((a, b) => a.path.localeCompare(b.path));

  return { published, root, tests, tools };
}

function bindPublishedInputs(fixture: SyntheticFixture, providers: Providers) {
  const { inputs, report, manifest, child } = fixture;
  const { published, root, tests, tools } = preparePublishedInputs(fixture, providers);
  const run = text.parse(report.run_id);
  const selection = { ...inputs.test_selection, mode, tests: syntheticHistoricalTests, published_fixture: published };
  const file = `coverage/bun-unified/runs/${run}/processes/suite.junit.xml`;
  const target = path.join(fixture.root, file);

  const metadata = {
    test_selection: selection,
    test_fingerprint: testSha256(encode({ selection, files: tests })),
    tool_fingerprint: testSha256(encode(tools)),
    module_inputs: capturedModuleInputs({ sources: inputs.sources, test_inputs: tests, tool_inputs: tools }),
    active_argv: ['bun', 'test', '--reporter=junit', '--reporter-outfile=' + target, ...syntheticHistoricalTests],
  };

  for (const owner of [report, manifest])
    Object.assign(owner, metadata, { tool_inputs: tools, tests: syntheticHistoricalTests, test_inputs: tests });
  Object.assign(child, metadata);
  child.published_fixture = published;
  const ordered = [...syntheticHistoricalTests, ...inputs.sources.map(({ path }) => path)];
  child.loaded_fixture_inputs = ordered.map((file) => {
    const entry = published.inputs.find((candidate) => candidate.path === file);

    if (!entry) throw new Error(`Synthetic published fixture input is missing: ${file}`);

    return { path: file, root_id: 'published_fixture', sha256: entry.sha256 };
  });
  child.fixture_children = syntheticFixtureChildren(
    run,
    z.number().parse(child.pid),
    root,
    published,
    text.parse(report.runtime_executable_sha256),
  );

  const junit = syntheticHistoricalJunit();
  writeFixture(target, junit);
  const [receipt] = z.tuple([receiptSchema]).parse(report.processes);
  report.published_reference = {
    ...reference,
    junit: { path: file, sha256: testSha256(junit), bytes: junit.length },
    inventory: { process_file: receipt.file, pid: receipt.pid, child_id: 3 },
  };
  const [shard] = z.tuple([z.object({ status: z.number() }).catchall(z.json())]).parse(report.shards);
  report.shards = [{ ...shard, status: 1 }];
  const bytes = encode(manifest);
  writeFileSync(path.join(fixture.root, text.parse(report.manifest_path)), bytes);
  report.manifest_sha256 = testSha256(bytes);
}

async function checkSynthetic(scenario: Providers | 'manifest drift', rejection?: RegExp) {
  const fixture = await createSyntheticCoverageFixture();
  const runtime = path.join(fixture.root, 'retained-runtime-fixture');

  try {
    if (scenario === 'manifest drift') {
      writeFileSync(runtime, 'synthetic runtime bytes');
      fixture.report.manifest_sha256 = '0'.repeat(64);
    } else {
      bindPublishedInputs(fixture, scenario);
      copyFileSync(process.execPath, runtime);
    }

    const reportBytes =
      scenario === 'manifest drift' ? fixture.reportBytes() : fixture.rewriteChildAndReceiptHash(() => {});

    const validation = validateHistoricalBaselineCoverageReport(fixture.reportPath, fixture.root, runtime, {
      reportBytes,
      requireFullCoverage: false,
    });

    if (rejection) return await expectRejection(validation, rejection);

    const result = await validation;
    expect(result.processes).toBe(1);
    expect(result.report.published_reference).toMatchObject(reference);
  } finally {
    fixture.remove();
  }
}

function runtimeFixture(kind: 'historical' | 'untrusted') {
  const historical = kind === 'historical';

  const root = mkdtempSync(path.join(os.tmpdir(), `coverage-${kind}-`));

  const run = historical ? '01234567-89ab-4def-89ab-0123456789ab' : '00000000-0000-0000-0000-000000000000';
  const folder = `coverage/bun-unified/runs/${run}`;
  const snapshot = folder + '/snapshot';
  const manifestRelative = folder + '/manifest.json';
  const manifestPath = path.join(root, manifestRelative);
  const reportPath = path.join(root, historical ? 'coverage-final.json' : 'untrusted-report.json');
  const runtimePath = path.join(root, 'retained-bun');
  const runtimeBytes = Buffer.from('synthetic retained Bun runtime bytes');
  const pin = historical ? Buffer.from('1.4.2\n') : readFileSync(path.join(packageRoot, '.bun-version'));
  const oldTool = Buffer.from('captured historical producer tooling; intentionally absent at package root');
  const tools = [{ path: provider, sha256: testSha256(oldTool) }];
  const selection = { mode, tests: [] };
  const runtime = { run_id: run, runtime_executable_sha256: historical ? testSha256(runtimeBytes) : '0'.repeat(64) };

  const closure = {
    source_fingerprint: testSha256('[]'),
    test_selection: selection,
    test_fingerprint: testSha256(encode({ selection, files: [] })),
    tool_fingerprint: testSha256(encode(tools)),
    module_inputs: tools,
    execution_scope: { kind: 'synthetic historical input closure' },
    active_argv: ['bun', 'test'],
  };

  const tests = { tests: [], test_inputs: [], tool_inputs: historical ? tools : [] };

  const manifestBytes = encode({
    schema: 'VidaBunCoverageRun/v1',
    ...runtime,
    ...(historical ? { ...closure, ...tests } : undefined),
    bun_version: pin.toString('utf8').trim(),
    snapshot_directory: snapshot,
    sources: [],
    source_maps: historical ? {} : [],
  });

  const published = {
    ...reference,
    junit: { path: folder + '/processes/suite.junit.xml', sha256: 'a'.repeat(64), bytes: 1 },
    inventory: { process_file: `${run}.bun-test.123.01234567-89ab-4def-89ab-0123456789ab.json`, pid: 123, child_id: 1 },
  };

  const reportBytes = encode({
    schema: 'VidaBunCoverageReport/v1',
    ...runtime,
    ...tests,
    ...(historical ? { ...closure, source_maps: {}, published_reference: published } : undefined),
    manifest_path: manifestRelative,
    manifest_sha256: testSha256(manifestBytes),
    sources: historical ? [] : [null],
    shards: [],
    processes: [],
    coverage: {},
  });

  if (historical) {
    writeFixture(path.join(root, snapshot, provider), oldTool);
    writeFileSync(runtimePath, runtimeBytes);
  }

  writeFixture(manifestPath, manifestBytes);
  writeFileSync(reportPath, reportBytes);
  writeFileSync(path.join(root, '.bun-version'), pin);

  return { root, reportPath, reportBytes, manifestPath, manifestBytes, runtimePath, runtimeBytes, pin };
}

test('snapshot byte guard covers both roots and rejects replacement despite readonly captured files', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'snapshot-byte-custody-'));

  const expected = {
    'src/fixture.ts': Buffer.from('current source'),
    'tooling/fixture.ts': Buffer.from('measurement tool'),
    'published-fixture/tests/unselected.test.mjs': Buffer.from('published unselected test'),
    'published-fixture/TESTING.md': Buffer.from('published resource'),
  };

  try {
    for (const [file, bytes] of Object.entries(expected)) {
      const target = path.join(root, file);
      mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, bytes, { mode: 0o400 });
    }

    const sidecar = path.join(root, 'published-fixture', '.TESTING.md.cas.lock');
    writeFileSync(sidecar, 'owned lock');
    expect(() => assertCoverageSnapshotBytes(root, expected)).not.toThrow();

    for (const [file, bytes] of Object.entries(expected)) {
      const target = path.join(root, file),
        replacement = target + '.replacement';

      writeFileSync(replacement, 'changed', { mode: 0o400 });
      replaceFixtureFile(replacement, target);
      expect(() => assertCoverageSnapshotBytes(root, expected)).toThrow(/differs from its snapshot/);
      writeFileSync(replacement, bytes, { mode: 0o400 });
      replaceFixtureFile(replacement, target);
    }

    rmSync(path.join(root, 'published-fixture', 'TESTING.md'));
    expect(() => assertCoverageSnapshotBytes(root, expected)).toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('decoded manifest shape and its SHA do not establish runtime or coverage provenance', async () => {
  const { root, reportPath, reportBytes, manifestPath, manifestBytes, pin } = runtimeFixture('untrusted');

  try {
    const caught = await rejectionReason(validateCoverageReport(reportPath, root));

    expect(caught).toBeInstanceOf(Error);

    expect(caught).toHaveProperty('message', 'Coverage report was not collected by the package-pinned Bun runtime.');
    expect(readFileSync(reportPath)).toEqual(reportBytes);
    expect(readFileSync(manifestPath)).toEqual(manifestBytes);
    expect(readFileSync(path.join(root, '.bun-version'))).toEqual(pin);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('public historical consumer retains shared manifest integrity denial', async () => {
  await checkSynthetic('manifest drift', /Coverage manifest fingerprint mismatch/u);
});

test('public historical consumer rejects explicit current-selection options', async () => {
  await expectRejection(
    validateHistoricalBaselineCoverageReport(
      '/unused/coverage-final.json',
      '/unused/package-root',
      '/unused/retained-bun',
      { testSelectionMode: 'current' },
    ),
    /cannot use the current test selection/u,
  );
});

async function expectRuntimeDenial(message: RegExp, prepare?: (fixture: ReturnType<typeof runtimeFixture>) => string) {
  const fixture = runtimeFixture('historical');

  try {
    const runtimePath = prepare ? prepare(fixture) : fixture.runtimePath;
    const validation = validateHistoricalBaselineCoverageReport(fixture.reportPath, fixture.root, runtimePath);
    await expectRejection(validation, message);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

test('public historical consumer binds the declared snapshot closure without archived producer tooling', async () => {
  await expectRuntimeDenial(/Current coverage cannot adopt historical reference admission/u);
});

test('synthetic historical selection accepts its single declared and observed legacy evidence provider', async () => {
  await checkSynthetic('legacy');
});

const ambiguousEvidence = /Coverage bootstrap role is missing or ambiguous: coverage evidence/u;

test('synthetic historical selection rejects an omitted legacy evidence bootstrap role', async () => {
  await checkSynthetic('missing', ambiguousEvidence);
});

test('synthetic historical selection rejects duplicate current and legacy evidence providers', async () => {
  await checkSynthetic('both', ambiguousEvidence);
});

test('synthetic historical selection rejects an unbound foreign same-basename bootstrap path', async () => {
  await checkSynthetic('foreign', /Coverage process loaded an unbound local input/u);
});

const runtimeMismatch = /not bound to its retained package-pinned Bun runtime/u;

test('public historical consumer rejects retained runtime hash drift', async () => {
  await expectRuntimeDenial(runtimeMismatch, ({ runtimePath, runtimeBytes }) => {
    writeFileSync(runtimePath, Buffer.concat([runtimeBytes, Buffer.from('changed')]));

    return runtimePath;
  });
});

test('public historical consumer rejects a symlinked retained runtime', async () => {
  await expectRuntimeDenial(/regular file, not a symlink/u, ({ root }) => {
    const link = path.join(root, 'runtime-link');
    linkFixturePath(link, path.join(root, 'coverage'));

    return link;
  });
});

test('public historical consumer rejects historical package pin drift', async () => {
  await expectRuntimeDenial(runtimeMismatch, ({ root, runtimePath }) => {
    writeFileSync(path.join(root, '.bun-version'), '1.4.3\n');

    return runtimePath;
  });
});
