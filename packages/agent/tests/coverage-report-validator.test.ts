import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

const packageRoot = fileURLToPath(new URL('../', import.meta.url));

const text = z.string();
const number = z.number();
const json = z.json();
const record = z.record(text, json);
const digest = { path: text, sha256: text };
const digestListSchema = z.array(z.object(digest).catchall(json));

const common = {
  schema: text,
  run_id: text,
  runtime_executable_sha256: text,
  source_fingerprint: text,
  test_fingerprint: text,
  tool_fingerprint: text,
  sources: digestListSchema,
  test_selection: record,
  module_inputs: digestListSchema,
  execution_scope: z.object({ kind: text }).catchall(json),
  active_argv: z.array(text),
};

const snapshot = {
  ...common,
  tests: z.array(text),
  test_inputs: digestListSchema,
  tool_inputs: digestListSchema,
  source_maps: record,
};

const manifestSchema = z
  .object({
    ...snapshot,
    bun_version: text,
    snapshot_directory: text,
    instrumented_sources: z
      .array(z.object({ path: text, source_sha256: text, artifact_path: text, artifact_sha256: text }).catchall(json))
      .optional(),
  })
  .catchall(json);

const referenceSchema = z
  .object({
    schema: text,
    kind: text,
    suite_passed: z.boolean(),
    quality_passed: z.boolean(),
    failure_id: text,
    junit: z.object({ ...digest, bytes: number }).catchall(json),
    inventory: z.object({ process_file: text, pid: number, child_id: number }).catchall(json),
  })
  .catchall(json);

const reportSchema = z
  .object({
    ...snapshot,
    manifest_path: text,
    manifest_sha256: text,
    shards: z.array(
      z
        .object({ shard_id: text, status: number, signal: z.null(), error: z.null(), unknown: z.boolean() })
        .catchall(json),
    ),
    processes: z.array(z.object({ file: text, pid: number, shard_id: text, sha256: text }).catchall(json)),
    coverage: json,
    published_reference: referenceSchema.optional(),
  })
  .catchall(json);

const publishedSchema = z
  .object({
    schema: text,
    commit: text,
    directory: text,
    inputs: z.array(z.object({ ...digest, mode: text, blob_oid: text }).catchall(json)),
  })
  .catchall(json);

const childSchema = z
  .object({
    ...common,
    shard_id: text,
    pid: number,
    preload_input: z.object(digest).catchall(json),
    external_module_inputs: z.array(json),
    loaded_inputs: digestListSchema,
    coverage: json,
    published_fixture: publishedSchema.optional(),
    loaded_fixture_inputs: z.array(z.object({ ...digest, root_id: text }).catchall(json)).optional(),
    fixture_children: json.optional(),
  })
  .catchall(json);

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
  const suites = syntheticHistoricalTests
    .map((file, fileIndex) => {
      const cases = Array.from({ length: 72 }, (_, index) => {
        const fileFailure = file === 'tests/bun-coverage.test.mjs' && index === 0;
        const fileSkip = file === 'tests/bun-coverage.test.mjs' && index === 1;

        const name = fileFailure
          ? 'mutation inventory assigns every maintained source, including production CLIs, to a partition'
          : fileSkip
            ? 'Bun native coverage finalizes a durable report after the exact four-file command'
            : `synthetic-${fileIndex}-${index}`;

        const outcome = fileFailure
          ? '<failure type="AssertionError" message="Expected values to be strictly equal:&#10;&#10;1 !== 0&#10;"/>'
          : fileSkip
            ? '<skipped></skipped>'
            : '';

        return `<testcase name="${name}" assertions="1" file="${file}">${outcome}</testcase>`;
      }).join('');

      const failures = file === 'tests/bun-coverage.test.mjs' ? 1 : 0;
      const skipped = failures;

      return `<testsuite name="${file}" file="${file}" tests="72" assertions="72" failures="${failures}" skipped="${skipped}" errors="0">${cases}</testsuite>`;
    })
    .join('');

  return Buffer.from(
    `<?xml version="1.0"?><testsuites name="bun test" tests="288" assertions="288" failures="1" skipped="1" errors="0">${suites}</testsuites>`,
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

type BootstrapOptions = { includeLegacyProvider?: boolean; includeCurrentProvider?: boolean };

function preparePublishedInputs(
  fixture: SyntheticFixture,
  options: BootstrapOptions,
  report: z.infer<typeof reportSchema>,
  child: z.infer<typeof childSchema>,
) {
  const sources = report.sources;
  const fixtureBytes = new Map<string, Buffer>();

  for (const source of sources)
    fixtureBytes.set(source.path, readFileSync(path.join(fixture.snapshotDirectory, ...source.path.split('/'))));

  const testInputBytes = new Map(
    syntheticHistoricalTests.map((file) => [file, Buffer.from(`synthetic selected test subject: ${file}\n`)]),
  );

  for (const [file, bytes] of testInputBytes) {
    writeFixture(path.join(fixture.snapshotDirectory, file), bytes);
    fixtureBytes.set(file, bytes);
  }

  for (const file of syntheticFixtureSubjects)
    fixtureBytes.set(file, Buffer.from(`synthetic published fixture subject: ${file}\n`));
  const publishedFixture = syntheticPublishedFixture(fixtureBytes);
  const fixtureRoot = path.join(fixture.snapshotDirectory, publishedFixture.directory);

  for (const [file, bytes] of fixtureBytes) writeFixture(path.join(fixtureRoot, file), bytes);

  const testInputs = [...testInputBytes].map(([file, bytes]) => ({ path: file, sha256: testSha256(bytes) }));
  const loadedTests = [...testInputs];
  testInputs.sort((left, right) => left.path.localeCompare(right.path));
  const originalTools = report.tool_inputs;
  const evidenceTs = 'tooling/bun-coverage-evidence.ts';
  const evidenceMjs = 'tooling/bun-coverage-evidence.mjs';
  const tools = originalTools.filter((entry) => entry.path !== evidenceTs);
  const legacyBytes = Buffer.from('synthetic frozen legacy coverage evidence module');

  if (options.includeCurrentProvider) {
    const currentProvider = originalTools.find((entry) => entry.path === evidenceTs);

    if (!currentProvider) throw new Error('Synthetic current evidence provider is missing.');
    tools.push(currentProvider);
  }

  const legacyDigest = testSha256(legacyBytes);

  if (options.includeLegacyProvider) tools.push({ path: evidenceMjs, sha256: legacyDigest });
  tools.sort((left, right) => left.path.localeCompare(right.path));
  const modules = capturedModuleInputs({ sources, test_inputs: testInputs, tool_inputs: tools });
  const loadedInputs = child.loaded_inputs.filter(({ path }) => path !== evidenceTs && !path.startsWith('tests/'));
  loadedInputs.push(...loadedTests);

  if (options.includeLegacyProvider) {
    loadedInputs.push({ path: evidenceMjs, sha256: legacyDigest });
    writeFixture(path.join(fixture.snapshotDirectory, evidenceMjs), legacyBytes);
  }

  child.loaded_inputs = loadedInputs;

  return { publishedFixture, fixtureRoot, testInputs, tools, modules };
}

async function withBootstrap(
  options: BootstrapOptions,
  check: (validation: ReturnType<typeof validateHistoricalBaselineCoverageReport>) => Promise<void>,
  change?: Parameters<SyntheticFixture['rewriteChildAndReceiptHash']>[0],
) {
  const fixture = await createSyntheticCoverageFixture();

  try {
    const report = reportSchema.parse(fixture.report);
    const manifest = manifestSchema.parse(fixture.manifest);
    const child = childSchema.parse(fixture.child);

    const { publishedFixture, fixtureRoot, testInputs, tools, modules } = preparePublishedInputs(
      fixture,
      options,
      report,
      child,
    );

    const selection = {
      ...report.test_selection,
      mode: 'published-baseline-bun-native',
      tests: syntheticHistoricalTests,
      published_fixture: publishedFixture,
    };

    const activeArgv = ['bun', 'test', '--reporter=junit'];
    const runRelative = `coverage/bun-unified/runs/${report.run_id}`;
    const junitRelative = `${runRelative}/processes/suite.junit.xml`;
    const junitAbsolute = path.join(fixture.root, ...junitRelative.split('/'));
    activeArgv.push('--reporter-outfile=' + junitAbsolute, ...syntheticHistoricalTests);

    const metadata = {
      test_selection: selection,
      test_fingerprint: testSha256(JSON.stringify({ selection, files: testInputs })),
      tool_fingerprint: testSha256(JSON.stringify(tools)),
      module_inputs: modules,
      active_argv: activeArgv,
    };

    for (const owner of [report, manifest])
      Object.assign(owner, metadata, { tool_inputs: tools, tests: syntheticHistoricalTests, test_inputs: testInputs });
    Object.assign(child, metadata);

    child.published_fixture = publishedFixture;
    child.loaded_fixture_inputs = [...syntheticHistoricalTests, ...report.sources.map((entry) => entry.path)].map(
      (file) => {
        const entry = publishedFixture.inputs.find((candidate) => candidate.path === file);

        if (!entry) throw new Error(`Synthetic published fixture input is missing: ${file}`);

        return { path: file, root_id: 'published_fixture', sha256: entry.sha256 };
      },
    );
    child.fixture_children = syntheticFixtureChildren(
      report.run_id,
      child.pid,
      fixtureRoot,
      publishedFixture,
      report.runtime_executable_sha256,
    );

    const junitBytes = syntheticHistoricalJunit();
    writeFixture(junitAbsolute, junitBytes);

    const receipt = report.processes[0];

    if (!receipt) throw new Error('Synthetic process receipt is missing.');
    report.published_reference = {
      ...reference,
      junit: { path: junitRelative, sha256: testSha256(junitBytes), bytes: junitBytes.length },
      inventory: { process_file: receipt.file, pid: receipt.pid, child_id: 3 },
    };
    const shards = report.shards;

    if (!shards[0]) throw new Error('Synthetic shard receipt is missing.');
    shards[0].status = 1;
    const manifestFile = path.join(fixture.root, report.manifest_path);
    const manifestBytes = Buffer.from(JSON.stringify(manifest));
    writeFileSync(manifestFile, manifestBytes);
    report.manifest_sha256 = testSha256(manifestBytes);
    Object.assign(fixture.report, report);
    Object.assign(fixture.manifest, manifest);
    Object.assign(fixture.child, child);
    const runtimePath = path.join(fixture.root, 'retained-runtime-fixture');
    copyFileSync(process.execPath, runtimePath);
    const reportBytes = fixture.rewriteChildAndReceiptHash(change ?? (() => {}));
    await check(
      validateHistoricalBaselineCoverageReport(fixture.reportPath, fixture.root, runtimePath, {
        reportBytes,
        requireFullCoverage: false,
      }),
    );
  } finally {
    fixture.remove();
  }
}

function historicalRuntimeFixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'historical-runtime-public-entrypoint-'));
  const runId = '01234567-89ab-4def-89ab-0123456789ab';
  const runtimePath = path.join(root, 'retained-bun');
  const runtimeBytes = Buffer.from('synthetic retained Bun runtime bytes');

  const runRelative = `coverage/bun-unified/runs/${runId}`;
  const snapshotRelative = `${runRelative}/snapshot`;
  const manifestRelative = `${runRelative}/manifest.json`;
  const reportPath = path.join(root, 'coverage-final.json');
  const oldToolPath = 'tooling/bun-coverage-evidence.ts';
  const oldToolBytes = Buffer.from('captured historical producer tooling; intentionally absent at package root');
  const tool_inputs = [{ path: oldToolPath, sha256: testSha256(oldToolBytes) }];
  const selection = { mode: 'published-baseline-bun-native', tests: [] };

  const inputs = {
    run_id: runId,
    runtime_executable_sha256: testSha256(runtimeBytes),
    sources: [],
    source_fingerprint: testSha256('[]'),
    tests: [],
    test_selection: selection,
    test_inputs: [],
    test_fingerprint: testSha256(JSON.stringify({ selection, files: [] })),
    tool_inputs,
    tool_fingerprint: testSha256(JSON.stringify(tool_inputs)),
    module_inputs: tool_inputs,
    execution_scope: { kind: 'synthetic historical input closure' },
    active_argv: ['bun', 'test'],
    source_maps: {},
  };

  const manifestBytes = Buffer.from(
    JSON.stringify({
      schema: 'VidaBunCoverageRun/v1',
      ...inputs,
      bun_version: '1.4.2',
      snapshot_directory: snapshotRelative,
    }),
  );

  const reportBytes = Buffer.from(
    JSON.stringify({
      schema: 'VidaBunCoverageReport/v1',
      ...inputs,
      manifest_path: manifestRelative,
      manifest_sha256: testSha256(manifestBytes),
      published_reference: {
        ...reference,
        junit: { path: `${runRelative}/processes/suite.junit.xml`, sha256: 'a'.repeat(64), bytes: 1 },
        inventory: {
          process_file: `${runId}.bun-test.123.01234567-89ab-4def-89ab-0123456789ab.json`,
          pid: 123,
          child_id: 1,
        },
      },
      shards: [],
      processes: [],
      coverage: {},
    }),
  );

  writeFixture(path.join(root, manifestRelative), manifestBytes);
  writeFixture(path.join(root, snapshotRelative, oldToolPath), oldToolBytes);

  writeFileSync(reportPath, reportBytes);
  writeFileSync(runtimePath, runtimeBytes);
  writeFileSync(path.join(root, '.bun-version'), '1.4.2\n');

  return { root, reportPath, runtimePath, runtimeBytes };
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
  const root = mkdtempSync(path.join(os.tmpdir(), 'coverage-report-denial-'));
  const runId = '00000000-0000-0000-0000-000000000000';
  const manifestRelative = `coverage/bun-unified/runs/${runId}/manifest.json`;
  const manifestPath = path.join(root, manifestRelative);
  const reportPath = path.join(root, 'untrusted-report.json');
  const pin = readFileSync(path.join(packageRoot, '.bun-version'));

  const manifestBytes = Buffer.from(
    JSON.stringify({
      schema: 'VidaBunCoverageRun/v1',
      run_id: runId,
      bun_version: pin.toString('utf8').trim(),
      snapshot_directory: `coverage/bun-unified/runs/${runId}/snapshot`,
      sources: [],
      source_maps: [],
      runtime_executable_sha256: '0'.repeat(64),
    }),
  );

  const reportBytes = Buffer.from(
    JSON.stringify({
      schema: 'VidaBunCoverageReport/v1',
      run_id: runId,
      manifest_path: manifestRelative,
      manifest_sha256: createHash('sha256').update(manifestBytes).digest('hex'),
      runtime_executable_sha256: '0'.repeat(64),
      sources: [null],
      tests: [],
      test_inputs: [],
      tool_inputs: [],
      shards: [],
      processes: [],
      coverage: {},
    }),
  );

  try {
    mkdirSync(path.dirname(manifestPath), { recursive: true });
    writeFileSync(manifestPath, manifestBytes);
    writeFileSync(reportPath, reportBytes);
    writeFileSync(path.join(root, '.bun-version'), pin);
    const caught = await rejectionReason(validateCoverageReport(reportPath, root));

    expect(caught).toBeInstanceOf(Error);

    if (!(caught instanceof Error)) throw new Error('Expected provenance denial.');
    expect(caught.message).toBe('Coverage report was not collected by the package-pinned Bun runtime.');
    expect(readFileSync(reportPath)).toEqual(reportBytes);
    expect(readFileSync(manifestPath)).toEqual(manifestBytes);
    expect(readFileSync(path.join(root, '.bun-version'))).toEqual(pin);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('public historical consumer retains shared manifest integrity denial', async () => {
  const fixture = await createSyntheticCoverageFixture();
  const artifactPath = path.join(fixture.root, 'retained-runtime-fixture');

  try {
    writeFileSync(artifactPath, Buffer.from('synthetic runtime bytes'));
    fixture.report.manifest_sha256 = '0'.repeat(64);
    const reportBytes = fixture.reportBytes();
    await expectRejection(
      validateHistoricalBaselineCoverageReport(fixture.reportPath, fixture.root, artifactPath, {
        reportBytes,
        requireFullCoverage: false,
      }),
      /Coverage manifest fingerprint mismatch/u,
    );
  } finally {
    fixture.remove();
  }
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

async function expectRuntimeDenial(
  message: RegExp,
  prepare?: (fixture: ReturnType<typeof historicalRuntimeFixture>) => string,
) {
  const fixture = historicalRuntimeFixture();

  try {
    const runtimePath = prepare ? prepare(fixture) : fixture.runtimePath;
    await expectRejection(
      validateHistoricalBaselineCoverageReport(fixture.reportPath, fixture.root, runtimePath),
      message,
    );
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

test('public historical consumer binds the declared snapshot closure without archived producer tooling', async () => {
  await expectRuntimeDenial(/Current coverage cannot adopt historical reference admission/u);
});

test('synthetic historical selection accepts its single declared and observed legacy evidence provider', async () => {
  await withBootstrap({ includeLegacyProvider: true }, async (validation) => {
    const result = await validation;
    expect(result.processes).toBe(1);
    expect(result.report.published_reference).toMatchObject({
      kind: 'measurement_admitted',
      suite_passed: false,
      quality_passed: false,
    });
  });
});

const ambiguousEvidence = /Coverage bootstrap role is missing or ambiguous: coverage evidence/u;

test('synthetic historical selection rejects an omitted legacy evidence bootstrap role', async () => {
  await withBootstrap({}, (validation) => expectRejection(validation, ambiguousEvidence));
});

test('synthetic historical selection rejects duplicate current and legacy evidence providers', async () => {
  await withBootstrap({ includeLegacyProvider: true, includeCurrentProvider: true }, (validation) =>
    expectRejection(validation, ambiguousEvidence),
  );
});

test('synthetic historical selection rejects an unbound foreign same-basename bootstrap path', async () => {
  await withBootstrap(
    { includeLegacyProvider: true },
    (validation) => expectRejection(validation, /Coverage process loaded an unbound local input/u),
    (child) => {
      const loadedInputs = digestListSchema.parse(child.loaded_inputs);
      loadedInputs.push({
        path: 'foreign/bun-coverage-evidence.mjs',
        sha256: 'f'.repeat(64),
      });
      child.loaded_inputs = loadedInputs;
    },
  );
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
