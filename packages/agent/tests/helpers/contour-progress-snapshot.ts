import path from 'node:path';
import { expect } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {
  contourAttempts as observe,
  mergeContourProgress as merge,
  renderContourProgress as render,
  serializeContourProgress,
} from '../../tooling/contour-progress.ts';
import {
  recordContourReport,
  runContourProgress as run,
  readContourArtifact,
  repackContourProgressSnapshot,
} from '../../tooling/contour-progress-cli.ts';
import { canonicalJsonDigest } from '../../src/contracts/canonical-json-core.ts';
import * as data from './contour-progress-fixture.ts';

const { coverage, receipt, empty, jsonFile, mutation, oneOfActive } = data;

export const cases = {
  'publication interruption after JSON commit is repaired by regenerating Markdown from the snapshot'() {
    const root = mkdtempSync(path.join(tmpdir(), 'contour-publication-'));

    try {
      recordContourReport(root, coverage(), '/retained/coverage.json');
      recordContourReport(root, mutation(), '/retained/mutation.json');
      const output = path.join(root, 'published');
      const document = path.join(output, 'CONTOUR-STATUS.md');
      mkdirSync(document, { recursive: true });
      expect(() => run(['--output', output], root)).toThrow();
      const committed = readFileSync(path.join(output, 'CONTOUR-STATUS.json'), 'utf8');
      rmSync(document, { recursive: true });
      run(['--output', output], root);
      expect(readFileSync(path.join(output, 'CONTOUR-STATUS.json'), 'utf8')).toBe(committed);
      expect(readFileSync(document, 'utf8')).toContain(oneOfActive);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  'bounded publisher normalizes repeated immutable digests and reloads every over-limit attempt'() {
    const root = mkdtempSync(path.join(tmpdir(), 'contour-compact-publication-'));

    try {
      const base = observe({ ...coverage(), run_id: 'large-0' }, receipt)[0]!;

      const sharedDigests = Array.from({ length: 224 }, (_, index) => ({
        path: `packages/agent/tooling/contour-fixture/shared-input-${String(index).padStart(4, '0')}.typescript.ts`,
        sha256: 'a'.repeat(64),
      }));

      const attempts = Array.from({ length: 720 }, (_, index) => ({
        ...base,
        run_id: `large-${index}`,
        artifact: `/retained/coverage-${index}.json`,
        tools: sharedDigests,
        closure: sharedDigests,
      }));

      const legacyBytes = Buffer.byteLength(JSON.stringify({ schema: 'VidaContourProgress/v1', attempts }));
      expect(legacyBytes).toBeGreaterThan(32 * 1024 * 1024);

      run([], root, attempts);

      const publishedFile = path.join(root, 'coverage/bun-unified/contours/CONTOUR-STATUS.json');
      const publishedBytes = readContourArtifact(publishedFile);
      expect(publishedBytes.byteLength).toBeLessThanOrEqual(32 * 1024 * 1024);
      const persisted: unknown = JSON.parse(publishedBytes.toString('utf8'));
      expect(persisted).toMatchObject({ schema: 'VidaContourProgress/v3' });
      const reloaded = merge(persisted, []);
      expect(reloaded.attempts).toHaveLength(attempts.length);
      expect(reloaded.attempts[0]!.tools).toEqual(sharedDigests);
      expect(reloaded.attempts[0]!.closure).toEqual(sharedDigests);
      expect(reloaded.attempts.find((attempt) => attempt.run_id === 'large-719')).toMatchObject({
        run_id: 'large-719',
        artifact: '/retained/coverage-719.json',
        tools: sharedDigests,
        closure: sharedDigests,
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  'compact contour snapshots reject modified catalog content and missing references'() {
    const attempt = observe(coverage(), receipt)[0]!;
    const compact = serializeContourProgress(merge(empty, [attempt]));
    const catalogId = Object.keys(compact.digest_catalog)[0]!;
    expect(compact.digest_catalog[catalogId]!.length).toBeGreaterThan(0);

    const changedContent = structuredClone(compact);
    changedContent.digest_entries[changedContent.digest_catalog[catalogId]![0]!]!.sha256 = 'f'.repeat(64);
    expect(() => merge(changedContent, [])).toThrow('Contour digest catalog content does not match its identity.');

    const missingReference = structuredClone(compact);
    delete missingReference.digest_catalog[catalogId];
    expect(() => merge(missingReference, [])).toThrow('Compact contour attempt has unresolved digest references.');
  },
  'compact contour snapshots intern near-equal lists and preserve all attempts across v1/v2/v3'() {
    const base = observe(coverage(), receipt)[0]!;
    const shared = Array.from({ length: 64 }, (_, index) => data.digest(`shared-${String(index).padStart(3, '0')}.ts`));

    const attempts = Array.from({ length: 96 }, (_, index) => ({
      ...base,
      run_id: `near-${String(index).padStart(3, '0')}`,
      tools: [...shared, { path: 'variant.ts', sha256: index.toString(16).padStart(64, '0') }],
      closure: [...shared, { path: 'variant.ts', sha256: index.toString(16).padStart(64, '0') }],
    }));

    const expected = merge(empty, attempts);
    const packed = serializeContourProgress(expected);

    const legacy = {
      schema: 'VidaContourProgress/v2',
      digest_catalog: Object.fromEntries(
        Object.entries(packed.digest_catalog).map(([id, indices]) => [
          id,
          indices.map((index) => packed.digest_entries[index]!),
        ]),
      ),
      attempts: packed.attempts,
    };

    expect(packed.digest_entries.filter((entry) => entry.path.startsWith('shared-'))).toEqual(shared);
    expect(packed.digest_entries.filter((entry) => entry.path === 'variant.ts')).toHaveLength(attempts.length);
    expect(merge(packed, [])).toEqual(expected);
    expect(merge(legacy, [])).toEqual(expected);
    expect(serializeContourProgress(merge(legacy, []))).toEqual(packed);
    expect(serializeContourProgress(merge(expected, []))).toEqual(packed);
  },
  'compact contour v3 rejects malformed indices, entries, references and noncanonical lists'() {
    const packed = serializeContourProgress(merge(empty, observe(coverage(), receipt)));
    const catalogId = Object.keys(packed.digest_catalog).find((id) => packed.digest_catalog[id]!.length > 1)!;
    const firstIndex = packed.digest_catalog[catalogId]![0]!;

    for (const invalid of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, packed.digest_entries.length]) {
      const changed = structuredClone(packed);
      changed.digest_catalog[catalogId]![0] = invalid;
      expect(() => merge(changed, [])).toThrow();
    }

    const duplicateIndex = structuredClone(packed);
    duplicateIndex.digest_catalog[catalogId]!.push(firstIndex);
    expect(() => merge(duplicateIndex, [])).toThrow('Duplicate contour input.');
    const unsorted = structuredClone(packed);
    unsorted.digest_catalog[catalogId]!.reverse();
    expect(() => merge(unsorted, [])).toThrow('Contour digest catalog content does not match its identity.');
    const extraEntry = structuredClone(packed);
    extraEntry.digest_entries.push(data.digest('unreferenced.ts'));
    expect(() => merge(extraEntry, [])).toThrow('Packed contour snapshot has unreferenced entries.');
    const duplicateEntry = structuredClone(packed);
    duplicateEntry.digest_entries.push({ ...duplicateEntry.digest_entries[firstIndex]! });
    expect(() => merge(duplicateEntry, [])).toThrow('Packed contour digest entries are duplicated.');
    const malformedEntry = structuredClone(packed);
    Object.assign(malformedEntry.digest_entries[firstIndex]!, { extra: true });
    expect(() => merge(malformedEntry, [])).toThrow('Invalid packed contour snapshot.');
    const invalidHash = structuredClone(packed);
    invalidHash.digest_entries[firstIndex]!.sha256 = 'not-a-digest';
    expect(() => merge(invalidHash, [])).toThrow('Invalid packed contour snapshot.');
    const missingField = structuredClone(packed);
    Reflect.deleteProperty(missingField.attempts[0]!.digest_refs, 'tools');
    expect(() => merge(missingField, [])).toThrow('Compact contour attempt has unresolved digest references.');
    const extraField = structuredClone(packed);
    Object.assign(extraField.attempts[0]!.digest_refs, { extra: catalogId });
    expect(() => merge(extraField, [])).toThrow('Compact contour attempt has unresolved digest references.');
    const extraCatalog = structuredClone(packed);
    extraCatalog.digest_catalog[canonicalJsonDigest([])] = [];
    expect(() => merge(extraCatalog, [])).toThrow('Compact contour snapshot has unreferenced evidence.');
  },
  'legacy mutation summary needs its captured descriptor and rejects a foreign descriptor without losing the snapshot'() {
    const root = mkdtempSync(path.join(tmpdir(), 'contour-selection-'));

    try {
      const raw = mutation();
      const binding = raw.partition_source_bindings[0]!;

      const legacy = {
        ...raw,
        input_fingerprint: 'e'.repeat(64),
        test_fingerprint: 'f'.repeat(64),
        partition_source_bindings: [
          { partition: binding.partition, source_inputs: binding.source_inputs, source_fingerprint: 'd'.repeat(64) },
        ],
      };

      const descriptor = {
        schema: 'MutationInputDescriptor/v3',
        partition: binding.partition,
        tests: binding.tests,
        input_fingerprint: legacy.input_fingerprint,
        test_fingerprint: legacy.test_fingerprint,
        tool_fingerprint: legacy.tool_fingerprint,
        partition_source_fingerprint: 'd'.repeat(64),
        partition_source_inputs: binding.source_inputs,
        test_inputs: legacy.test_inputs,
        tool_inputs: legacy.tool_inputs,
      };

      const report = path.join(root, 'report.json'),
        selection = path.join(root, 'selection.json');

      jsonFile(report, legacy);
      jsonFile(selection, descriptor);
      recordContourReport(root, coverage(), '/retained/coverage.json');
      const output = path.join(root, 'published');
      run(['--output', output, '--report', report], root);
      expect(readFileSync(path.join(output, 'CONTOUR-STATUS.md'), 'utf8')).toContain(data.zeroOfActive);
      run(['--output', output, '--report', report, '--selection', selection], root);
      expect(readFileSync(path.join(output, 'CONTOUR-STATUS.md'), 'utf8')).toContain(oneOfActive);
      const before = readFileSync(path.join(output, 'CONTOUR-STATUS.json'), 'utf8');
      jsonFile(selection, { ...descriptor, input_fingerprint: '0'.repeat(64) });
      expect(() => run(['--output', output, '--report', report, '--selection', selection], root)).toThrow(
        'selection differs',
      );
      expect(readFileSync(path.join(output, 'CONTOUR-STATUS.json'), 'utf8')).toBe(before);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  'file adapter merges independent producer outputs, publishes a snapshot and preserves it after input failure'() {
    const root = mkdtempSync(path.join(tmpdir(), 'contour-progress-'));

    try {
      recordContourReport(root, coverage(), '/retained/coverage.json');
      recordContourReport(root, mutation(), '/retained/mutation.json');

      const observation = path.join(
        root,
        'coverage/bun-unified/contours/observations',
        [coverage().test_selection.contour, 'coverage', coverage().run_id].join('.') + '.json',
      );

      const observationBefore = statSync(observation);
      const observationBytes = readFileSync(observation, 'utf8');
      recordContourReport(root, coverage(), '/retained/coverage.json');
      expect(statSync(observation).ino).toBe(observationBefore.ino);
      expect(readFileSync(observation, 'utf8')).toBe(observationBytes);
      const conflicting = coverage();
      conflicting.metrics[0]!.coverage.lines = { covered: 0, total: 1 };
      expect(() => recordContourReport(root, conflicting, '/retained/changed.json')).toThrow('Conflicting contour run');
      expect(readFileSync(observation, 'utf8')).toBe(observationBytes);
      expect(statSync(observation).ino).toBe(observationBefore.ino);
      const output = path.join(root, 'published');
      run(['--output', output], root);
      const json = path.join(output, 'CONTOUR-STATUS.json');
      const markdown = path.join(output, 'CONTOUR-STATUS.md');
      const before = readFileSync(json, 'utf8');
      const parsed: unknown = JSON.parse(before);
      expect(render(merge(parsed, []))).toBe(readFileSync(markdown, 'utf8'));
      expect(readFileSync(markdown, 'utf8')).toContain(oneOfActive);
      run(['--output', output], root);
      expect(readFileSync(json, 'utf8')).toBe(before);
      const bad = path.join(root, 'bad.json');
      writeFileSync(bad, '{}');
      expect(() => run(['--output', output, '--report', bad], root)).toThrow();
      expect(readFileSync(json, 'utf8')).toBe(before);
      expect(() => run(['--unknown', 'value'], root)).toThrow('Unknown contour option');
      expect(() => run(['--report'], root)).toThrow('Expected');
      expect(() => run(['--output', output, '--snapshot', path.join(root, 'missing.json')], root)).toThrow(
        'Missing explicit contour snapshot',
      );
      expect(readFileSync(json, 'utf8')).toBe(before);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  'compact snapshot repacking preserves admitted attempts without rescanning observation artifacts'() {
    data.verifiedFixture(
      'contour-snapshot-repack-',
      (root) => {
        const output = path.join(root, 'coverage/bun-unified/contours');
        const observations = path.join(output, 'observations');
        mkdirSync(observations, { recursive: true });
        writeFileSync(path.join(observations, 'unadmitted.json'), 'not an admitted observation');
        const expected = merge(empty, observe(coverage(), receipt));
        const target = path.join(output, 'CONTOUR-STATUS.json');
        jsonFile(target, expected);
        expect(repackContourProgressSnapshot(output)).toEqual({
          attempts: expected.attempts.length,
          report: path.join(output, 'CONTOUR-STATUS.md'),
        });
        const encoded: unknown = JSON.parse(readFileSync(target, 'utf8'));
        expect(encoded).toMatchObject({ schema: 'VidaContourProgress/v3' });
        expect(merge(encoded, [])).toEqual(expected);
        const { unchanged } = data.snapshots(output);
        repackContourProgressSnapshot(output);
        unchanged();
        expect(() => run([], root)).toThrow();
        unchanged();
      },
      'contour snapshot repack',
    );
  },
  'compact contour publication preserves both prior files when packed output exceeds the byte bound'() {
    data.verifiedFixture(
      'contour-packed-publication-bound-',
      (root) => {
        const attempt = observe(coverage(), receipt)[0]!;
        run([], root, [attempt]);
        const output = path.join(root, 'coverage/bun-unified/contours');
        const { beforeJson, unchanged } = data.snapshots(output);
        const oversized = { ...attempt, run_id: 'over-limit', artifact: '/retained/' + 'x'.repeat(32 * 1024 * 1024) };
        expect(() => run([], root, [oversized])).toThrow('Contour publication exceeds byte bound.');
        unchanged();
        expect(merge(JSON.parse(beforeJson.toString('utf8')), [])).toEqual(merge(empty, [attempt]));
      },
      'packed contour publication',
    );
  },
};
