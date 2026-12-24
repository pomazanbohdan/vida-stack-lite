import { afterAll, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { main, run } from '../bin/run.ts';
import { deriveWorkspaceId } from '../src/index.ts';
import { inspectHostWorkspaceDatabase } from '../src/host-state.ts';
import { sessionHandoffDatabasePath } from '../src/orchestration/persistent-session-handoff.ts';
import { createFixture, record, setupFixture, teardownFixture } from './helpers/run-entrypoint-shared.ts';
import { repositoryRelative, mutationRunArguments } from './helpers/run-entrypoint-mutation-support.ts';

const repositoryRoot = setupFixture();
const common = mutationRunArguments(repositoryRoot);

afterAll(teardownFixture);

describe('vida-agent run request refusals', () => {
  test('rejects missing scope and duplicate or excessive derived scope paths', async () => {
    const args = [...common, '--workflow', 'information_research_light'];
    args.splice(args.indexOf('--scope-digest'), 2);

    const cases: readonly (readonly [string[], string, string])[] = [
      [[], 'GAP-VIDA-RUN-CLI-001', 'All launcher arguments are required.'],
      [
        ['--scope-path', 'source.ts', '--inspect', 'true'],
        'GAP-VIDA-RUN-CLI-001',
        'All launcher arguments are required.',
      ],
      [
        ['--scope-path', 'source.ts', '--scope-path', 'source.ts'],
        'GAP-VIDA-RUN-CLI-003',
        'Scope paths must be unique and bounded.',
      ],
      [
        Array.from({ length: 513 }, (_, index) => ['--scope-path', `source-${index}.ts`]).flat(),
        'GAP-VIDA-RUN-CLI-003',
        'Scope paths must be unique and bounded.',
      ],
    ];

    for (const [options, code, message] of cases) {
      await Promise.resolve(expect(run([...args, ...options])).rejects.toMatchObject({ code, message }));
    }
  });

  test('rejects unsafe roots and identifiers before reading project authority', async () => {
    const args = [...common, '--workflow', 'information_research_light'];

    const withValue = (key: string, value: string): string[] =>
      args.map((entry, index) => (args[index - 1] === key ? value : entry));

    const invalidArguments: readonly (readonly [string[], string])[] = [
      [withValue('--project-root', 'relative-root'), 'GAP-VIDA-RUN-CLI-002'],
      [withValue('--project-root', path.join(tmpdir(), `vida-run-absent-${randomUUID()}`)), 'GAP-VIDA-RUN-CLI-004'],
      [withValue('--repository', 'Uppercase'), 'GAP-VIDA-RUN-CLI-003'],
      [withValue('--project', 'invalid_project'), 'GAP-VIDA-RUN-CLI-003'],
      [withValue('--work-id', 'unsafe/id'), 'GAP-VIDA-RUN-CLI-003'],
      [withValue('--attempt', '0'), 'GAP-VIDA-RUN-CLI-003'],
      [withValue('--scope-digest', 'z'.repeat(64)), 'GAP-VIDA-RUN-CLI-003'],
    ];

    for (const [candidate, code] of invalidArguments) {
      await Promise.resolve(expect(run(candidate)).rejects.toMatchObject({ code }));
    }
  });

  test('rejects invalid initialization status and an escaping work path without creating work', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'vida-run-context-'));
    let completed = false;

    try {
      const { args, config, initialization, initializationPath } = createFixture(root);
      writeFileSync(initializationPath, record({ ...initialization, workspace_binding_status: 'unknown' }));
      const deniedReceipt = readFileSync(initializationPath);

      const scopePath = path.join(root, 'AGENTS.md'),
        scopeBefore = readFileSync(scopePath);

      const derivedScopeArgs = [...args];
      derivedScopeArgs.splice(derivedScopeArgs.indexOf('--scope-digest'), 2);
      derivedScopeArgs.push('--scope-path', 'AGENTS.md');

      for (const candidate of [
        args,
        derivedScopeArgs,
        ['--project-root', root, '--task-source-operation', 'inspect', '--task-source-request', 'request.json'],
        [
          '--project-root',
          root,
          '--task-source-operation',
          'report',
          '--task-source-request',
          'request.json',
          '--task-source-report',
          'report.json',
        ],
      ]) {
        await Promise.resolve(
          expect(run(candidate)).rejects.toMatchObject({
            code: 'GAP-VIDA-RUN-CONTEXT-001',
            message: 'Runtime initialization authority is unavailable.',
          }),
        );
        expect(readFileSync(initializationPath)).toEqual(deniedReceipt);
        expect(existsSync(path.join(root, '.agent', 'work'))).toBe(false);
      }

      expect(readFileSync(scopePath)).toEqual(scopeBefore);
      expect(existsSync(sessionHandoffDatabasePath(root, config))).toBe(false);

      const fileRoot = args.map((entry, index) => (args[index - 1] === '--project-root' ? initializationPath : entry));

      await Promise.resolve(
        expect(run(fileRoot)).rejects.toMatchObject({
          code: 'GAP-VIDA-RUN-CLI-004',
          message: 'The project root must be an existing canonical directory.',
        }),
      );
      expect(readFileSync(initializationPath)).toEqual(deniedReceipt);
      expect(existsSync(path.join(root, '.agent', 'work'))).toBe(false);
      writeFileSync(initializationPath, record(initialization));
      const escaping = args.map((entry, index) => (args[index - 1] === '--work-path' ? '../escape' : entry));
      await Promise.resolve(
        expect(run(escaping)).rejects.toMatchObject({
          code: 'GAP-VIDA-RUN-CONTEXT-001',
          message: 'The work path is not bound to the selected project context.',
        }),
      );
      expect(existsSync(path.join(root, '.agent', 'work'))).toBe(false);
      completed = true;
    } finally {
      if (completed) rmSync(root, { recursive: true, force: true });
      else process.stderr.write(`Retained failed run refusal fixture: ${root}\n`);
    }
  });

  test('rejects incomplete selector authority before project context', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'vida-run-selector-'));
    let completed = false;

    try {
      mkdirSync(path.join(root, '.agent', 'cutover'), { recursive: true });
      writeFileSync(path.join(root, '.agent', 'cutover', 'incomplete'), 'x');

      const args = [...common].map((value, index) =>
        common[index - 1] === '--project-root'
          ? root
          : common[index - 1] === '--work-id'
            ? `mutation-run-${randomUUID()}`
            : value,
      );

      await Promise.resolve(
        expect(run([...args, '--workflow', 'information_research_light'])).rejects.toMatchObject({
          code: 'GAP-VIDA-RUN-SELECTOR-001',
        }),
      );
      const selectorPath = path.join(root, '.agent', 'active-runtime-selector.v1.json');
      const selectorBytes = Buffer.from(record({ schema: 'ActiveRuntimeSelector/v1' }));
      writeFileSync(selectorPath, selectorBytes);
      await Promise.resolve(
        expect(run([...args, '--workflow', 'information_research_light'])).rejects.toMatchObject({
          code: 'GAP-VIDA-RUN-SELECTOR-001',
          message: 'Active selector fields are invalid.',
        }),
      );
      expect(readFileSync(selectorPath)).toEqual(selectorBytes);
      expect(readdirSync(path.join(root, '.agent', 'cutover'))).toEqual(['incomplete']);
      completed = true;
    } finally {
      if (completed) rmSync(root, { recursive: true, force: true });
      else process.stderr.write(`Retained failed run refusal fixture: ${root}\n`);
    }
  });

  test('rejects independent repository and requested-project drift before creating state', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'vida-run-identity-'));
    let completed = false;

    try {
      const { args, initialization, initializationPath } = createFixture(root);

      const withRepository = (repository: string) =>
        args.map((value, index) => (args[index - 1] === '--repository' ? repository : value));

      const cases = [
        {
          initialization,
          args: withRepository('other-repository'),
          message: 'Runtime initialization repository identity is stale.',
        },
        {
          initialization: { ...initialization, repository_id: 'other-repository' },
          args: withRepository('other-repository'),
          message: 'Runtime initialization repository identity is stale.',
        },
        {
          initialization,
          args: [...args, '--project', 'foreign-project'],
          message: 'The project context is not bound to the requested identity.',
        },
      ];

      for (const entry of cases) {
        writeFileSync(initializationPath, record(entry.initialization));
        await Promise.resolve(
          expect(run(entry.args)).rejects.toMatchObject({
            code: 'GAP-VIDA-RUN-CONTEXT-001',
            message: entry.message,
          }),
        );
        expect(existsSync(path.join(root, '.agent', 'work'))).toBe(false);
      }

      completed = true;
    } finally {
      if (completed) rmSync(root, { recursive: true, force: true });
      else process.stderr.write(`Retained failed run refusal fixture: ${root}\n`);
    }
  });

  const withRunOption = (args: readonly string[], flag: string, value: string) => {
    const candidate = [...args];
    const index = candidate.indexOf(flag);

    if (index < 0 || index + 1 >= candidate.length) throw Error(`fixture does not include a value for ${flag}`);
    candidate[index + 1] = value;

    return candidate;
  };

  const contextDenials = [
    {
      name: 'stale repository identity',
      changed: { repository_id: 'other-repository' },
      expected: {
        code: 'GAP-VIDA-RUN-CONTEXT-001',
        message:
          'Phase: context binding. Reason: configured context is unavailable or stale. Next action: Inspect project initialization and configured package resources before continuing.',
      },
    },
    {
      name: 'stale project identity',
      changed: { project_ids: ['other-project'] },
      expected: {
        code: 'GAP-VIDA-RUN-CONTEXT-001',
        message:
          'Phase: context binding. Reason: configured context is unavailable or stale. Next action: Inspect project initialization and configured package resources before continuing.',
      },
    },
    {
      name: 'stale integrations digest',
      changed: { integrations_digest: 'b'.repeat(64) },
      expected: {
        code: 'GAP-VIDA-RUN-CONTEXT-001',
        message:
          'Phase: context binding. Reason: configured context is unavailable or stale. Next action: Inspect project initialization and configured package resources before continuing.',
      },
    },
    {
      name: 'stale config digest',
      changed: { config_digest: 'b'.repeat(64) },
      expected: {
        code: 'GAP-VIDA-RUN-CONTEXT-001',
        message:
          'Phase: context binding. Reason: configured context is unavailable or stale. Next action: Inspect project initialization and configured package resources before continuing.',
      },
    },
    {
      name: 'stale workspace identity',
      changed: { workspace_id: 'other-workspace' },
      expected: {
        code: 'GAP-VIDA-RUN-CONTEXT-001',
        message:
          'Phase: context binding. Reason: configured context is unavailable or stale. Next action: Inspect project initialization and configured package resources before continuing.',
      },
    },
    {
      name: 'stale schema digest',
      changed: { schema_sha256: 'b'.repeat(64) },
      expected: {
        code: 'GAP-VIDA-RUN-CONTEXT-001',
        message:
          'Phase: context binding. Reason: configured context is unavailable or stale. Next action: Inspect project initialization and configured package resources before continuing.',
      },
    },
    {
      name: 'incomplete CLI arguments',
      candidate: (args: readonly string[]) => args.slice(0, -2),
      expected: {
        code: 'GAP-VIDA-RUN-CLI-001',
        message:
          'Launcher arguments are incomplete or contain an unsupported option. Next action: inspect the exact work and check its issued contract before retrying.',
      },
    },
    {
      name: 'forged thread authority',
      candidate: (args: readonly string[]) => [...args, '--thread-id', 'forged'],
      expected: {
        code: 'GAP-VIDA-RUN-CLI-001',
        message:
          'Launcher arguments are incomplete or contain an unsupported option. Next action: inspect the exact work and check its issued contract before retrying.',
      },
    },
    {
      name: 'unsupported workflow',
      candidate: (args: readonly string[]) => args.slice(0, -1).concat('task_execution'),
      expected: {
        code: 'GAP-VIDA-RUN-WORKFLOW-001',
        message:
          'The requested workflow is not configured for this selection. Next action: inspect the exact work and check its issued contract before retrying.',
      },
    },
    {
      name: 'invalid workflow kind',
      candidate: (args: readonly string[]) => withRunOption(args, '--kind', 'not-a-work-item-kind'),
      expected: {
        code: 'GAP-VIDA-RUN-EXECUTION-001',
        message:
          'The requested run was blocked by runtime validation. Next action: inspect the exact work and check its issued contract before retrying.',
      },
    },
    {
      name: 'invalid workflow intent',
      candidate: (args: readonly string[]) => withRunOption(args, '--intent', 'not-a-work-item-intent'),
      expected: {
        code: 'GAP-VIDA-RUN-EXECUTION-001',
        message:
          'The requested run was blocked by runtime validation. Next action: inspect the exact work and check its issued contract before retrying.',
      },
    },
  ] as const;

  for (const denial of contextDenials) {
    test(`rejects ${denial.name} without creating Work`, async () => {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-run-negative-context-'));
      let completed = false;

      try {
        const { args, initialization, initializationPath, config } = createFixture(root);

        if ('changed' in denial) writeFileSync(initializationPath, record({ ...initialization, ...denial.changed }));
        const candidate = 'candidate' in denial ? denial.candidate(args) : args;
        const logged: string[] = [];
        const errors: string[] = [];
        const exit: Partial<Pick<NodeJS.Process, 'exitCode'>> = {};
        await main({
          isMain: true,
          args: candidate,
          execute: run,
          io: {
            log: (value: string) => logged.push(value),
            error: (value: string) => errors.push(value),
          },
          exit,
        });
        expect(logged).toEqual([]);
        expect(exit.exitCode).toBe(1);
        expect(errors).toHaveLength(1);
        expect(JSON.parse(errors[0] ?? 'null')).toEqual({
          schema: 'VidaAgentRunResult/v1',
          status: 'blocked',
          ...denial.expected,
        });
        const databasePath = sessionHandoffDatabasePath(root, config);

        if (existsSync(databasePath)) {
          const observed = inspectHostWorkspaceDatabase(
            root,
            repositoryRelative(root, databasePath),
            deriveWorkspaceId(config.repository.repository_id, root),
          );

          expect(observed.work).toEqual([]);
          expect(observed.journals).toEqual([]);
        }

        completed = true;
      } finally {
        if (completed) rmSync(root, { recursive: true, force: true });
        else process.stderr.write(`Retained failed public run fixture: ${root}\n`);
      }
    }, 5_000);
  }
});
