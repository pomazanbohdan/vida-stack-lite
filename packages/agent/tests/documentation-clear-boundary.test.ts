import { describe, expect, test } from 'bun:test';
import * as runtime from '../src/index.ts';
import { documentationRelativePath, validateDocumentationPolicy } from '../src/config/policy.ts';
import { expectAsyncReturned, expectReturned } from './helpers/expect-rejection.ts';
import { prepareAuditedPolicyTransition } from './helpers/documentation-policy-cycle.ts';
import { runReconcileArtifacts } from '../bin/reconcile-artifacts.ts';
import { executeDocumentationClearFromWork } from '../src/documentation/clear.ts';
import * as clear from './helpers/documentation-clear-fixture.ts';

const { withClear, doc, mapPath, policyPath, logPath, scopePath, baselinePath, closeoutPath } = clear;
const { after, line, documentRow, digest, resign } = clear;
// Two native publications can exceed the five-second case limit on Windows.

const twoWrites = process.platform === 'win32' ? 10_000 : 5_000;

test('public CLEAR verifies an authorized map after an audited policy transition', async () => {
  const { input, args } = await prepareAuditedPolicyTransition();
  expect((await executeDocumentationClearFromWork(input, 'verify')).status).toBe('verified');
  await Promise.resolve(expect(runReconcileArtifacts(args('restore'))).rejects.toThrow('rollback'));
}, 30000);

const produce = runtime.produceDocumentationClearCheckpoint;
const verify = runtime.verifyDocumentationClearReference;
const staleGap = 'GAP-DOCUMENTATION-BASELINE-STALE-001';
const mapGap = 'GAP-DOCUMENTATION-MAP-001';
const logGap = 'GAP-DOCUMENTATION-CHANGELOG-001';
const blocked = (gap: string) => 'documentation CLEAR blocked: ' + gap;

describe('documentation CLEAR public ZOMBIES boundary', () => {
  test('policy validation rejects invalid schema, path binding and timestamp', () => {
    const policy = {
      schema: 'DocumentationPolicy/v1',
      policy_id: 'policy-validation',
      project_id: 'project-one',
      source_path: 'docs/policy.json',
      owner: 'project:project-one',
      required: true,
      canonical_roots: ['docs/agent-instructions'],
      map_paths: ['docs/agent-instructions/index.md'],
      excluded_roots: ['.agent'],
      changelog_required: false,
      changelog_path: null,
      relations: ['owns'],
      updated_at: '2026-10-19T00:00:00.000Z',
    };

    expect(validateDocumentationPolicy(policy, policy.source_path)).toMatchObject({
      schema: 'DocumentationPolicy/v1',
      source_path: policy.source_path,
    });
    expect(() =>
      validateDocumentationPolicy({ ...policy, schema: 'DocumentationPolicy/v2' }, policy.source_path),
    ).toThrow('documentation policy schema invalid');
    expect(() => validateDocumentationPolicy(policy, 'docs/other-policy.json')).toThrow(
      'documentation policy source path differs from config',
    );
    expect(() => validateDocumentationPolicy({ ...policy, updated_at: 'not-a-timestamp' }, policy.source_path)).toThrow(
      'documentation policy timestamp invalid',
    );
  });

  test('Zero: CLEAR rejects missing baseline and absent accepted work scope', () =>
    withClear(async (f) => {
      await Promise.resolve(expect(f.operation('closeout')).rejects.toThrow());
      f.remove(scopePath);
      await Promise.resolve(expect(runtime.executeDocumentationClearFromWork(f.input, 'baseline')).rejects.toThrow());
    }));

  for (const [title, identity] of [
    ['CLEAR rejects non-record scope and foreign policy before creating a baseline', false],
    ['scope and identity failures leave work and governed documents intact', true],
  ] as const)
    test(title, () =>
      withClear(async (f) => {
        const scope = f.read(scopePath);
        const policy = f.read(policyPath);
        const document = f.read(doc);

        const reject = async (path: string, bytes: string, error: string) => {
          f.write(path, bytes);
          await Promise.resolve(expect(f.fromWork('baseline')).rejects.toThrow(error));
          expect(f.read(scopePath)).toEqual(path === scopePath ? Buffer.from(bytes) : scope);
          expect(f.read(policyPath)).toEqual(path === policyPath ? Buffer.from(bytes) : policy);
          expect(f.read(doc)).toEqual(document);
          expect(f.exists(baselinePath)).toBe(false);
          f.write(path, path === scopePath ? scope : policy);
        };

        if (identity) {
          expect(() => produce({ ...f.input, repository_id: 'foreign', phase: 'baseline' })).toThrow(
            'documentation repository binding invalid',
          );

          for (const work_id of ['', '../bad', 'a'.repeat(129)]) {
            const operation = runtime.executeDocumentationClearOperation({ ...f.input, work_id }, 'baseline');
            await Promise.resolve(expect(operation).rejects.toThrow('documentation work id invalid'));
            const work = runtime.executeDocumentationClearFromWork({ ...f.workInput, work_id }, 'baseline');
            await Promise.resolve(expect(work).rejects.toThrow('documentation work id invalid'));
          }

          await reject(scopePath, line({ ...f.scope, work_id: 'foreign' }), 'documentation work scope binding invalid');
        } else {
          for (const value of [null, 42, []])
            await reject(scopePath, JSON.stringify(value) + '\n', 'documentation record invalid');
          const foreign = line({ ...f.policyRecord(), project_id: 'foreign-project' });
          await reject(policyPath, foreign, 'documentation policy project identity differs from current project');
        }

        expect((await f.fromWork('baseline')).status).toBe('pass');
        expect(f.exists(baselinePath)).toBe(true);
      }),
    );

  test(
    'One: CLEAR public APIs create and verify one bound closeout',
    () =>
      withClear(async (f) => {
        expect((await f.fromWork('baseline')).status).toBe('pass');
        const result = await f.fromWork('closeout');
        const checkpoint = f.checkpoint(result.path);
        expect(result.checkpoint_digest).toBe(checkpoint.digest);
        expect(f.validate(checkpoint)).toEqual(checkpoint);
        expect(verify(f.reference(result, checkpoint))).toEqual(checkpoint);
        expect((await f.operation('verify')).checkpoint_digest).toBe(checkpoint.digest);
      }),
    twoWrites,
  );

  test(
    'Many: CLEAR cycles advance and reject an older generation',
    () =>
      withClear(async (f) => {
        const first = await f.closed();
        await f.operation('baseline');
        const second = await f.operation('closeout');
        expect(f.checkpoint(second.path).status).toBe('pass');
        expect(second.path).toContain('documentation-closeout-0002.v1.json');
        expect(() => verify({ ...first.reference, expected_cycle: 2 })).toThrow(/generation/);
        expect((await f.operation('verify')).path).toBe(second.path);
      }),
    twoWrites,
  );

  test('Boundary: CLEAR rejects unsafe scope and reference paths', () =>
    withClear(async (f) => {
      expect(() => produce({ ...f.input, scope_paths: ['../outside.md'], phase: 'baseline' })).toThrow(/safe/);
      const { reference } = await f.closed();
      expect(() => verify({ ...reference, reference_path: '../outside.json' })).toThrow(/path/);
    }));

  test('Interface: CLEAR checkpoints retain typed public identity and digest', () =>
    withClear(async (f) => {
      const { result, checkpoint } = await f.closed();
      expect(checkpoint).toMatchObject({
        schema: 'DocumentationClearCheckpoint/v1',
        work_id: f.input.work_id,
        phase: 'closeout',
        status: 'pass',
        required: true,
        baseline_path: baselinePath,
      });
      expect(result.checkpoint_digest).toBe(checkpoint.digest);
      expect(resign(checkpoint).digest).toBe(checkpoint.digest);
    }));

  test('Exception: CLEAR detects changed document and checkpoint bytes', () =>
    withClear(async (f) => {
      const { result, checkpoint, reference } = await f.closed();
      f.write(doc, 'changed\n');
      expect(() => f.validate(checkpoint)).toThrow(/stale/);
      f.write(doc, 'current\n');
      f.write(result.path, line({ ...checkpoint, status: 'blocked' }));
      await Promise.resolve(expect(f.operation('verify')).rejects.toThrow(/digest/));
      expect(() => verify(reference)).toThrow(/bytes changed/);
    }));

  test('CLEAR rejects mismatched reference and baseline bindings before accepting restored bytes', () =>
    withClear(async (f) => {
      const { checkpoint, reference, result } = await f.closed();
      const closeout = f.read(result.path);
      expect(() => verify({ ...reference, reference_id: 'foreign' })).toThrow(/reference identity invalid/);

      for (const change of [
        { baseline_path: baselinePath.replace('0001', '0002') },
        { clear_id: 'documentation-clear-clear-zombies-closeout-0002' },
      ]) {
        const altered = { ...checkpoint, ...change };
        const bytes = line(altered);
        f.write(result.path, bytes);
        const rebound = { ...reference, reference_sha256: digest(bytes), reference_id: altered.clear_id };
        expect(() => verify(rebound)).toThrow(/reference cycle invalid/);
      }

      f.write(result.path, closeout);
      expect(verify(reference)).toEqual(checkpoint);
      const changed = (patch: Partial<typeof checkpoint>) => f.validate(resign({ ...checkpoint, ...patch }));
      expect(() => changed({ baseline_path: null })).toThrow(/baseline missing/);
      expect(() => changed({ baseline_path: '.agent/work/invalid.json' })).toThrow(/baseline cycle invalid/);
      expect(checkpoint.baseline_path).toBe(baselinePath);
      const before = f.read(baselinePath);
      const future = resign({ ...f.checkpoint(baselinePath), created_at: '9999-01-01T00:00:00.000Z' });
      f.write(baselinePath, line(future));
      expect(() => changed({ baseline_digest: future.digest })).toThrow(/baseline binding stale/);
      f.write(baselinePath, before);
      expect(f.validate(checkpoint)).toEqual(checkpoint);
    }));

  for (const [title, missing] of [
    ['direct closeout reports a missing baseline while retaining supplied path validation', true],
    ['producer validates checkpoint schema and timestamp before accepting a restored baseline', false],
  ] as const)
    test(title, () =>
      withClear((f) => {
        const before = f.read(doc);
        const input = { ...f.input, phase: 'closeout' as const };
        const blocked = { status: 'blocked', baseline_path: null, gaps: ['GAP-DOCUMENTATION-BASELINE-001'] };

        const baseline = f.produce();
        const close = (value: typeof baseline) => produce({ ...input, baseline: value, baseline_path: baselinePath });

        if (missing) {
          expect(produce(input)).toMatchObject({ ...blocked, baseline_digest: null });

          for (const baseline_path of ['', '../outside.json'])
            expect(() => produce({ ...input, baseline_path })).toThrow();
          expect(f.read(doc)).toEqual(before);
          expect(produce({ ...input, baseline })).toMatchObject({ ...blocked, baseline_digest: baseline.digest });
        } else {
          const { invalidSchema, invalidTime, inconsistent } = clear.restoredBaselines(baseline);
          expect(() => close(invalidSchema)).toThrow('documentation CLEAR checkpoint schema invalid');
          expect(() => close(invalidTime)).toThrow('documentation CLEAR checkpoint timestamp invalid');

          for (const changed of inconsistent)
            expect(close(changed)).toMatchObject({ status: 'blocked', gaps: [staleGap] });
        }

        expect(f.read(doc)).toEqual(before);
        expect(close(baseline).status).toBe('pass');
      }),
    );

  test('map links distinguish external, excluded and missing governed targets', () =>
    withClear((f) => {
      const policy = f.policyRecord();
      f.write(
        policyPath,
        line({ ...policy, excluded_roots: ['.agent', '.planning', 'docs/agent-instructions/excluded'] }),
      );
      const excluded = 'docs/agent-instructions/excluded/present.md';
      const nested = 'docs/agent-instructions/nested/present.md';
      f.write(excluded, 'excluded\n');
      f.write(nested, 'nested\n');

      const map =
        '[external](https://example.test/a) [fragment](#part) [outside](../../elsewhere.md) [nested](nested/present.md) [excluded](excluded/present.md)\n';

      f.write(mapPath, map);
      const baseline = f.produce();
      expect(baseline.status).toBe('pass');
      const paths = baseline.documents.map((row) => row.path);
      expect(paths).toContain(nested);
      expect(paths).not.toContain(excluded);
      const broken = map + '[missing](excluded/missing.md)\n';
      f.write(mapPath, broken);
      expect(f.produce()).toMatchObject({ status: 'blocked', gaps: [mapGap] });
      expect(f.read(mapPath).toString()).toBe(broken);
      f.write('docs/agent-instructions/excluded/missing.md', 'created\n');
      expect(f.produce().status).toBe('pass');
    }));

  for (const [title, typed] of [
    ['producer reports missing governed scope and missing required changelog path', false],
    ['invalid typed changelog payload blocks closeout until repaired', true],
  ] as const)
    test(title, () =>
      withClear(
        async (f) => {
          const policy = f.policyRecord();

          if (!typed) f.write(policyPath, line({ ...policy, changelog_required: true, changelog_path: null }));
          const baseline = f.produce();
          const input = { ...f.input, phase: 'closeout' as const, baseline, baseline_path: baselinePath };
          const denied = { status: 'blocked', gaps: [logGap] };

          if (typed) {
            const published = await f.operation('baseline');
            expect(f.checkpoint(published.path).digest).toBe(published.checkpoint_digest);
            f.write(logPath, line({ schema: 'DocumentationChangeEvent/v1', operation: 7 }));
            expect(produce(input)).toMatchObject(denied);
            f.write(logPath, '');
            expect(produce(input).status).toBe('pass');
          } else {
            expect(baseline).toMatchObject(denied);
            const missing = produce({ ...input, scope_paths: ['docs/agent-instructions/missing.md'] });
            expect(missing.gaps).toContain('GAP-DOCUMENTATION-SCOPE-001');
            expect(missing.gaps).toContain(logGap);
            f.write(policyPath, line({ ...policy, required: false }));
            expect(f.produce()).toMatchObject({ required: false, status: 'not_required', gaps: [] });
            f.write(policyPath, line(policy));
            expect(f.produce().status).toBe('pass');
          }
        },
        { changelogRequired: typed },
      ),
    );

  for (const [title, socket, error] of [
    [
      'inventory rejects a real symlink and accepts the repaired canonical root',
      false,
      'documentation inventory contains a reparse point',
    ],
    [
      'inventory rejects a real unix socket and accepts the repaired canonical root',
      true,
      'documentation inventory contains an unsupported path',
    ],
  ] as const)
    test(title, () =>
      withClear(
        async (f) => {
          const { baseline_path, bytes } = f.baseline();
          const target = f.read(doc);
          {
            using _obstruction = f.obstruction(socket);
            expect(f.produce).toThrow(error);
            expect(f.read(baseline_path)).toEqual(bytes);
            expect(f.read(doc)).toEqual(target);
          }

          expect((await f.operation('closeout')).status).toBe('pass');
          expect(f.read(baseline_path)).toEqual(bytes);
        },
        { shortRoot: socket },
      ),
    );

  for (const [title, gap] of [
    ['policy change without a transition blocks the baseline until exact restoration', staleGap],
    ['CLEAR denies a missing canonical map target without changing persisted state, then accepts its repair', mapGap],
  ] as const)
    test(title, () =>
      withClear(async (f) => {
        const { baseline, baseline_path, bytes, closeInput } = f.baseline();
        expect(baseline.status).toBe('pass');
        const policy = f.read(policyPath);
        const missing = 'docs/agent-instructions/missing.md';

        if (gap === mapGap) f.write(mapPath, '[Missing target](missing.md)\n');
        else f.write(policyPath, line({ ...f.policyRecord(), owner: 'project:changed-owner' }));
        const denied = produce(gap === mapGap ? { ...closeInput, cycle: 1 } : closeInput);
        expect(denied.status).toBe('blocked');
        expect(denied.gaps).toEqual([gap]);
        await Promise.resolve(expect(f.operation('closeout')).rejects.toThrow(blocked(gap)));
        expect(f.read(baseline_path)).toEqual(bytes);
        expect(f.exists(closeoutPath)).toBe(false);

        if (gap === mapGap) f.write(missing, 'repaired target\n');
        else f.write(policyPath, policy);
        const repaired = await f.operation('closeout');
        const checkpoint = f.checkpoint(repaired.path);
        expect(repaired.status).toBe('pass');
        expect(checkpoint.status).toBe('pass');
        expect(checkpoint.gaps).toEqual([]);

        if (gap === mapGap) expect(checkpoint.documents.some((row) => row.path === missing)).toBe(true);
        expect(f.read(baseline_path)).toEqual(bytes);
      }),
    );

  test('closeout requires real init and delete events for changed inventory', () =>
    withClear(
      async (f) => {
        const oldPath = 'docs/agent-instructions/old.md';
        const newPath = 'docs/agent-instructions/new.md';
        const oldBody = 'old documentation\n';
        const newBody = 'new documentation\n';
        f.write(oldPath, oldBody);
        const { baseline, baseline_path, bytes } = f.baseline();
        expect(baseline.documents).toContainEqual(documentRow(oldPath, oldBody));
        expect(baseline.documents.some((row) => row.path === newPath)).toBe(false);
        f.remove(oldPath);
        f.write(newPath, newBody);
        await Promise.resolve(expect(f.operation('closeout')).rejects.toThrow(blocked(logGap)));
        expect(f.read(baseline_path)).toEqual(bytes);
        expect(f.read(newPath).toString()).toBe(newBody);
        const init = f.event('init-new', 'init', newPath, '', newBody);
        const deleted = f.event('delete-old', 'delete', oldPath, oldBody, '');
        f.write(logPath, line(init) + line({ ...deleted, timestamp: init.timestamp }));
        const result = await f.operation('closeout');
        const checkpoint = f.checkpoint(result.path);
        expect(checkpoint).toMatchObject({ status: 'pass', gaps: [], baseline_digest: baseline.digest });
        expect(checkpoint.documents).toContainEqual(documentRow(newPath, newBody));
        expect(checkpoint.documents.some((row) => row.path === oldPath)).toBe(false);
        expect(f.read(baseline_path)).toEqual(bytes);
        expect((await f.operation('verify')).path).toBe(result.path);
      },
      { changelogRequired: true },
    ));

  test('Simple: CLEAR creates a valid baseline for an ordinary scope', () =>
    withClear((f) => {
      const checkpoint = f.produce();
      expect(checkpoint.status).toBe('pass');
      expect(checkpoint.baseline_path).toBeNull();
      expect(checkpoint.documents.some((row) => row.path === f.input.scope_paths[0])).toBe(true);
    }));

  for (const [title, foreign] of [
    ['closeout accepts a real finalize event for a changed governed document', false],
    ['closeout blocks a typed event from another source revision', true],
  ] as const)
    test(title, () =>
      withClear(
        async (f) => {
          const { baseline, closeInput } = f.baseline();
          f.write(doc, after);
          const id = foreign ? 'foreign-revision-finalize' : 'finalize-current-1';
          const event = f.event(id, 'finalize', doc, 'current\n', after);
          f.write(logPath, line(foreign ? { ...event, source_revision: 'another-revision' } : event));
          const direct = () => expectReturned(() => produce({ ...closeInput, cycle: 1 }));

          if (foreign) {
            const denied = direct();
            expect(denied.status).toBe('blocked');
            expect(denied.gaps).toContain(logGap);
            expect(() => f.validate(denied)).toThrow(/not ready/);

            return;
          }

          const result = await expectAsyncReturned(() => f.operation('closeout'));
          const checkpoint = f.checkpoint(result.path);
          expect(checkpoint.status).toBe('pass');
          expect(checkpoint.gaps).toEqual([]);
          expect(checkpoint.baseline_digest).toBe(baseline.digest);
          expect(expectReturned(() => f.validate(checkpoint))).toEqual(checkpoint);
          expect(checkpoint.documents).toContainEqual(documentRow(doc, after));
          const produced = direct();
          expect(produced).toMatchObject({
            inventory_digest: checkpoint.inventory_digest,
            documents: checkpoint.documents,
            baseline_path: checkpoint.baseline_path,
            baseline_digest: checkpoint.baseline_digest,
            policy_id: checkpoint.policy_id,
            policy_digest: checkpoint.policy_digest,
            scope_digest: checkpoint.scope_digest,
            status: checkpoint.status,
            gaps: checkpoint.gaps,
          });
          expect(resign(produced).digest).toBe(produced.digest);
          expect(f.validate(produced)).toEqual(produced);
        },
        { changelogRequired: true },
      ),
    );

  test(
    'closeout rejects typed events with incorrect document hashes and accepts the correct binding',
    async () => {
      for (const wrongField of ['before_sha256', 'after_sha256'] as const) {
        await withClear(
          async (f) => {
            const { baseline_path, bytes } = f.baseline();
            const before = f.read(doc);
            f.write(doc, after);
            const event = f.event('finalize-current-hash', 'finalize', doc, before, after);
            f.write(logPath, line({ ...event, [wrongField]: '0'.repeat(64) }));
            await Promise.resolve(expect(f.operation('closeout')).rejects.toThrow(blocked(logGap)));
            expect(f.read(baseline_path)).toEqual(bytes);
            f.write(logPath, line(event));
            const result = await f.operation('closeout');
            expect(result.status).toBe('pass');
            expect(f.checkpoint(result.path).gaps).toEqual([]);
            expect((await f.operation('verify')).path).toBe(result.path);
          },
          { changelogRequired: true },
        );
      }
    },
    twoWrites,
  );
  test('CLEAR document paths reject absolute, traversal, empty-segment, and platform-specific spellings', () => {
    for (const unsafe of [
      '',
      '/etc/passwd',
      '../outside.md',
      'docs/../outside.md',
      'docs//current.md',
      'docs\\current.md',
      'C:current.md',
    ]) {
      expect(() => documentationRelativePath(unsafe)).toThrow('documentation path is not safe and repository-relative');
    }

    expect(documentationRelativePath('docs/agent-instructions/current.md')).toBe('docs/agent-instructions/current.md');
  });
});
