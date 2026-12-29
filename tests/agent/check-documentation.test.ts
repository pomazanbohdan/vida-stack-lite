import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { checkDocumentation, headingAnchors } from '../../tooling/agent/check-documentation.ts';
import { checkExamples } from '../../tooling/agent/documentation-examples.ts';
import { auditDocumentation } from '../../tooling/agent/audit-documentation.ts';

test('audit rejects empty selections and reports missing documents without Git metadata', () => {
  expect(() => auditDocumentation([])).toThrow('Empty documentation corpus');
  expect(auditDocumentation(['missing-document-fixture.md']).failures).toContain(
    'missing-document-fixture.md: missing selected document',
  );
});

test('examples reject stale paths, scripts, CLI names and pins without executing snippets', () => {
  const contracts = {
    paths: new Set(['packages/agent/src']),
    scripts: new Set(['test']),
    versions: new Map([['bun', '1.5.0'], ['vex', '1.27.4']]),
  };
  const source = [
    '`packages/agent/src` `bun run test` `vida-agent version` Bun 1.5.0',
    '~~~sh',
    'vida-agent nonexistent',
    'bun run typo',
    '~~~',
    '`packages/agent/missing.ts` Vex 0.0.1',
    'A retained WSL run on Bun 1.4.5',
  ].join('\n');
  const result = checkExamples('example.md', source, contracts);
  expect(result.counts).toEqual({ paths: 2, commands: 4, versions: 2 });
  expect(result.failures).toEqual([
    'example.md:3: unknown command vida-agent nonexistent',
    'example.md:4: unknown command bun run typo',
    'example.md:6: unknown repository path packages/agent/missing.ts',
    'example.md:6: Vex 0.0.1 expected 1.27.4',
  ]);
});

const root = path.resolve('/repo');
const a = path.join(root, 'a.md');

test('root instructions match the rendered Agent template', () => {
  const read = (file: string) => readFileSync(path.resolve(import.meta.dir, '../..', file), 'utf8').replaceAll('\r\n', '\n');
  expect(read('AGENTS.md')).toBe(read('packages/agent/templates/AGENTS.template.md').replaceAll('{{BUNDLE}}', 'vida-agent'));
});

test('documentation anchors preserve Unicode and duplicate heading identity', () => {
  expect([...headingAnchors('# Привіт світ\n## Policy\n## Policy\n```md\n# Ignored\n```')]).toEqual([
    'привіт-світ',
    'policy',
    'policy-1',
  ]);
});

test('documentation check detects lost headings and targets without rereading shared targets', () => {
  const b = path.join(root, 'b.md');
  const files = new Map([
    [
      a,
      '[good](b.md#policy) [lost](b.md#old) [missing](missing.md) [external](https://example.test/)\n```md\n[x](ignored.md)\n```',
    ],
    [b, '## Policy'],
  ]);
  const reads: string[] = [];
  const report = checkDocumentation(root, ['a.md', 'a.md'], (file) => {
    reads.push(file);
    return files.get(file);
  });
  expect(report.selectedDocuments).toBe(1);
  expect(report.localLinks).toBe(3);
  expect(report.failures).toEqual(['a.md: missing heading b.md#old', 'a.md: missing target missing.md']);
  expect(reads.sort()).toEqual([a, b, path.join(root, 'missing.md')].sort());
});

test('documentation check bounds local references and handles encoded spaces', () => {
  const spaced = path.join(root, 'my doc.md');
  const files = new Map([
    [a, '# Here\n[same](#here) [space](<my%20doc.md#title>) [outside](../private.md) [invalid](%QQ.md)'],
    [spaced, '## Title'],
  ]);
  const reads: string[] = [];
  const report = checkDocumentation(root, ['a.md'], (file) => {
    reads.push(file);
    return files.get(file);
  });
  expect(report.localLinks).toBe(4);
  expect(reads.sort()).toEqual([a, spaced].sort());
  expect(report.failures).toEqual(['a.md: link leaves repository ../private.md', 'a.md: malformed link %QQ.md']);
});
