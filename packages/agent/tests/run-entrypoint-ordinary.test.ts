import { afterAll, describe, expect, test } from 'bun:test';
import path from 'node:path';
import { parseJsonUnknown, requireRecord } from './helpers/run-entrypoint-test-support.ts';
import { blockedRun, runArguments, invoke, setupFixture, teardownFixture } from './helpers/run-entrypoint-shared.ts';

const mutationMode = process.env.AGENT_RUNTIME_MUTATION_PART === 'bun';
const ordinaryDescribe = mutationMode ? describe.skip : describe;

ordinaryDescribe('vida-agent run entrypoint', () => {
  const root = setupFixture();
  afterAll(teardownFixture);
  const common = runArguments(root);
  const workflow = ['--workflow', 'information_research_light'];
  const args = [...common, ...workflow];

  test('requires every explicit argument', async () => {
    expect((await blockedRun(common)).code).toBe('GAP-VIDA-RUN-CLI-001');
  });
  test('rejects a raw thread authority input', async () => {
    expect((await blockedRun([...args, '--thread-id', 'forged'])).code).toBe('GAP-VIDA-RUN-CLI-001');
  });
  test('rejects a legacy tenant authority input', async () => {
    const candidate = [...args];
    candidate.splice(candidate.indexOf('--repository'), 2, '--tenant', 'legacy-tenant');
    expect((await blockedRun(candidate)).code).toBe('GAP-VIDA-RUN-CLI-001');
  });
  test('blocks before workflow selection when the trusted initialization binding is absent', () => {
    const result = invoke(args);
    expect(result.status).toBe(1);
    const payload = requireRecord(parseJsonUnknown(result.stderr), 'CLI result');
    expect(payload).toMatchObject({
      schema: 'VidaAgentRunResult/v1',
      status: 'blocked',
      code: 'GAP-VIDA-RUN-CONTEXT-001',
    });
  });

  test('accepts a repeatable exact project set before trusted-host binding', async () => {
    const candidate = [...args];
    candidate.splice(candidate.indexOf('--work-path'), 0, '--project', 'second-project');
    const result = await blockedRun(candidate);
    expect(result.code).toBe('GAP-VIDA-RUN-CONTEXT-001');
    expect(JSON.stringify(result)).not.toContain('GAP-VIDA-RUN-CLI-001');
  });
  test('does not bypass trusted initialization for a workflow ID that is not configured', async () => {
    expect((await blockedRun([...common, '--workflow', 'task_execution'])).code).toBe('GAP-VIDA-RUN-CONTEXT-001');
  });
  test('does not use process environment as project or thread authority', () => {
    const result = invoke(args, {
      VIDA_PROJECT_ROOT: root,
      CODEX_THREAD_ID: 'forged',
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('GAP-VIDA-RUN-CONTEXT-001');
    expect(result.stderr).not.toContain('forged');
  });

  test('redacts absolute roots and config-derived diagnostics with a bounded stable error', () => {
    const secret = 'run-secret-' + 'x'.repeat(5000);
    const invalidRoot = path.join(root, secret);

    const result = invoke([...runArguments(invalidRoot), ...workflow]);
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
