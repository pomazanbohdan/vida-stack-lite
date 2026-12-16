import { afterAll, describe, expect, test } from 'bun:test';
import path from 'node:path';
import { executionBudget } from '../bin/bun.ts';
import { parseJsonUnknown, requireRecord } from './helpers/run-entrypoint-test-support.ts';
import {
  common,
  invoke,
  launcher,
  repositoryRoot,
  setupFixture,
  teardownFixture,
} from './helpers/run-entrypoint-shared.ts';

setupFixture();

afterAll(teardownFixture);

const mutationMode = process.env.AGENT_RUNTIME_MUTATION_PART === 'bun';
const ordinaryDescribe = mutationMode ? describe.skip : describe;

ordinaryDescribe('vida-agent run entrypoint', () => {
  test('requires every explicit argument', () => {
    const childOptions = { budget: executionBudget(5_000, 250) };
    const missing = invoke(common, {}, launcher, childOptions);
    expect(missing.status).toBe(1);
    expect(missing.stdout).toBe('');
    expect(missing.stderr).toContain('GAP-VIDA-RUN-CLI-001');
  });

  test('rejects a raw thread authority input', () => {
    const childOptions = { budget: executionBudget(5_000, 250) };

    const rawThread = invoke(
      [...common, '--workflow', 'information_research_light', '--thread-id', 'forged'],
      {},
      launcher,
      childOptions,
    );

    expect(rawThread.status).toBe(1);
    expect(rawThread.stderr).toContain('GAP-VIDA-RUN-CLI-001');
  });

  test('rejects a legacy tenant authority input', () => {
    const childOptions = { budget: executionBudget(5_000, 250) };

    const legacyTenant = invoke(
      [
        '--project-root',
        repositoryRoot,
        '--tenant',
        'legacy-tenant',
        '--project',
        'fixture-project',
        '--work-path',
        'agent-runtime-new',
        '--work-id',
        'work-17',
        '--attempt',
        '2',
        '--scope-digest',
        'a'.repeat(64),
        '--team',
        'default-development',
        '--kind',
        'research',
        '--intent',
        'information_research',
        '--workflow',
        'information_research_light',
      ],
      {},
      launcher,
      childOptions,
    );

    expect(legacyTenant.status).toBe(1);
    expect(legacyTenant.stderr).toContain('GAP-VIDA-RUN-CLI-001');
  });

  test('blocks before workflow selection when the trusted initialization binding is absent', () => {
    const result = invoke([...common, '--workflow', 'information_research_light']);
    expect(result.status).toBe(1);
    const payload = requireRecord(parseJsonUnknown(result.stderr), 'CLI result');
    expect(payload).toMatchObject({
      schema: 'VidaAgentRunResult/v1',
      status: 'blocked',
      code: 'GAP-VIDA-RUN-CONTEXT-001',
    });
  });

  test('accepts a repeatable exact project set before trusted-host binding', () => {
    const result = invoke([
      '--project-root',
      repositoryRoot,
      '--repository',
      'fixture-repository',
      '--project',
      'fixture-project',
      '--project',
      'second-project',
      '--work-path',
      'agent-runtime-new',
      '--work-id',
      'work-17',
      '--attempt',
      '2',
      '--scope-digest',
      'a'.repeat(64),
      '--team',
      'default-development',
      '--kind',
      'research',
      '--intent',
      'information_research',
      '--workflow',
      'information_research_light',
    ]);

    expect(result.status).toBe(1);
    expect(requireRecord(parseJsonUnknown(result.stderr), 'CLI result').code).toBe('GAP-VIDA-RUN-CONTEXT-001');
    expect(result.stderr).not.toContain('GAP-VIDA-RUN-CLI-001');
  });

  test('does not bypass trusted initialization for a workflow ID that is not configured', () => {
    const result = invoke([...common, '--workflow', 'task_execution']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('GAP-VIDA-RUN-CONTEXT-001');
  });

  test('does not use process environment as project or thread authority', () => {
    const result = invoke([...common, '--workflow', 'information_research_light'], {
      VIDA_PROJECT_ROOT: repositoryRoot,
      CODEX_THREAD_ID: 'forged',
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('GAP-VIDA-RUN-CONTEXT-001');
    expect(result.stderr).not.toContain('forged');
  });

  test('redacts absolute roots and config-derived diagnostics with a bounded stable error', () => {
    const secret = 'run-secret-' + 'x'.repeat(5000);
    const invalidRoot = path.join(repositoryRoot, secret);

    const result = invoke([
      '--project-root',
      invalidRoot,
      '--repository',
      'fixture-repository',
      '--project',
      'fixture-project',
      '--work-path',
      'agent-runtime-new',
      '--work-id',
      'work-17',
      '--attempt',
      '2',
      '--scope-digest',
      'a'.repeat(64),
      '--team',
      'default-development',
      '--kind',
      'research',
      '--intent',
      'information_research',
      '--workflow',
      'information_research_light',
    ]);

    expect(result.status).toBe(1);
    const payload = requireRecord(parseJsonUnknown(result.stderr), 'CLI result');
    expect(payload).toMatchObject({
      schema: 'VidaAgentRunResult/v1',
      status: 'blocked',
      code: 'GAP-VIDA-RUN-CLI-004',
    });
    expect(payload.message).toMatch(/^The project root is unavailable or is not a canonical directory\. Next action: /);
    expect(result.stderr).not.toContain(invalidRoot);
    expect(result.stderr.length).toBeLessThan(512);
  });
});
