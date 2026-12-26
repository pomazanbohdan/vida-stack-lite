import { expect } from 'bun:test';
import { expectReturned } from './expect-rejection.ts';
import { createConfiguredMastra, loadRuntimeConfig } from '../../src/index.ts';
import { repositoryRoot, required, fixtureProject } from './runtime-config-yaml-fixtures.ts';

async function expectResearchTools(config: ReturnType<typeof loadRuntimeConfig>) {
  const research = expectReturned(() =>
    createConfiguredMastra(repositoryRoot, {
      work_item: {
        kind: 'research',
        intent: 'information_research',
        project: fixtureProject(config),
        risk_flags: [],
        labels: [],
      },
    }),
  );

  expect(research).not.toBeNull();
  expect(research).toBeTypeOf('object');
  expect(research.profileId).toBe('web-researcher');
  expect(research.hooks).not.toBeNull();
  expect(research.hooks).toBeTypeOf('object');
  expect(research.hooks.beforeToolCall).toBeTypeOf('function');
  const researchBeforeToolCall = required(research.hooks.beforeToolCall, 'research tool hook').bind(research.hooks);

  for (const url of [
    'https://alice@github.com/openai',
    'https://:secret@github.com/openai',
    'https://[malformed.example/openai',
  ]) {
    expect(await researchBeforeToolCall({ toolName: 'web.search', input: { url }, context: {} })).toEqual({
      proceed: false,
      output: 'Mastra tool denied by configured role policy',
    });
  }

  expect(
    await researchBeforeToolCall({
      toolName: 'web.search',
      input: { url: 'https://github.com/openai' },
      context: {},
    }),
  ).toBeUndefined();
  expect(
    await researchBeforeToolCall({
      toolName: 'web.search',
      input: { url: 'https://evil.example/exfiltrate' },
      context: {},
    }),
  ).toEqual({
    proceed: false,
    output: 'Mastra tool denied by configured role policy',
  });
  expect(
    await researchBeforeToolCall({ toolName: 'web.search', input: { url: 'http://github.com/openai' }, context: {} }),
  ).toEqual({
    proceed: false,
    output: 'Mastra tool denied by configured role policy',
  });
  expect(
    await researchBeforeToolCall({
      toolName: 'web.search',
      input: { request: { destination: 'https://evil.example/nested-exfiltrate' } },
      context: {},
    }),
  ).toEqual({
    proceed: false,
    output: 'Mastra tool denied by configured role policy',
  });
  const cyclicDestinations: unknown[] = [];
  cyclicDestinations.push(cyclicDestinations, { url: 'https://evil.example/array-exfiltrate' });
  expect(
    await researchBeforeToolCall({
      toolName: 'web.search',
      input: cyclicDestinations,
      context: {},
    }),
  ).toEqual({
    proceed: false,
    output: 'Mastra tool denied by configured role policy',
  });
  expect(await researchBeforeToolCall({ toolName: 'web.search', input: { query: 'openai' }, context: {} })).toEqual({
    proceed: false,
    output: 'Mastra tool denied by configured role policy',
  });
}

export const toolCases = {
  async 'compiles Mastra from the selected graph and enforces role tools'() {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));

    const result = expectReturned(() =>
      createConfiguredMastra(repositoryRoot, {
        team_id: 'default-development',
        work_item: {
          kind: 'bug',
          intent: 'bug_fix',
          project: fixtureProject(config),
          risk_flags: [],
          labels: [],
        },
      }),
    );

    expect(result).not.toBeNull();
    expect(result).toBeTypeOf('object');
    expect(result.compiled).not.toBeNull();
    expect(result.compiled).toBeTypeOf('object');
    expect(Array.isArray(result.compiled.waves)).toBe(true);
    expect(result.hooks).not.toBeNull();
    expect(result.hooks).toBeTypeOf('object');
    expect(result.hooks.beforeToolCall).toBeTypeOf('function');
    expect(result.agentId).toBe('workflow-dispatcher');
    expect(result.workflowId).toBe('bug_fix');
    expect(result.profileId).toBe('codebase-mapper');
    expect(result.model).toBe('gpt-6-luna');
    expect(result.compiled.waves.flat().find((stage) => stage.id === 'validate_parallel')?.mode).toBe('parallel');
    const beforeToolCall = required(result.hooks.beforeToolCall, 'Mastra tool hook').bind(result.hooks);
    expect(await beforeToolCall({ toolName: 'source.write', input: undefined, context: {} })).toEqual({
      proceed: false,
      output: 'Mastra tool denied by configured role policy',
    });
    expect(await beforeToolCall({ toolName: 'source.read', input: undefined, context: {} })).toBeUndefined();

    await expectResearchTools(config);

    const invalidRequest: NonNullable<Parameters<typeof createConfiguredMastra>[1]> = {
      team_id: 'default-development',
      work_item: {
        kind: 'bug',
        intent: 'bug_fix',
        project: fixtureProject(config),
        risk_flags: [],
        labels: [],
      },
    };

    Reflect.set(invalidRequest, 'profile_id', 'executor');
    expect(() => createConfiguredMastra(repositoryRoot, invalidRequest)).toThrow(/request field/);
  },
};
