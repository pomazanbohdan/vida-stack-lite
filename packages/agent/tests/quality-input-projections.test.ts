import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { writeFixtureFile } from '../tooling/admission-gate-fixture.js';
import path from 'node:path';
import { orchestrationDeadline, remainingChildTimeoutMs } from '../tooling/quality-final.js';
import {
  coverageInputs,
  canonicalCapturedModulePath,
  capturedModuleAbsolutePath,
  capturedModuleInputs,
  qualityFingerprint,
} from '../tooling/bun-coverage-evidence.ts';
import * as fixture from './helpers/quality-input-projections-fixture.ts';
import * as images from './helpers/quality-input-projections-images.ts';
import * as review from './helpers/quality-input-projections-review.ts';
import * as imports from './helpers/quality-input-projections-imports.ts';
import * as focus from './helpers/quality-input-projections-focused.ts';

afterEach(fixture.cleanup);

describe('final quality deadlines', () => {
  test('carries one absolute deadline forward while reserving child cleanup', () => {
    const deadlineAt = orchestrationDeadline(100, 10_000);
    expect(deadlineAt).toBe(10_100);
    expect(remainingChildTimeoutMs(deadlineAt, 2_500, 5_000)).toBe(2_600);
    expect(remainingChildTimeoutMs(deadlineAt, 2_500, 9_000)).toBe(0);
    expect(remainingChildTimeoutMs(deadlineAt, 2_500, 10_100)).toBe(0);
  });

  test('rejects invalid deadline durations and cleanup reservations', () => {
    expect(() => orchestrationDeadline(10, 0)).toThrow(/deadline inputs/u);
    expect(() => remainingChildTimeoutMs(100, -1, 10)).toThrow(/deadline inputs/u);
    expect(() => remainingChildTimeoutMs(Number.POSITIVE_INFINITY, 0, 10)).toThrow(/deadline inputs/u);
  });
});

describe('final quality input projections', () => {
  test('admits only the four repository context inputs through canonical captured paths', () => {
    const root = path.resolve('/synthetic/repository/packages/agent');

    for (const file of fixture.contextFiles) {
      const actual = path.resolve(root, '../..', file);
      const logical = `_repository/test-context/${file}`;
      expect(canonicalCapturedModulePath(root, actual)).toBe(logical);
      expect(capturedModuleAbsolutePath(root, logical)).toBe(actual);
    }

    for (const file of ['.vida/config.json', '.agent/work/history.json', 'package.json', '../AGENTS.md'])
      expect(() => capturedModuleAbsolutePath(root, `_repository/test-context/${file}`)).toThrow();
    expect(canonicalCapturedModulePath(root, path.resolve(root, '../../.agent/work/history.json'))).toBeNull();
    expect(() =>
      capturedModuleAbsolutePath('/synthetic/other-package', '_repository/test-context/AGENTS.md'),
    ).toThrow();
  });

  test.each([
    ['captures the complete execution image beside the unchanged focused numeric selection', images.executionImage],
    ['execution image capture keeps bounded missing and linked input denials', images.missingOrLinkedImage],
    ['restores the exact SDK formation snapshot from image path and digest rows', images.restoreSdkImage],
  ] as const)('%s', (_title, check) => check(fixture.fixtureRoot()));

  test.each([
    ['reads logical repository inputs from their retained snapshot without live checkout resolution', images.retained],
    ['captures explicit package bytes once per canonical sorted path and retains the snapshot', images.snapshot],
    ['fails closed for missing files, links, hardlinks, escapes and bounded input limits', images.boundedReads],
    ['rejects controller data additions at the existing aggregate byte and path bounds', images.aggregateBounds],
  ] as const)('%s', (_title, check) => check(fixture.temporaryRoot()));

  test.each([
    ['rejects all invalid explicit paths before reading valid package paths', images.invalidPaths],
    ['rejects missing, malformed and escaping projection declarations before any filesystem read', images.malformed],
  ] as const)('%s', (_title, check) => check());

  test.each([
    [
      'review input delta discovers helpers and owned SDK inputs without selecting helper files as tests',
      review.discoverHelpers,
    ],
    ['review input reconciliation applies typed A/M/D/R changes to every owner inventory', review.reconcileOwners],
    ['review refreshes captured SDK outputs whose bound digests changed without Git path records', review.refreshSdk],
    [
      'review input discovery shares the current SDK artifact inventory and excludes inert or historical selections',
      review.sdkInventory,
    ],
    ['review input discovery rejects historical anchors and deduplicates current additions', review.reviewAnchors],
  ] as const)('%s', (_title, check) => check());

  test.each([
    ['binds configured context bytes into the existing tool projection and rejects missing inputs', imports.context],
    ['captures the exact repository tooling subtree and canonicalizes imports back into the package', imports.tooling],
    ['rejects a sibling repository subtree import outside captured repository tooling', imports.rejectSibling],
    ['traverses package imports of the repository adapter selected by the service custody test', imports.adapter],
  ] as const)('%s', (_title, check) => check(fixture.packageFixture(true)));

  test.each([
    ['projects disjoint measured Source and tool inputs from one shared guard capture', imports.disjointInputs],
    ['captures selected tests’ transitive maintained tooling imports from one byte snapshot', imports.transitive],
    ['admits captured package metadata and a named package-root developer config only', imports.packageMetadata],
    ['resolves TypeScript aliases and closes cycles, dynamic imports and lazy literal requires', imports.runtimeGraph],
  ] as const)('%s', (_title, check) => check(fixture.packageFixture()));

  test.each([
    [
      'binds scheduler bytes into every quality projection and retains the previous snapshot after drift',
      imports.scheduler,
    ],
    ['binds the copied mutation assertion context into the mutation tool fingerprint', imports.mutationContext],
    ['binds transitive tooling bytes into tool and quality fingerprints', imports.toolDrift],
    ['keeps imported maintained Source bound through source fingerprints', imports.sourceDrift],
  ] as const)('%s', (_title, check) => check(fixture.packageFixture()));

  test.each([
    ['captures the focused installer subprocess and its protected inputs', focus.installerInputs],
    ['captures an explicitly focused diagnostic selection and fingerprints only its selected inputs', focus.selection],
    [
      'captures the computed legacy release adapter in the focused module snapshot and freshness fingerprint',
      focus.legacy,
    ],
  ] as const)('%s', (_title, check) => check(fixture.packageFixture()));

  test.each([
    ['captures mutation runner dependencies without borrowing unrelated test imports or SDK artifacts', focus.mutation],
    ['captures documentation fixture package data only when its helper is reachable and binds freshness', focus.docs],
    ['captures the contained controller fixture without widening to docs', focus.controller],
    ['captures computed test roots and non-code leaves without widening selected Source', focus.computedRoots],
  ] as const)('%s', (_title, check) => check(fixture.packageFixture()));

  test.each([
    ['rejects empty, duplicate and foreign focused diagnostic selections', focus.invalidSelections],
    ['requires the SDK artifacts for a focused SDK compatibility selection', focus.missingSdk],
  ] as const)('%s', (_title, check) => check(fixture.packageFixture()));
  test('excludes declaration suffixes from runtime modules regardless of basename', () => {
    const declarationPaths = ['word', 'edge-name', 'nested.name', 'їм’я'].flatMap((name) =>
      ['ts', 'mts', 'cts'].map((extension) => `tooling/${name}.d.${extension}`),
    );

    const runtimePaths = [
      'src/run.ts',
      'tests/edge-name.test.ts',
      'tooling/helper.mts',
      'schemas/input.json',
      'assets/probe.svg',
    ];

    const entries = (paths: string[]) => paths.map((file) => ({ path: file, sha256: '0'.repeat(64) }));

    const inputs = {
      sources: entries(runtimePaths.slice(0, 1)),
      test_inputs: entries(runtimePaths.slice(1, 2)),
      tool_inputs: entries([...declarationPaths, ...runtimePaths.slice(2), 'tooling/no-extension']),
    };

    expect(capturedModuleInputs(inputs)).toEqual(
      entries(runtimePaths).sort((left, right) => left.path.localeCompare(right.path)),
    );
    expect(fixture.paths(inputs.tool_inputs)).toEqual([
      ...declarationPaths,
      ...runtimePaths.slice(2),
      'tooling/no-extension',
    ]);
  });

  test.each([
    ['LF', '\n'],
    ['CRLF', '\r\n'],
  ] as const)('scans CLI imports after a hashbang while preserving captured %s bytes', async (_label, lineEnding) => {
    const root = fixture.fixtureRoot();

    const cliBytes = Buffer.from(
      `#!/usr/bin/env node${lineEnding}import { leaf } from '../tooling/hashbang-leaf.ts';${lineEnding}export { leaf };${lineEnding}`,
    );

    writeFixtureFile(root, 'tests/fixture.test.mjs', "import '../bin/vida-agent.ts';\n");
    writeFixtureFile(root, 'bin/vida-agent.ts', cliBytes);
    writeFixtureFile(root, 'tooling/hashbang-leaf.ts', 'export const leaf = true;\n');

    const projections = await fixture.defaultProjections(root);

    for (const name of fixture.projectionNames) {
      const inputs = projections[name];
      const cli = inputs.sources.find(({ path: file }) => file === 'bin/vida-agent.ts');
      const leaf = inputs.tool_inputs.find(({ path: file }) => file === 'tooling/hashbang-leaf.ts');
      expect(cli).toBeDefined();
      expect(leaf).toBeDefined();
      expect(inputs.input_bytes['bin/vida-agent.ts']).toEqual(cliBytes);
      expect(cli?.sha256).toBe(fixture.hashBytes(cliBytes));
      expect(fixture.paths(inputs.module_inputs)).toContain('tooling/hashbang-leaf.ts');
    }

    imports.expectShared(projections, 'bin/vida-agent.ts');
  });

  const approvedProductModel = 'docs/decisions/configuration/project-config.proposed.yaml';

  test.each([
    ['tests/helpers/init-bundle.ts', ['TESTING.md']],
    ['tests/helpers/runtime-config-rebind-fixture.ts', ['TESTING.md']],
    ['tests/init-entrypoint-v8.test.ts', ['TESTING.md', 'README.md']],
    ['tests/session-handoff.test.ts', ['TESTING.md']],
    ['tests/audit-partial-init.test.ts', ['TESTING.md']],
    ['tests/init-product-model-cli.test.ts', [approvedProductModel]],
    ['tests/init-product-model-terminal.test.ts', [approvedProductModel]],
    ['tests/product-runtime-config.test.ts', [approvedProductModel]],
    ['tests/work-item-cli.test.ts', [approvedProductModel]],
  ] as const)('captures copied package data for %s without widening unrelated selections', async (reader, files) => {
    const root = fixture.fixtureRoot();
    writeFixtureFile(root, reader, 'export const fixture = true;\n');

    for (const file of files) writeFixtureFile(root, file, '# Original fixture data\n');

    const selection = fixture.focused('copied-fixture-data');

    await fixture.retainOnFailure(root, 'copied fixture data capture', async () => {
      const unrelated = await coverageInputs(root, selection);

      for (const file of files) expect(unrelated.input_bytes[file]).toBeUndefined();
      writeFixtureFile(root, selection.tests[0]!, `import './${reader.slice('tests/'.length)}';\n`);
      const before = await coverageInputs(root, selection);
      fixture.expectFocusedSelection(before, selection);

      for (const file of files) {
        expect(before.input_bytes[file]?.toString()).toBe('# Original fixture data\n');
        expect(before.tool_inputs.filter((entry) => entry.path === file)).toHaveLength(1);
        expect(before.module_inputs.filter((entry) => entry.path === file)).toHaveLength(1);
        writeFixtureFile(root, file, '# Changed fixture data\n');
        const changed = await coverageInputs(root, selection);
        fixture.expectToolDrift(before, changed);
        rmSync(path.join(root, file));
        await fixture.expectRejected(() => coverageInputs(root, selection), new RegExp(file.replace('.', '\\.'), 'u'));
        writeFixtureFile(root, file, '# Original fixture data\n');
      }
    });
  });

  test.each([
    ['facade', 'src/lifecycle/runtime-facade.ts', 'tests/runtime-facade-boundary.test.ts', 'bun-runtime-facade'],
    ['host capability', 'src/config/host-capability.ts', 'tests/host-capability-boundary.test.ts', 'main-host'],
    [
      'storage image',
      'src/config/project-upgrade-existing-storage.ts',
      'tests/project-upgrade-existing-storage.test.ts',
      'bun-project-upgrade-existing-storage-image',
    ],
    ['envelopes', 'src/contracts/envelopes.ts', 'tests/envelopes-boundary.test.ts', 'main-envelopes'],
    [
      'fs attestation',
      'src/config/fs-safe-attestation.ts',
      'tests/fs-safe-attestation.test.ts',
      'bun-fs-safe-attestation',
    ],
  ] as const)(
    'captures dependencies of %s loaded freshly inside each test body',
    async (_label, source, testPath, contour) => {
      const root = fixture.fixtureRoot();
      const dependency = path.posix.join(path.posix.dirname(source), 'fixture-dependency.ts');
      mkdirSync(path.dirname(path.join(root, source)), { recursive: true });
      writeFixtureFile(
        root,
        source,
        "import { value } from './fixture-dependency.ts'; export const fixture = value;\n",
      );
      writeFixtureFile(root, dependency, 'export const value = true;\n');
      writeFixtureFile(
        root,
        testPath,
        `import { createRequire } from 'node:module'; const load = createRequire(import.meta.url); test('fresh subject', () => { const file = load.resolve(${JSON.stringify('../' + source)}); delete load.cache[file]; load(file); });\n`,
      );

      const selection = fixture.focused(contour, testPath, source);

      const before = await coverageInputs(root, selection);
      expect(fixture.paths(before.module_inputs)).toContain(dependency);
      expect(fixture.paths(before.tool_inputs)).toContain(dependency);
      expect(fixture.paths(before.sources)).toEqual([source]);
      const changed = Buffer.from('export const value = false;\n');
      writeFixtureFile(root, dependency, changed);
      const after = await coverageInputs(root, selection);
      expect(after.input_bytes[dependency]).toEqual(changed);
      expect(after.tool_fingerprint).not.toBe(before.tool_fingerprint);
      expect(qualityFingerprint(after)).not.toBe(qualityFingerprint(before));
    },
  );

  test('rejects unresolved and escaping relative runtime imports during capture', async () => {
    const unresolved = fixture.fixtureRoot();
    writeFileSync(path.join(unresolved, 'tests/fixture.test.mjs'), "import './missing.ts';\n");
    await fixture.expectRejected(
      () => fixture.defaultProjections(unresolved),
      /Unresolved package-local runtime import/u,
    );

    const escaping = fixture.fixtureRoot();
    writeFileSync(path.join(escaping, 'tests/fixture.test.mjs'), "import '../../outside.ts';\n");
    await fixture.expectRejected(
      () => fixture.defaultProjections(escaping),
      /escapes the package|outside admitted package roots/u,
    );
  });
});
