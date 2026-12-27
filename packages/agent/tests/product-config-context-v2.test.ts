import { describe, expect, it } from 'bun:test';
import {
  resolveProjectPathMembership,
  resolveSelectedProjectForRepositoryPath,
} from '../src/config/project-context.js';

describe('product context path membership', () => {
  const projects = [
    {
      project_id: 'agent',
      project_root: 'packages/agent',
      product_paths: [
        'packages/agent/src/**',
        'packages/agent/docs/requirements/runtime/system',
        'shared/docs',
        'packages/agent/backlogs',
      ],
    },
    {
      project_id: 'codex',
      project_root: 'packages/codex',
      product_paths: ['packages/codex/src/**', 'shared/docs', 'packages/codex/backlogs'],
    },
  ] as const;

  it('returns every product whose configured code, document, requirements or work path overlaps', () => {
    expect(resolveProjectPathMembership(projects, 'shared/docs/guide.md')).toEqual({
      project_ids: ['agent', 'codex'],
      project_root: null,
      specificity: 2,
    });

    for (const [repositoryPath, id, specificity] of [
      ['packages/agent/docs/requirements/runtime/system/test.md', 'agent', 6],
      ['packages/codex/src/client.ts', 'codex', 4],
      ['packages/agent/backlogs/item.md', 'agent', 3],
    ] as const) {
      expect(resolveProjectPathMembership(projects, repositoryPath)).toEqual({
        project_ids: [id],
        project_root: 'packages/' + id,
        specificity,
      });
    }

    expect(resolveProjectPathMembership(projects, 'packages/other/docs/index.md')).toEqual({
      project_ids: [],
      project_root: null,
      specificity: -1,
    });
  });

  it('keeps cwd out of path identity and requires explicit selection for overlapping products', () => {
    const path = 'shared/docs/guide.md';
    const mixedCase = 'Shared/Docs/guide.md';
    const shared = resolveProjectPathMembership(projects, path, { platform: 'posix' });
    expect(shared.project_ids).toEqual(['agent', 'codex']);
    expect(resolveProjectPathMembership(projects, mixedCase, { platform: 'win32' })).toEqual(shared);
    expect(resolveProjectPathMembership(projects, mixedCase, { platform: 'posix' }).project_ids).toEqual([]);
    expect(() => resolveSelectedProjectForRepositoryPath(projects, path, ['agent', 'codex'])).toThrow(
      /ambiguous selected project membership/,
    );
    expect(resolveSelectedProjectForRepositoryPath(projects, path, ['codex'])).toEqual({
      project_id: 'codex',
      project_root: 'packages/codex',
      specificity: 2,
    });
  });

  it('matches star within one path segment and double-star across segments', () => {
    const selectors = [
      { project_id: 'one', project_root: 'workspace/one', product_paths: ['packages/one/src/*.ts'] },
      { project_id: 'two', project_root: 'workspace/two', product_paths: ['packages/two/src/**/index.ts'] },
    ] as const;

    for (const [repositoryPath, ids] of [
      ['packages/one/src/file.ts', ['one']],
      ['packages/one/src/nested/file.ts', []],
      ['packages/one/srcX/file.ts', []],
      ['packages/two/src/index.ts', ['two']],
      ['packages/two/src/nested/deep/index.ts', ['two']],
      ['packages/two/src/index.tsx', []],
    ] as const)
      expect(resolveProjectPathMembership(selectors, repositoryPath).project_ids).toEqual(ids);
  });

  it('counts each matching product once and keeps its most specific selector', () => {
    const selectors = [
      { project_id: 'z', project_root: 'pkg', product_paths: ['pkg/**', 'pkg/lib/[a]+?.ts'] },
      { project_id: 'a', project_root: 'pkg', product_paths: ['pkg/lib'] },
    ];

    expect(resolveProjectPathMembership(selectors, 'pkg/lib/[a]+1.ts')).toEqual({
      project_ids: ['a', 'z'],
      project_root: 'pkg',
      specificity: 3,
    });
    expect(resolveProjectPathMembership(selectors, 'pkg/lib/[a]+12.ts').specificity).toBe(2);
  });
});
