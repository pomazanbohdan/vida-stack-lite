import { describe, expect, test, spyOn, mock } from 'bun:test';
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import { initializeProject } from '../bin/init.ts';
import { inspectScope, main as scopeMain } from '../bin/scope.ts';
import { loadRuntimeConfig } from '../src/config/runtime-config.ts';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import { snapshotDeclaredSources, snapshotRuntimePackageSources } from '../src/orchestration/scoped-source-snapshot.ts';
import { compareScopedSourceSnapshots } from '../src/orchestration/scoped-source-snapshot-comparison.ts';
import * as snapshots from '../src/orchestration/scoped-source-snapshot.ts';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { expectRejection } from './helpers/expect-rejection.ts';

type SnapshotReader = Parameters<typeof snapshotDeclaredSources>[0];

function reader(files: Map<string, string>): SnapshotReader {
  return {
    fileExists: (name) => files.has(name),
    readBytes: (name) => Buffer.from(fixtureText.parse(files.get(name))),
  };
}

const fixtureText = z.string();
const bundle = 'packages/agent';
const spec = 'products/plugin/docs/spec.md';
const selected = 'products/selected/src/probe.txt';
const foreignPath = 'products/foreign/src/probe.txt';

function cli(script: 'scope' | 'run', args: string[], timeout?: number) {
  return spawnSync(process.execPath, [path.resolve(import.meta.dirname, '../bin', script + '.ts'), ...args], {
    encoding: 'utf8',
    windowsHide: true,
    timeout,
  });
}

test.skipIf(process.platform !== 'win32')(
  'Windows runtime capture scopes the root and observes each file freshly',
  () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'vida-runtime-capture-')));
    let passed = false;

    try {
      mkdirSync(path.join(root, 'code'));
      const first = path.join(root, 'code', 'first');
      writeFileSync(first, 'original');
      writeFileSync(path.join(root, 'code', 'second'), 'second');
      const access = requireSafeRepositoryAccess(root);
      const verified = access.readVerifiedCaptureBytes;

      if (!verified?.withRoot) throw new Error('Windows verified capture does not expose scoped root custody');
      const paths = ['packages/agent/code/first', 'packages/agent/code/second'] as const;
      const capture = () => snapshotRuntimePackageSources(access, bundle, paths);
      const before = capture();
      const readVerifiedCaptureBytes = mock((...args: Parameters<typeof verified>) => verified(...args));
      const singleReader = { ...access, readVerifiedCaptureBytes };
      expect(snapshotRuntimePackageSources(singleReader, bundle, paths)).toEqual(before);
      expect(readVerifiedCaptureBytes.mock.calls.map(([file]) => file)).toEqual(['code/first', 'code/second']);
      writeFileSync(first, 'replaced');
      expect(compareScopedSourceSnapshots(before, capture()).map(({ path }) => path)).toEqual([paths[0]]);
      expect(() => snapshotRuntimePackageSources(access, bundle, ['foreign/code/first'])).toThrow(
        'outside the configured package identity',
      );

      const expired = verified.withRoot((read) => {
        expect(read('code/second', 'scoped capture').toString()).toBe('second');
        symlinkSync(path.join(root, 'code'), path.join(root, 'redirect'), 'junction');
        expect(() => read('redirect/second', 'scoped capture')).toThrow();
        linkSync(first, path.join(root, 'code', 'alias'));
        expect(() => read('code/first', 'scoped capture')).toThrow('file is unsafe');

        return read;
      });

      expect(() => expired('code/second', 'expired capture')).toThrow('verified capture is unavailable');
      passed = true;
    } finally {
      if (passed) rmSync(root, { recursive: true, force: true });
      else console.error('Retained failed runtime capture fixture: ' + root);
    }
  },
);

function writeExternalConsumerIntake(root: string, sourceRevision: string): string {
  const workDirectory = path.join(root, '.agent/work/fixture-auto-scope');
  mkdirSync(workDirectory, { recursive: true });
  const intakePath = path.join(workDirectory, 'intake.json');
  const relative = (name: string) => `.agent/work/fixture-auto-scope/${name}`;

  const scope = {
    schema: 'ImplementationScope/v1',
    scope_id: 'scope-fixture-auto-scope',
    work_id: 'fixture-auto-scope',
    source_revision: sourceRevision,
    ac_ids: ['AC-SCOPE-1'],
    allowed_paths: [spec],
    implementation_paths: [spec],
    documentation_paths: [spec],
    changed_symbols: [],
    non_goals: ['Source mutation'],
    acceptance_trace: ['AC-SCOPE-1'],
    behavior_trace: ['SR-SCOPE-1'],
    test_trace: ['external consumer scope preparation'],
    diagnostic_trace: ['fixture'],
    attribution: { thread_id: 'fixture-native-session', pointer: relative('intake.json') },
    owner: 'fixture',
    created_at: new Date().toISOString(),
  };

  const acceptance = {
    schema: 'AcceptanceManifest/v1',
    id: 'acceptance-fixture-auto-scope',
    version: 1,
    ac_ids: scope.ac_ids,
    source: relative('scope.json'),
    scope: scope.scope_id,
    source_revision: sourceRevision,
    contracts: [
      {
        id: 'AC-SCOPE-1',
        definition: 'Prepare the selected external consumer scope without widening its source paths.',
        sr: 'SR-SCOPE-1',
        evidence: ['scoped-source-snapshot.test.ts'],
      },
    ],
  };

  const intake = {
    schema: 'VidaLocalSessionIntake/v1',
    native_session_handle: 'fixture-native-session',
    work_item: {
      schema: 'WorkItem/v1',
      id: 'fixture-auto-scope',
      provider: 'local',
      provider_type: 'Task',
      canonical_kind: 'task',
      intent: 'task_execution',
      project_id: 'plugin',
      title: 'Prepare an external consumer task',
      description: 'Verify scoped source preparation in an initialized external project.',
      labels: [],
      risk_flags: [],
    },
    scope_path: relative('scope.json'),
    acceptance_path: relative('acceptance.json'),
    runtime_code_paths: ['vida-agent/bin/run.mjs'],
    route: 'R2',
    risk: 'low',
    change_kind: 'documentation',
  };

  writeFileSync(path.join(workDirectory, 'scope.json'), JSON.stringify(scope));
  writeFileSync(path.join(workDirectory, 'acceptance.json'), JSON.stringify(acceptance));
  writeFileSync(intakePath, JSON.stringify(intake));

  return intakePath;
}

const scopeCases = [
  ['peer', selected],
  ['selected', 'wiki/skills/guide.md', 'docs/internal/reference.md'],
  ['broad', 'products/src/shared-probe.txt'],
] as const;

async function scopeClient(root: string, deadline: number) {
  mkdirSync(path.join(root, '.git'));

  for (const file of [foreignPath, ...scopeCases.flatMap(([, ...files]) => files)]) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), file);
  }

  await initializeProject({
    projectRoot: root,
    repository: 'scope-fixture',
    projectMappings: [
      'selected=products/selected',
      'peer=products/selected',
      'broad=products',
      'foreign=products/foreign',
    ],
  });
  const base = ['--project-root', root, '--repository', 'scope-fixture'];
  const evidence = path.join(root, '.scope-cli-evidence');
  mkdirSync(evidence);
  let sequence = 0;

  const argumentsFor = (args: string[], project = 'selected') => [...base, '--project', project, ...args];
  const inspect = (args: string[], project?: string) => inspectScope(argumentsFor(args, project));

  const invoke = (args: string[], project?: string) => {
    const remaining = Math.floor(deadline - performance.now());

    if (remaining <= 0) throw new Error('Public scope fixture deadline expired before native launch.');
    const child = cli('scope', argumentsFor(args, project), Math.min(4000, remaining));
    const prefix = path.join(evidence, String(sequence++));
    writeFileSync(prefix + '.stdout.log', child.stdout ?? '');
    writeFileSync(prefix + '.stderr.log', child.stderr ?? '');
    expect(child.error).toBeUndefined();
    expect(child.signal).toBeNull();
    expect(child.status === 0 || child.status === 1).toBe(true);

    return child;
  };

  return { inspect, invoke, argumentsFor };
}

describe('cooperative scoped source evidence', () => {
  test('runtime endpoint evidence keeps generated exports and copied schemas separate from maintained Source targets', () => {
    const source = bundle + '/src/index.ts';
    const output = bundle + '/dist/src/runtime.js';
    const schema = bundle + '/schemas/probe.schema.json';
    const copy = bundle + '/dist/schemas/probe.schema.json';

    const files = new Map([
      [source, 'maintained source'],
      [output, 'old generated export'],
      [schema, '{}'],
      [copy, '{}'],
    ]);

    const capture = () => snapshotDeclaredSources(reader(files), [...files.keys()]);
    const before = capture();

    const targets = (base: typeof before, target = capture()) =>
      snapshots.runtimeEndpointSourceTargets(bundle, base, target, capture());

    files.set(output, 'current generated export');
    const target = capture();
    expect(targets(before, target)).toEqual([]);
    expect(compareScopedSourceSnapshots(before, target).map((change) => change.path)).toEqual([output]);
    files.set(output, 'different installed bytes');
    expect(() => targets(before, target)).toThrow();
    const stringSchema = '{"type":"string"}';
    files.set(output, 'current generated export');
    files.set(schema, stringSchema);
    files.set(copy, stringSchema);
    files.set(source, 'changed maintained source');
    const withSchema = capture();
    expect(targets(before, withSchema).map((entry) => entry.path)).toEqual([schema, source]);

    for (const [base, original, generated] of [
      [withSchema, '{"type":"boolean"}', stringSchema],
      [before, stringSchema, '{"type":"number"}'],
    ] as const) {
      files.set(schema, original);
      files.set(copy, generated);
      expect(() => targets(base)).toThrow(/copied schema/);
      files.delete(schema);
      expect(() => targets(base)).toThrow(/copied schema/);
    }

    files.set(schema, '{}');
    files.set(copy, '{}');
    files.set(bundle + '/dist/src/unlisted.js', 'unlisted output');
    expect(() => targets(target)).toThrow(/maintained generated inventory/);
  });
  test('retains distinct runtime endpoint inventories and derives appeared and disappeared bytes', () => {
    const input = (name: string, contents: string) => ({
      path: name,
      bytes: Buffer.byteLength(contents),
      sha256: createHash('sha256').update(contents).digest('hex'),
    });

    const endpoint = (values: Record<string, string>, extra: ReturnType<typeof input>[] = []) => {
      const files = new Map(Object.entries(values));
      const paths = [...files.keys()].map((name) => bundle + '/' + name);

      const manifest = {
        schema: 'VidaStandaloneBuild/v1',
        inputs: [...files].map(([name, content]) => input(name, content)).concat(extra),
      };

      const snapshot = snapshots.snapshotRuntimeManifestSources(manifest, bundle, paths);
      expect(snapshot).toEqual(snapshotRuntimePackageSources(reader(files), bundle, paths));
      expect(snapshot.entries).toHaveLength(2);

      return { manifest, paths, snapshot };
    };

    const extra = input('docs/unrelated.md', 'valid extra input');
    const initial = { 'src/old.ts': 'old', 'src/shared.ts': 'before' };
    const { manifest, paths, snapshot: before } = endpoint(initial, [extra]);
    const { snapshot: after } = endpoint({ 'src/shared.ts': 'after', 'src/new.ts': 'new' });
    const firstEntry = before.entries[0];
    const firstManifestInput = manifest.inputs[0];
    assert(firstEntry && firstManifestInput, 'Runtime manifest fixture entry is missing');
    expect(() => compareScopedSourceSnapshots(before, after)).toThrow('different scope');
    const changes = snapshots.compareRuntimeEndpointSnapshots(before, after);
    expect(changes.map(({ path, kind }) => [path, kind])).toEqual([
      [`${bundle}/src/new.ts`, 'appeared'],
      [`${bundle}/src/old.ts`, 'disappeared'],
      [`${bundle}/src/shared.ts`, 'changed'],
    ]);
    expect(changes[0]?.before).toEqual({ path: `${bundle}/src/new.ts`, exists: false, bytes: null, sha256: null });
    expect(() => snapshots.compareRuntimeEndpointSnapshots({ ...before, digest: '0'.repeat(64) }, after)).toThrow();

    const corruptions = [{ path: '../outside.ts' }, { bytes: -1 }, { sha256: 'wrong' }, { extra: true }];
    const corruptEntries = corruptions.map((change) => [{ ...firstEntry, ...change }]);

    for (const entries of [[firstEntry, firstEntry], ...corruptEntries]) {
      const body = { schema: before.schema, entries };
      expect(() =>
        snapshots.compareRuntimeEndpointSnapshots({ ...body, digest: canonicalJsonDigest(body) }, after),
      ).toThrow();
    }

    for (const invalid of [
      { ...manifest, schema: 'other' },
      { ...manifest, inputs: [...manifest.inputs, firstManifestInput] },
      { ...manifest, inputs: manifest.inputs.slice(1) },
      { ...manifest, inputs: null },
      { ...manifest, inputs: [] },
      { ...manifest, inputs: Array(2049).fill(firstManifestInput) },
      { ...manifest, inputs: [{ path: 'src/old.ts', bytes: 3 }] },
      ...corruptions.map((change) => ({ ...manifest, inputs: [{ ...firstManifestInput, ...change }] })),
    ])
      expect(() => snapshots.snapshotRuntimeManifestSources(invalid, bundle, paths)).toThrow();
    expect(() => snapshots.snapshotRuntimeManifestSources(manifest, bundle, ['foreign/src/old.ts'])).toThrow();
  });
  test('public scope resolves equal, nested, shared and repository-evidence paths without widening selectors', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'scope-shared-fixture-'));
    const deadline = performance.now() + 60_000;
    let completed = false;

    try {
      const { inspect, invoke, argumentsFor } = await scopeClient(root, deadline);
      const selectedProject = loadRuntimeConfig(root).projects.find((project) => project.project_id === 'selected');
      expect(selectedProject?.code_selectors).toEqual(['products/selected/src/**']);
      writeFileSync(path.join(root, 'shared.txt'), 'shared');
      const projectPath = ['--path', selected];
      const sharedArgs = [...projectPath, '--repository-path', 'shared.txt'];
      const shared = invoke(sharedArgs);
      expect(shared.status).toBe(0);
      const sharedOutput: unknown = JSON.parse(shared.stdout);
      expect(sharedOutput).toMatchObject({ entries: [{ path: selected }, { path: 'shared.txt' }] });
      expect(sharedOutput).toEqual(await inspect(sharedArgs));
      const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);

      try {
        const exit: Partial<Pick<NodeJS.Process, 'exitCode'>> = {};
        await scopeMain({ args: argumentsFor(sharedArgs), exit });
        expect(exit.exitCode).toBeUndefined();
        expect(stdout.mock.calls.map(([chunk]) => String(chunk)).join('')).toBe(JSON.stringify(sharedOutput) + '\n');
      } finally {
        stdout.mockRestore();
      }

      for (const file of [selected, foreignPath])
        await expectRejection(
          inspect(['--path', 'wiki/skills/guide.md', '--repository-path', file]),
          'repository scope path is covered by a configured project; use --path',
        );
      await expectRejection(inspect(['--path', foreignPath]), 'scope path is outside selected products');

      for (const [project, ...paths] of scopeCases) {
        const args = paths.flatMap((file) => ['--path', file]);
        const snapshot = await inspect(args, project);
        expect(snapshot.entries.map((entry) => entry.path)).toEqual(paths.toSorted((a, b) => a.localeCompare(b)));
      }

      await expectRejection(inspect([...sharedArgs, '--repository-path', 'shared.txt']), 'duplicate scope path');
      await expectRejection(
        inspect([...projectPath, '--repository-path', '../escape.txt']),
        'repository path contains an unsafe path segment',
      );
      const foreign = invoke(['--path', foreignPath], 'broad');
      expect(foreign.status).toBe(1);
      expect(foreign.stderr).toContain('scope path is outside selected products');
      mkdirSync(path.join(root, 'shared-dir'));
      writeFileSync(path.join(root, 'shared-dir/probe.txt'), 'shared');
      symlinkSync(path.join(root, 'shared-dir'), path.join(root, 'linked-dir'), 'junction');
      const linked = invoke([...projectPath, '--repository-path', 'linked-dir/probe.txt']);
      expect(linked.status).toBe(1);
      expect(linked.stderr).toContain('GAP-VIDA-SCOPE-001');
      expect(linked.stderr).toContain('must not traverse symlinked directory');

      if (performance.now() >= deadline) throw new Error('Public scope fixture deadline expired before cleanup.');
      completed = true;
    } finally {
      if (completed) rmSync(root, { recursive: true, force: true });
      else console.error('Retained failed or uncertain public scope fixture at ' + root);
    }
  }, 60_000);

  test('derives prepare scope in an external consumer and normalizes public absolute roots without admitting unsafe paths', async () => {
    const scratch = path.join(tmpdir(), 'scope-input-fixtures');
    mkdirSync(scratch, { recursive: true });
    const root = mkdtempSync(path.join(scratch, 'consumer-'));
    const alias = root + '-alias';

    try {
      mkdirSync(path.join(root, 'products/plugin'), { recursive: true });
      await initializeProject({
        projectRoot: root,
        repository: 'scope-input-fixture',
        projectMappings: ['plugin=products/plugin'],
      });

      const project = ['--repository', 'scope-input-fixture', '--project', 'plugin'];
      const portable = root.split(path.sep).join('/');
      const inspect = (directory: string) => inspectScope(['--project-root', directory, ...project, '--path', spec]);
      const expected = await inspect(root);
      expect(await inspect(portable)).toEqual(expected);
      await expectRejection(inspect('.'), 'absolute');
      symlinkSync(root, alias, 'junction');
      await expectRejection(inspect(alias));
      const intake = writeExternalConsumerIntake(root, expected.digest);

      const invoke = (extra: Record<string, string> = {}) =>
        cli('run', [
          ...project,
          ...Object.entries({
            'project-root': portable,
            'work-path': 'products/plugin',
            'work-id': 'fixture-auto-scope',
            attempt: '1',
            team: 'default-development',
            kind: 'task',
            intent: 'task_execution',
            workflow: 'task_execution',
            'scope-path': spec,
            intake,
            ...extra,
          }).flatMap(([option, value]) => ['--' + option, value]),
        ]);

      const preparedResult = invoke();
      expect(preparedResult.status, preparedResult.stderr).toBe(0);

      const result = z.object({
        status: z.literal('prepared'),
        action_statuses: z.array(z.object({ status: z.literal('unissued') })),
      });

      expect(result.safeParse(JSON.parse(preparedResult.stdout)).success).toBe(true);
      const denied = invoke({ 'issue-wave': 'true', 'expected-revision': '1', 'expected-digest': expected.digest });
      expect(denied.status).not.toBe(0);
      const deniedOutput: unknown = JSON.parse(denied.stderr);
      expect(deniedOutput).toMatchObject({ code: 'GAP-VIDA-RUN-CLI-001' });
    } finally {
      rmSync(alias, { recursive: true, force: true });
      // Preserve the isolated consumer evidence until this process exits; the session backend may retain SQLite handles.
    }
  }, 30_000);
  test('reads installed package bytes with retained logical runtime paths and rejects consumer paths', () => {
    const bytes = 'actual package entry';
    const logical = 'vida-agent/bin/run.mjs';
    const installed = reader(new Map([['bin/run.mjs', bytes]]));
    const snapshot = snapshotRuntimePackageSources(installed, 'vida-agent', [logical]);
    expect(snapshot.entries[0]?.path).toBe(logical);
    expect(snapshot.entries[0]?.exists).toBe(true);
    expect(snapshot.digest).toBe(snapshotDeclaredSources(reader(new Map([[logical, bytes]])), [logical]).digest);
    expect(() => snapshotRuntimePackageSources(installed, 'vida-agent', ['products/plugin/src/main.ts'])).toThrow(
      'outside the configured package identity',
    );
    expect(() => snapshotRuntimePackageSources(installed, 'vida-agent', ['vida-agent/../outside.ts'])).toThrow();
  });
  test('sorts exact paths and reports only affected changed, appeared and disappeared files', () => {
    const files = new Map(Object.entries({ 'src/b.ts': 'b0', 'src/a.ts': 'a0' }));
    const capture = () => snapshotDeclaredSources(reader(files), ['src/b.ts', 'src/a.ts', 'src/c.ts']);
    const before = capture();
    expect(before.entries.map((entry) => entry.path)).toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts']);
    files.set('src/a.ts', 'a1');
    files.delete('src/b.ts');
    files.set('src/c.ts', 'c1');
    files.set('unrelated.ts', 'not in scope');
    const after = capture();
    expect(compareScopedSourceSnapshots(before, after).map(({ path, kind }) => [path, kind])).toEqual([
      ['src/a.ts', 'changed'],
      ['src/b.ts', 'disappeared'],
      ['src/c.ts', 'appeared'],
    ]);
    expect(compareScopedSourceSnapshots(after, after)).toEqual([]);
  });

  test('rejects traversal, duplicate paths, changed scope and unstable reads', () => {
    const files = new Map([['src/a.ts', 'a0']]);

    for (const paths of [['../a'], ['/absolute'], ['src\\a.ts'], ['src/a.ts', 'src/a.ts']])
      expect(() => snapshotDeclaredSources(reader(files), paths)).toThrow();
    const before = snapshotDeclaredSources(reader(files), ['src/a.ts']);
    const otherScope = snapshotDeclaredSources(reader(files), ['src/a.ts', 'src/b.ts']);
    expect(() => compareScopedSourceSnapshots(before, otherScope)).toThrow(/different scope/);
    let reads = 0;

    const unstable: SnapshotReader = {
      fileExists: () => true,
      readBytes: () => Buffer.from(reads++ === 0 ? 'first' : 'second'),
    };

    expect(() => snapshotDeclaredSources(unstable, ['src/a.ts'])).toThrow(/changed during snapshot/);
  });
});
