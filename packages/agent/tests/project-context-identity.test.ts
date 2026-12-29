import { afterAll, afterEach, expect, test } from 'bun:test';
import { loadProjectContext } from '../src/config/project-context.ts';
import {
  boundary,
  disposeBoundary,
  projectId,
  restoreBoundary,
  secondProjectId,
} from './helpers/project-context-boundary-fixture.ts';

afterEach(restoreBoundary);

afterAll(disposeBoundary);

test('integration metadata cannot select a project or repository', () => {
  const { config, loadConfigFixture, load, repositoryRoot, repositoryId } = boundary();
  const metadata = { id: 'provider-alias', tenant_id: 'tenant-alias', namespace: 'namespace-alias' };

  const active = loadConfigFixture({
    ...config,
    integrations: {
      ...config.integrations,
      providers: config.integrations.providers.map((provider) =>
        provider.project_id === projectId ? { ...provider, ...metadata } : provider,
      ),
    },
  });

  const selected = active.integrations.providers.find((provider) => provider.project_id === projectId);

  expect(selected).toMatchObject(metadata);

  for (const id of [projectId, secondProjectId]) expect(load(id, active).project_ids).toEqual([id]);

  for (const alias of Object.values(metadata)) {
    expect(() => load(alias, active)).toThrow('project identity is not configured: ' + repositoryId + '/' + alias);
    expect(() => loadProjectContext(repositoryRoot, active, alias, projectId)).toThrow(
      'project context repository identity is invalid',
    );
  }
});
