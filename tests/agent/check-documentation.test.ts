import { expect, test } from 'bun:test';
import path from 'node:path';
import { checkDocumentation, headingAnchors } from '../../tooling/agent/check-documentation.ts';

test('documentation anchors preserve Unicode and duplicate heading identity', () => {
  expect([...headingAnchors('# Привіт світ\n## Policy\n## Policy\n```md\n# Ignored\n```')]).toEqual([
    'привіт-світ',
    'policy',
    'policy-1',
  ]);
});

test('documentation check detects lost headings and targets without rereading shared targets', () => {
  const root = path.resolve('/repo');
  const a = path.join(root, 'a.md');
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
  expect(reads.filter((file) => file === b)).toHaveLength(1);
});

test('documentation check bounds local references and handles encoded spaces', () => {
  const root = path.resolve('/repo');
  const a = path.join(root, 'a.md');
  const spaced = path.join(root, 'my doc.md');
  const files = new Map([
    [
      a,
      '[same](#here) [space](<my%20doc.md#title>) [outside](../private.md) [invalid](%QQ.md)',
    ],
    [spaced, '## Title'],
  ]);
  files.set(a, '# Here\n' + files.get(a));
  const report = checkDocumentation(root, ['a.md'], (file) => files.get(file));
  expect(report.failures).toEqual(['a.md: link leaves repository ../private.md', 'a.md: malformed link %QQ.md']);
});
