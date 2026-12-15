import { expect, spyOn, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { initializeProject, main } from '../bin/init.ts';
import { initializeProjectFromBundle } from '../bin/init-core.ts';
import * as pinnedBun from '../bin/bun.ts';
import { createInitializationBundle } from './helpers/init-bundle.js';
import { expectReturned, expectRejection, rejectionReason } from './helpers/expect-rejection.ts';
import { loadRuntimeConfig } from '../src/config/runtime-config.js';
import * as safeRepositoryAccess from '../src/config/safe-repository-access.js';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';

type InitMainOptions = NonNullable<Parameters<typeof main>[0]>;

type InitializationRequest = Parameters<typeof initializeProject>[0];

function hasInitializeProject(value: unknown): value is { initializeProject: typeof initializeProject } {
  return isRecord(value) && typeof value.initializeProject === 'function';
}

type InitMessages = { out: string[]; err: string[] };

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const integrationNames = ['AGENTS.md', 'AGENT.sidecar.md', 'agent-runtime.config.v1.yaml', 'docs', '.agent'] as const;

function cliHarness(options: Omit<InitMainOptions, 'args' | 'io' | 'exit'> = {}) {
  const messages: InitMessages = { out: [], err: [] };
  const exit: Pick<NodeJS.Process, 'exitCode'> = { exitCode: undefined };

  return {
    messages,
    exit,
    run: (args: string[], overrides: Omit<InitMainOptions, 'args' | 'io' | 'exit'> = {}) =>
      main({
        isMain: true,
        bunRuntime: true,
        args,
        io: {
          log: (message: string) => messages.out.push(message),
          error: (message: unknown) => messages.err.push(String(message)),
        },
        exit,
        ...options,
        ...overrides,
      }),
  };
}

function retainedCleanup(projectRoot: string, completed: boolean): void {
  if (completed) rmSync(projectRoot, { recursive: true, force: true });
  else process.stderr.write(`Retained failed init fixture: ${projectRoot}\n`);
}

const validRequest = (projectRoot: string, projectMappings = ['alpha=.']): InitializationRequest => ({
  projectRoot,
  repository: 'safe-repository',
  projectMappings,
});

const initFiles = [
  'AGENTS.md',
  'AGENT.sidecar.md',
  'agent-runtime.config.v1.yaml',
  'docs/agent-instructions/documentation-policy.v1.json',
  '.agent/runtime-initialization.pending.v1.json',
  '.agent/runtime-initialization.v1.json',
] as const;

type InitGapFixture = { projectRoot: string; bundle: string; request: InitializationRequest };

function initState(projectRoot: string) {
  const archive = path.join(projectRoot, '.agent/initialization-provenance');

  return {
    root_entries: readdirSync(projectRoot).sort(),
    directories: ['docs', 'docs/agent-instructions', '.agent', '.agent/initialization-provenance'].map((directory) => ({
      directory,
      entries: existsSync(path.join(projectRoot, directory))
        ? readdirSync(path.join(projectRoot, directory)).sort()
        : null,
    })),
    files: initFiles.map((file) => ({
      file,
      bytes: existsSync(path.join(projectRoot, file)) ? readFileSync(path.join(projectRoot, file)) : null,
    })),
    archive: existsSync(archive)
      ? readdirSync(archive)
          .sort()
          .map((file) => ({ file, bytes: readFileSync(path.join(archive, file)) }))
      : null,
  };
}

function fixtureRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error('Expected fixture object');

  return value;
}

async function initGapFixture(run: (fixture: InitGapFixture) => Promise<void>): Promise<void> {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'vida-init-gap-'));
  let completed = false;

  try {
    const bundle = createInitializationBundle(packageRoot, projectRoot);
    await run({ projectRoot, bundle, request: validRequest(projectRoot) });
    completed = true;
  } finally {
    retainedCleanup(projectRoot, completed);
  }
}

function restoreNativePending(projectRoot: string, keepReceipt = false): void {
  const directory = path.join(projectRoot, '.agent/initialization-provenance');
  const names = readdirSync(directory);
  expect(names).toHaveLength(1);
  const archived = path.join(directory, names[0]!);
  const bytes = readFileSync(archived);
  writeFileSync(path.join(projectRoot, 'captured-pending.original.json'), bytes, { flag: 'wx' });
  writeFileSync(path.join(projectRoot, '.agent/runtime-initialization.pending.v1.json'), bytes, { flag: 'wx' });
  rmSync(archived);

  if (!keepReceipt) rmSync(path.join(projectRoot, '.agent/runtime-initialization.v1.json'));
}

function changeProjectTitle(projectRoot: string): void {
  const file = path.join(projectRoot, 'agent-runtime.config.v1.yaml');
  const config = fixtureRecord(parseYaml(readFileSync(file, 'utf8')));
  const projects = config.projects;

  if (!Array.isArray(projects)) throw new Error('Fixture projects are absent');
  fixtureRecord(projects[0]).title = 'changed-after-preflight';
  writeFileSync(file, stringifyYaml(config));
}

test.each([
  {
    name: 'unmatched template braces',
    file: 'templates/AGENTS.template.md',
    change: (text: string) => text + '\n{{\n',
    error: 'Malformed template parameter',
  },
  {
    name: 'array documentation schema',
    file: 'schemas/documentation-policy.v1.schema.json',
    change: (_text: string) => '[]',
    error: 'Documentation policy schema is invalid',
  },
  {
    name: 'non-JSON documentation policy',
    file: 'templates/documentation-policy.template.v1.json',
    change: (_text: string) => '{not JSON',
    error: 'Documentation policy is not JSON',
  },
  {
    name: 'invalid documentation policy',
    file: 'templates/documentation-policy.template.v1.json',
    change: (_text: string) => '{}',
    error: 'Documentation policy does not satisfy selected v1 schema',
  },
  {
    name: 'foreign policy identity',
    file: 'templates/documentation-policy.template.v1.json',
    change: (text: string) => text.replace('"project_id": "{{REPOSITORY}}"', '"project_id": "foreign-repository"'),
    error: 'Documentation policy identity differs',
  },
  {
    name: 'different documentation path',
    file: 'templates/agent-runtime.config.template.v1.yaml',
    change: (text: string) =>
      text.replace(
        'documentation_policy_path: docs/agent-instructions/documentation-policy.v1.json',
        'documentation_policy_path: docs/other-policy.json',
      ),
    error: 'Generated documentation policy path differs',
  },
  {
    name: 'different generated bundle',
    file: 'templates/agent-runtime.config.template.v1.yaml',
    change: (text: string) => text.replaceAll('{{BUNDLE}}', 'other-agent'),
    error: 'Generated configuration does not match',
  },
  {
    name: 'different integration file',
    file: 'templates/agent-runtime.config.template.v1.yaml',
    change: (text: string) => text.replace('sidecar: AGENT.sidecar.md', 'sidecar: other-sidecar.md'),
    error: 'Generated configuration must use the fixed project integration files',
  },
])('direct init gap: $name refuses before publication', async ({ file, change, error }) => {
  await initGapFixture(async ({ projectRoot, bundle, request }) => {
    const target = path.join(bundle, file);
    const before = readFileSync(target, 'utf8');
    const changed = change(before);
    expect(changed).not.toBe(before);
    writeFileSync(target, changed);
    const baseline = initState(projectRoot);
    await expectRejection(initializeProjectFromBundle(request, bundle), error);
    expect(initState(projectRoot)).toEqual(baseline);
    expect(existsSync(path.join(projectRoot, '.agent'))).toBe(false);
  });
});

test('direct init gap: dot template paths rebase to the explicit nested project', async () => {
  await initGapFixture(async ({ projectRoot, bundle, request }) => {
    const target = path.join(bundle, 'templates/agent-runtime.config.template.v1.yaml');
    const before = readFileSync(target, 'utf8');
    const template = fixtureRecord(parseYaml(before));

    if (!Array.isArray(template.projects)) throw new Error('Fixture project template missing');
    fixtureRecord(fixtureRecord(template.projects[0]).documents).root = '.';
    writeFileSync(target, stringifyYaml(template));
    mkdirSync(path.join(projectRoot, 'nested'));
    const result = await initializeProjectFromBundle({ ...request, projectMappings: ['alpha=nested'] }, bundle);
    expect(result.status).toBe('initialized');
    const config = loadRuntimeConfig(projectRoot);

    if (config.schema !== 'AgentRuntimeConfig/v1') throw new Error('Fixture requires a v1 runtime config');
    expect(config.projects[0]?.documents.root).toBe('nested');
  });
});

test('direct init gap: linked parent root is refused before physical project writes', async () => {
  await initGapFixture(async ({ projectRoot, bundle, request }) => {
    const physical = path.join(projectRoot, 'physical');
    const target = path.join(physical, 'project');
    const alias = path.join(projectRoot, 'alias');
    mkdirSync(target, { recursive: true });
    symlinkSync(physical, alias, process.platform === 'win32' ? 'junction' : 'dir');
    await expectRejection(
      initializeProjectFromBundle({ ...request, projectRoot: path.join(alias, 'project') }, bundle),
      'canonical physical project root',
    );
    expect(readdirSync(target)).toEqual([]);
  });
});

test.each([
  'empty-output',
  'receipt-evidence',
  'intent-provenance',
  'intent-template',
  'receipt-time',
  'empty-pending-output',
  'managed-agents',
  'partial-set',
] as const)('direct init gap: %s keeps the denied recovery state unchanged', async (variant) => {
  await initGapFixture(async ({ projectRoot, bundle, request }) => {
    expect((await initializeProjectFromBundle(request, bundle)).status).toBe('initialized');
    const receipt = path.join(projectRoot, '.agent/runtime-initialization.v1.json');
    const pending = path.join(projectRoot, '.agent/runtime-initialization.pending.v1.json');
    writeFileSync(path.join(projectRoot, 'captured-receipt.original.json'), readFileSync(receipt), { flag: 'wx' });
    let message: string;

    if (variant === 'empty-output') {
      writeFileSync(path.join(projectRoot, 'AGENT.sidecar.md'), '');
      message = 'Existing project integration file is empty';
    } else if (variant === 'receipt-evidence') {
      const value = fixtureRecord(JSON.parse(readFileSync(receipt, 'utf8')));

      if (!Array.isArray(value.templates)) throw new Error('Fixture template evidence missing');
      fixtureRecord(value.templates[0]).output_sha256 = '0'.repeat(64);
      writeFileSync(receipt, JSON.stringify(value));
      message = 'Existing initialization receipt differs';
    } else if (variant === 'partial-set') {
      rmSync(receipt);
      rmSync(path.join(projectRoot, 'AGENTS.md'));
      message = 'Reconciliation requires all existing project integration files';
    } else {
      restoreNativePending(projectRoot, variant === 'receipt-time');

      if (variant === 'intent-provenance') {
        const value = fixtureRecord(JSON.parse(readFileSync(pending, 'utf8')));
        value.provenance = 'adopted_existing';
        writeFileSync(pending, JSON.stringify(value));
        message = 'Pending initialization intent is not a generated recovery intent';
      } else if (variant === 'intent-template') {
        const template = path.join(bundle, 'templates/AGENT.sidecar.template.md');
        writeFileSync(template, readFileSync(template, 'utf8') + '\nChanged current template.\n');
        message = 'Pending initialization intent differs from the requested identity or current templates';
      } else if (variant === 'receipt-time') {
        const value = fixtureRecord(JSON.parse(readFileSync(receipt, 'utf8')));

        if (!isStringValue(value.created_at)) throw new Error('Fixture creation time absent');
        value.created_at = new Date(Date.parse(value.created_at) + 1).toISOString();
        writeFileSync(receipt, JSON.stringify(value));
        message = 'Canonical receipt belongs to a different initialization operation';
      } else {
        writeFileSync(
          path.join(projectRoot, variant === 'managed-agents' ? 'AGENTS.md' : 'AGENT.sidecar.md'),
          variant === 'managed-agents' ? 'Changed managed policy.\n' : '',
        );
        message = 'Managed AGENTS or empty owner output requires explicit diff resolution';
      }
    }

    const baseline = initState(projectRoot);
    await expectRejection(initializeProjectFromBundle({ ...request, reconcileExisting: true }, bundle), message);
    expect(initState(projectRoot)).toEqual(baseline);
  });
});

test('direct init gap: native pending intent selects recovery guidance and adopts owner output', async () => {
  await initGapFixture(async ({ projectRoot, bundle, request }) => {
    await initializeProjectFromBundle(request, bundle);
    restoreNativePending(projectRoot);
    const baseline = initState(projectRoot);
    const failure = await rejectionReason(initializeProjectFromBundle(request, bundle));
    expect(failure).toBeInstanceOf(Error);

    if (!(failure instanceof Error)) throw new Error('Expected pending initialization refusal');
    const blocked: unknown = JSON.parse(failure.message);
    expect(blocked).toMatchObject({
      status: 'partial_not_ready',
      next_action: 'Use explicit reconciliation to resume the matching recorded initialization intent.',
    });
    expect(initState(projectRoot)).toEqual(baseline);
    const sidecar = path.join(projectRoot, 'AGENT.sidecar.md');
    const owner = readFileSync(sidecar, 'utf8') + '\nOwner-preserved note.\n';
    writeFileSync(sidecar, owner);
    expect((await initializeProjectFromBundle({ ...request, reconcileExisting: true }, bundle)).status).toBe(
      'resumed_initialization',
    );
    expect(readFileSync(sidecar, 'utf8')).toBe(owner);

    const receipt: unknown = JSON.parse(
      readFileSync(path.join(projectRoot, '.agent/runtime-initialization.v1.json'), 'utf8'),
    );

    expect(receipt).toMatchObject({ provenance: 'adopted_existing' });
  });
});

test('direct init keeps recovery guidance when the pending intent and every output exist', async () => {
  await initGapFixture(async ({ projectRoot, bundle, request }) => {
    await initializeProjectFromBundle(request, bundle);
    restoreNativePending(projectRoot, true);
    const before = initState(projectRoot);
    const realAccess = safeRepositoryAccess.requireSafeRepositoryAccess;
    let pendingProbes = 0;

    const accessSpy = spyOn(safeRepositoryAccess, 'requireSafeRepositoryAccess').mockImplementation((root) => {
      const access = realAccess(root);
      const observeFileExists = access.observeFileExists;

      if (path.resolve(root) !== projectRoot || observeFileExists === undefined) return access;

      return {
        ...access,
        observeFileExists: (relative, label) => {
          if (relative === '.agent/runtime-initialization.pending.v1.json') pendingProbes++;

          return observeFileExists(relative, label);
        },
      };
    });

    let failure: unknown;

    try {
      failure = await rejectionReason(initializeProjectFromBundle(request, bundle));
    } finally {
      accessSpy.mockRestore();
    }

    if (!(failure instanceof Error)) throw new Error('Expected pending initialization refusal');
    const blocked: unknown = JSON.parse(failure.message);
    expect(blocked).toEqual({
      status: 'partial_not_ready',
      ready: false,
      existing: initFiles.filter((file) => file !== '.agent/runtime-initialization.pending.v1.json'),
      missing: [],
      next_action: 'Use explicit reconciliation to resume the matching recorded initialization intent.',
    });
    expect(initState(projectRoot)).toEqual(before);
    expect(pendingProbes).toBe(4);
    const result = await initializeProjectFromBundle({ ...request, reconcileExisting: true }, bundle);
    expect(result.status).toBe('resumed_initialization');
    expect(existsSync(path.join(projectRoot, '.agent/runtime-initialization.pending.v1.json'))).toBe(false);
    expect(
      initState(projectRoot).files.filter((file) => file.file !== '.agent/runtime-initialization.pending.v1.json'),
    ).toEqual(before.files.filter((file) => file.file !== '.agent/runtime-initialization.pending.v1.json'));
  });
});

test('direct init gap: first-output interruption resumes from a real pending intent without config', async () => {
  await initGapFixture(async ({ projectRoot, bundle, request }) => {
    const original = safeRepositoryAccess.requireSafeRepositoryAccess;
    let intercepted = false;

    const accessSpy = spyOn(safeRepositoryAccess, 'requireSafeRepositoryAccess').mockImplementation((root) => {
      const access = original(root);

      if (path.resolve(root) !== projectRoot) return access;

      return {
        ...access,
        prepareExclusiveCreation: async () => {
          const creator = await access.prepareExclusiveCreation();

          return {
            ...creator,
            writeExclusive: async (...args: Parameters<typeof creator.writeExclusive>) => {
              if (args[0] === 'AGENTS.md') {
                intercepted = true;
                throw new Error('fixture first-output interruption');
              }

              return creator.writeExclusive(...args);
            },
          };
        },
      };
    });

    try {
      await expectRejection(initializeProjectFromBundle(request, bundle), 'fixture first-output interruption');
    } finally {
      accessSpy.mockRestore();
    }

    expect(intercepted).toBe(true);
    expect(existsSync(path.join(projectRoot, '.agent/runtime-initialization.pending.v1.json'))).toBe(true);

    for (const file of initFiles.slice(0, 4)) expect(existsSync(path.join(projectRoot, file))).toBe(false);
    const result = await initializeProjectFromBundle({ ...request, reconcileExisting: true }, bundle);
    expect(result.status).toBe('resumed_initialization');
    expect(existsSync(path.join(projectRoot, '.agent/runtime-initialization.v1.json'))).toBe(true);
    expect(existsSync(path.join(projectRoot, '.agent/runtime-initialization.pending.v1.json'))).toBe(false);
  });
});

test.each(['reconcile-output', 'reconcile-config', 'resume-output', 'initial-config'] as const)(
  'direct init gap: %s race refuses publication at its actual guard',
  async (variant) => {
    await initGapFixture(async ({ projectRoot, bundle, request }) => {
      const initial = variant === 'initial-config';
      const resume = variant === 'resume-output';

      if (!initial) {
        await initializeProjectFromBundle(request, bundle);

        if (resume) {
          restoreNativePending(projectRoot);
          rmSync(path.join(projectRoot, 'AGENTS.md'));
        } else rmSync(path.join(projectRoot, '.agent/runtime-initialization.v1.json'));
      }

      const original = safeRepositoryAccess.requireSafeRepositoryAccess;
      let armed = false;
      let raced = false;
      let afterRace: ReturnType<typeof initState> | undefined;

      const mutate = () => {
        if (raced) return;
        raced = true;

        if (variant === 'reconcile-config' || initial) changeProjectTitle(projectRoot);
        else {
          const file = path.join(projectRoot, 'AGENT.sidecar.md');
          writeFileSync(file, readFileSync(file, 'utf8') + '\nConcurrent owner note.\n');
        }

        afterRace = initState(projectRoot);
      };

      const accessSpy = spyOn(safeRepositoryAccess, 'requireSafeRepositoryAccess').mockImplementation((root) => {
        const access = original(root);

        if (path.resolve(root) !== projectRoot) return access;

        return {
          ...access,
          readBytes(target: string, label: string): Buffer {
            const bytes = access.readBytes(target, label);

            if (
              armed &&
              variant === 'reconcile-config' &&
              target === 'docs/agent-instructions/documentation-policy.v1.json' &&
              label === 'existing project integration file'
            )
              mutate();

            return bytes;
          },
          prepareExclusiveCreation: async () => {
            const creator = await access.prepareExclusiveCreation();
            armed = true;

            if (variant === 'reconcile-output' || resume) mutate();

            if (!initial) return creator;

            return {
              ...creator,
              writeExclusive: async (...args: Parameters<typeof creator.writeExclusive>) => {
                const result = await creator.writeExclusive(...args);

                if (args[0] === 'docs/agent-instructions/documentation-policy.v1.json') mutate();

                return result;
              },
            };
          },
        };
      });

      const expected = initial
        ? 'Project configuration changed during initialization'
        : resume
          ? 'Owner initialization output changed during resume'
          : variant === 'reconcile-config'
            ? 'Project configuration changed during reconciliation'
            : 'Project integration file changed during reconciliation';

      try {
        await expectRejection(
          initializeProjectFromBundle({ ...request, reconcileExisting: !initial }, bundle),
          expected,
        );
      } finally {
        accessSpy.mockRestore();
      }

      expect(raced).toBe(true);
      expect(afterRace).toBeDefined();

      if (afterRace === undefined) throw new Error('Expected native race checkpoint was not observed');
      expect(initState(projectRoot)).toEqual(afterRace);
      expect(existsSync(path.join(projectRoot, '.agent/runtime-initialization.v1.json'))).toBe(false);
    });
  },
);

test('init CLI passes parsed values to the fixed-root initializer and prints its receipt', async () => {
  const calls: InitializationRequest[] = [];

  const cli = cliHarness({
    initialize: async (values) => {
      calls.push(values);

      return { status: 'initialized' };
    },
  });

  await cli.run([
    '--project-root',
    'C:/workspace',
    '--repository',
    'sample-repository',
    '--project',
    'alpha=.',
    '--project',
    'beta=child',
  ]);
  expect(calls).toEqual([
    { projectRoot: 'C:/workspace', repository: 'sample-repository', projectMappings: ['alpha=.', 'beta=child'] },
  ]);
  expect(cli.messages).toEqual({ out: ['{"status":"initialized"}'], err: [] });
  expect(cli.exit.exitCode).toBeUndefined();
});

test.each([
  ['missing required root', ['--repository', 'sample']],
  ['unknown switch', ['--project-root', 'C:/workspace', '--repository', 'sample', '--unknown', 'value']],
  ['missing value', ['--project-root', 'C:/workspace', '--repository']],
  ['duplicate root', ['--project-root', 'C:/workspace', '--project-root', 'C:/other', '--repository', 'sample']],
  ['duplicate repository', ['--project-root', 'C:/workspace', '--repository', 'sample', '--repository', 'other']],
  ['empty root', ['--project-root', '', '--repository', 'sample']],
  ['empty repository', ['--project-root', 'C:/workspace', '--repository', '']],
  ['empty project mapping', ['--project-root', 'C:/workspace', '--repository', 'sample', '--project', '']],
  ['prototype key', ['--project-root', 'C:/workspace', '--repository', 'sample', '__proto__', 'value']],
  [
    'duplicate reconcile flag',
    ['--project-root', 'C:/workspace', '--repository', 'sample', '--reconcile-existing', '--reconcile-existing'],
  ],
] as const)('init CLI rejects %s before invoking the initializer', async (_name, args) => {
  let invoked = false;

  const cli = cliHarness({
    initialize: async () => {
      invoked = true;

      return { status: 'completed' };
    },
  });

  await cli.run([...args]);
  expect(invoked).toBe(false);
  expect(cli.messages.out).toEqual([]);
  expect(cli.messages.err).toHaveLength(1);
  expect(cli.messages.err[0]).toMatch(/^Usage: vida-agent init/);
  expect(cli.exit.exitCode).toBe(1);
});

test('init CLI forwards the explicit reconcile flag with repeated project mappings', async () => {
  const calls: InitializationRequest[] = [];

  const cli = cliHarness({
    initialize: (request) => {
      calls.push(request);

      return { status: 'initialized' };
    },
  });

  await cli.run([
    '--reconcile-existing',
    '--project-root',
    'C:/workspace',
    '--project',
    'alpha=.',
    '--repository',
    'sample',
    '--project',
    'beta=child',
  ]);
  expect(calls).toEqual([
    {
      projectRoot: 'C:/workspace',
      repository: 'sample',
      projectMappings: ['alpha=.', 'beta=child'],
      reconcileExisting: true,
    },
  ]);
  expect(cli.messages).toEqual({ out: ['{"status":"initialized"}'], err: [] });
  expect(cli.exit.exitCode).toBeUndefined();
});

test('init CLI rejects an omitted project mapping before creating integration state', async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'vida-init-missing-project-'));
  let completed = false;

  try {
    const cli = cliHarness();
    await cli.run(['--project-root', projectRoot, '--repository', 'safe-repository']);
    expect(cli.exit.exitCode).toBe(1);
    expect(cli.messages).toEqual({ out: [], err: ['Projects must be a non-empty explicit project mapping set'] });
    expect(readdirSync(projectRoot)).toEqual([]);
    completed = true;
  } finally {
    retainedCleanup(projectRoot, completed);
  }
});

test.each([true, false])(
  'callable initializer help bypasses parsing and initialization with Bun runtime %j',
  async (bunRuntime) => {
    let initialized = false;

    const cli = cliHarness({
      bunRuntime,
      delegate: () => {
        throw new Error('Help must not delegate to another runtime.');
      },
      initialize: () => {
        initialized = true;
        throw new Error('Help must not initialize a project.');
      },
    });

    await cli.run(['--help']);
    expect(initialized).toBe(false);
    expect(cli.exit.exitCode).toBeUndefined();
    expect(cli.messages.err).toEqual([]);
    expect(cli.messages.out).toHaveLength(1);
    const help: unknown = JSON.parse(cli.messages.out[0]!);
    expect(help).toMatchObject({
      schema: 'VidaAgentCommandResult/v1',
      status: 'help',
      command: 'init',
      syntax:
        'vida-agent init [--product-model SETUP_FILE | --input SETUP_FILE] [--project-root ABSOLUTE_PATH] [--reconcile-existing] | --project-root ABSOLUTE_PATH --repository SLUG --project ID=RELATIVE_ROOT [--project ID=RELATIVE_ROOT] [--reconcile-existing]',
    });
  },
);

test('public init help works without project configuration', () => {
  const result = spawnSync(process.execPath, [path.join(packageRoot, 'bin/vida-agent.ts'), 'init', '--help'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5_000,
    maxBuffer: 128 * 1024,
  });

  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  expect(result.status).toBe(0);
  expect(result.stderr).toBe('');
  const help: unknown = JSON.parse(result.stdout);
  expect(help).toMatchObject({ schema: 'VidaAgentCommandResult/v1', status: 'help', command: 'init' });
});

test('initializer entrypoint help works without project configuration or file mutation', () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'vida-init-entrypoint-help-'));
  let completed = false;

  try {
    const result = expectReturned(() =>
      spawnSync(process.execPath, [path.join(packageRoot, 'bin/init.ts'), '--help'], {
        cwd: projectRoot,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5_000,
        maxBuffer: 128 * 1024,
      }),
    );

    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    const help: unknown = JSON.parse(result.stdout);
    expect(help).toMatchObject({
      schema: 'VidaAgentCommandResult/v1',
      status: 'help',
      command: 'init',
      syntax:
        'vida-agent init [--product-model SETUP_FILE | --input SETUP_FILE] [--project-root ABSOLUTE_PATH] [--reconcile-existing] | --project-root ABSOLUTE_PATH --repository SLUG --project ID=RELATIVE_ROOT [--project ID=RELATIVE_ROOT] [--reconcile-existing]',
    });
    expect(readdirSync(projectRoot)).toEqual([]);
    completed = true;
  } finally {
    retainedCleanup(projectRoot, completed);
  }
});

test('init CLI reports initializer failure without printing a success receipt', async () => {
  const cli = cliHarness({
    initialize: async () => {
      throw new Error('initialization failed');
    },
  });

  await cli.run(['--project-root', 'C:/workspace', '--repository', 'sample', '--project', 'alpha=.']);
  expect(cli.messages).toEqual({ out: [], err: ['initialization failed'] });
  expect(cli.exit.exitCode).toBe(1);
});

test('native init CLI initializes an isolated project and preserves terminal evidence before assertions', () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'vida-init-native-cli-'));
  let completed = false;

  try {
    const args = [
      path.join(packageRoot, 'bin/init.ts'),
      '--project-root',
      projectRoot,
      '--repository',
      'safe-repository',
      '--project',
      'alpha=.',
    ];

    writeFileSync(
      path.join(projectRoot, 'cli-launch.json'),
      JSON.stringify({ executable: process.execPath, args, cwd: projectRoot, timeout_ms: 5000 }),
      { flag: 'wx' },
    );

    const result = spawnSync(process.execPath, args, {
      cwd: projectRoot,
      windowsHide: true,
      timeout: 5000,
      maxBuffer: 128 * 1024,
    });

    writeFileSync(path.join(projectRoot, 'cli.stdout.log'), result.stdout ?? Buffer.alloc(0), { flag: 'wx' });
    writeFileSync(path.join(projectRoot, 'cli.stderr.log'), result.stderr ?? Buffer.alloc(0), { flag: 'wx' });
    writeFileSync(
      path.join(projectRoot, 'cli-terminal.json'),
      JSON.stringify({
        pid: result.pid,
        status: result.status,
        signal: result.signal,
        error: result.error?.message ?? null,
        capture_available: Buffer.isBuffer(result.stdout) && Buffer.isBuffer(result.stderr),
      }),
      { flag: 'wx' },
    );
    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    expect(result.status, result.stderr?.toString('utf8')).toBe(0);
    expect(result.stderr.length).toBe(0);
    const output: unknown = JSON.parse(result.stdout.toString('utf8'));
    expect(output).toMatchObject({ status: 'initialized' });

    const receipt: unknown = JSON.parse(
      readFileSync(path.join(projectRoot, '.agent/runtime-initialization.v1.json'), 'utf8'),
    );

    expect(receipt).toMatchObject({ repository_id: 'safe-repository', project_ids: ['alpha'] });
    expect(readFileSync(path.join(projectRoot, 'AGENT.sidecar.md'), 'utf8')).toContain('Selected projects: alpha');
    completed = true;
  } finally {
    retainedCleanup(projectRoot, completed);
  }
});

test('Node CLI delegates the same arguments to pinned Bun and preserves its exit status', async () => {
  const calls: string[][] = [];
  const cli = cliHarness();
  const args = ['--project-root', 'C:/workspace'];
  await cli.run(args, {
    bunRuntime: false,
    delegate: (forwarded) => {
      calls.push(forwarded);

      return 7;
    },
  });
  expect(calls).toEqual([[fileURLToPath(new URL('../bin/init.ts', import.meta.url)), ...args]]);
  expect(cli.exit.exitCode).toBe(7);
  expect(cli.messages).toEqual({ out: [], err: [] });
});

test('default init delegation selects the maintained pinned Bun owner', async () => {
  const cli = cliHarness();
  const args = ['--invalid-init-option'];
  const calls: (readonly string[])[] = [];

  const delegateSpy = spyOn(pinnedBun, 'runPinnedBun').mockImplementation((forwarded) => {
    calls.push([...forwarded]);

    return 1;
  });

  try {
    await cli.run(args, { bunRuntime: false });
    expect(calls).toEqual([[fileURLToPath(new URL('../bin/init.ts', import.meta.url)), ...args]]);
    expect(cli.exit.exitCode).toBe(1);
    expect(cli.messages).toEqual({ out: [], err: [] });
  } finally {
    delegateSpy.mockRestore();
  }
});

test('public initializer rejects relative and linked project roots before initialization', async () => {
  const failure: unknown = await initializeProject({
    projectRoot: 'relative',
    repository: 'candidate',
    projectMappings: ['candidate'],
  }).then(
    () => undefined,
    (reason: unknown) => reason,
  );

  expect(failure).toBeInstanceOf(Error);
  expect(failure).toHaveProperty('message', 'Initialization requires an explicit canonical absolute project root');
  const parent = mkdtempSync(path.join(tmpdir(), 'vida-init-linked-root-'));

  try {
    const target = path.join(parent, 'target');
    const alias = path.join(parent, 'alias');
    mkdirSync(target);
    symlinkSync(target, alias, process.platform === 'win32' ? 'junction' : 'dir');
    await expectRejection(
      initializeProject({ projectRoot: alias, repository: 'candidate', projectMappings: ['candidate'] }),
      /repository root must be a non-link directory/u,
    );
    expect(readdirSync(target)).toEqual([]);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test('public initializer reads executing-package resources through the maintained package reader', async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'vida-init-package-reader-'));
  let completed = false;
  const verifiedTargets: string[] = [];
  const stableTargets: string[] = [];
  const rawTargets: string[] = [];
  let hasVerifiedReader = false;
  let hasStableReader = false;
  const originalRequire = safeRepositoryAccess.requireSafeRepositoryAccess;

  const accessSpy = spyOn(safeRepositoryAccess, 'requireSafeRepositoryAccess').mockImplementation((root) => {
    const nativeAccess = originalRequire(root);

    if (path.resolve(root) !== packageRoot) return nativeAccess;
    const nativeVerifiedRead = nativeAccess.readVerifiedCaptureBytes;
    const nativeStableRead = nativeAccess.readStableBytes;
    hasVerifiedReader = typeof nativeVerifiedRead === 'function';
    hasStableReader = typeof nativeStableRead === 'function';

    const wrapped = {
      ...nativeAccess,
      readBytes(target: string, label: string): Buffer {
        rawTargets.push(target);

        return nativeAccess.readBytes.call(nativeAccess, target, label);
      },
      readText(target: string, label: string): string {
        rawTargets.push(target);

        return nativeAccess.readText.call(nativeAccess, target, label);
      },
    };

    if (nativeStableRead)
      Object.assign(wrapped, {
        readStableBytes(target: string, label: string): Buffer | null {
          expect(this === wrapped).toBe(true);
          stableTargets.push(target);

          return nativeStableRead.call(nativeAccess, target, label);
        },
      });

    if (nativeVerifiedRead)
      Object.assign(wrapped, {
        readVerifiedCaptureBytes(target: string, label: string, maxBytes?: number): Buffer {
          expect(this === wrapped).toBe(true);
          verifiedTargets.push(target);

          return nativeVerifiedRead.call(nativeAccess, target, label, maxBytes);
        },
      });

    return wrapped;
  });

  try {
    const receipt = await initializeProject(validRequest(projectRoot));
    expect(receipt.status).toBe('initialized');
    expect(existsSync(path.join(projectRoot, 'AGENTS.md'))).toBe(true);
    expect(existsSync(path.join(projectRoot, '.agent', 'runtime-initialization.v1.json'))).toBe(true);
    const resourceTargets = new Set([...verifiedTargets, ...stableTargets, ...rawTargets]);
    const preferredTargets = hasVerifiedReader ? verifiedTargets : hasStableReader ? stableTargets : rawTargets;

    for (const target of [
      'package.json',
      'templates/AGENTS.template.md',
      'templates/AGENT.sidecar.template.md',
      'templates/agent-runtime.config.template.v1.yaml',
      'templates/documentation-policy.template.v1.json',
      'schemas/documentation-policy.v1.schema.json',
      'schemas/runtime-initialization.v1.schema.json',
      'instructions/development-lifecycle.md',
    ]) {
      expect(resourceTargets.has(target), `missing package resource read: ${target}`).toBe(true);
      expect(preferredTargets.includes(target), `resource bypassed the preferred package reader: ${target}`).toBe(true);
    }

    if (hasVerifiedReader || hasStableReader) expect(rawTargets).toEqual([]);
    completed = true;
  } finally {
    accessSpy.mockRestore();
    retainedCleanup(projectRoot, completed);
  }
});

test('public initializer does not fall back or publish when a verified package read fails', async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'vida-init-package-reader-failure-'));
  let completed = false;
  const failure = new Error('fixture verified package read failure');
  const verifiedTargets: string[] = [];
  const stableTargets: string[] = [];
  const rawTargets: string[] = [];
  const originalRequire = safeRepositoryAccess.requireSafeRepositoryAccess;

  const accessSpy = spyOn(safeRepositoryAccess, 'requireSafeRepositoryAccess').mockImplementation((root) => {
    const nativeAccess = originalRequire(root);

    if (path.resolve(root) !== packageRoot) return nativeAccess;
    const nativeVerifiedRead = nativeAccess.readVerifiedCaptureBytes;
    const nativeStableRead = nativeAccess.readStableBytes;

    const wrapped = {
      ...nativeAccess,
      readBytes(target: string, label: string): Buffer {
        rawTargets.push(target);

        return nativeAccess.readBytes.call(nativeAccess, target, label);
      },
      readText(target: string, label: string): string {
        rawTargets.push(target);

        return nativeAccess.readText.call(nativeAccess, target, label);
      },
    };

    if (nativeStableRead)
      Object.assign(wrapped, {
        readStableBytes(target: string, label: string): Buffer | null {
          stableTargets.push(target);

          return nativeStableRead.call(nativeAccess, target, label);
        },
      });

    Object.assign(wrapped, {
      readVerifiedCaptureBytes(target: string, label: string, maxBytes?: number): Buffer {
        expect(this === wrapped).toBe(true);
        verifiedTargets.push(target);

        if (target === 'templates/AGENTS.template.md') throw failure;

        if (nativeVerifiedRead) return nativeVerifiedRead.call(nativeAccess, target, label, maxBytes);

        if (nativeStableRead) {
          const stable = nativeStableRead.call(nativeAccess, target, label);

          if (stable === null) throw new Error('required runtime package resource is absent');

          return stable;
        }

        return wrapped.readBytes(target, label);
      },
    });

    return wrapped;
  });

  try {
    await Promise.resolve(expect(initializeProject(validRequest(projectRoot))).rejects.toBe(failure));
    expect(verifiedTargets).toContain('templates/AGENTS.template.md');
    expect(stableTargets).not.toContain('templates/AGENTS.template.md');
    expect(rawTargets).not.toContain('templates/AGENTS.template.md');
    expect(
      [
        'AGENTS.md',
        'AGENT.sidecar.md',
        'agent-runtime.config.v1.yaml',
        'docs/agent-instructions/documentation-policy.v1.json',
        '.agent/runtime-initialization.pending.v1.json',
        '.agent/runtime-initialization.v1.json',
      ].some((target) => existsSync(path.join(projectRoot, target))),
    ).toBe(false);
    completed = true;
  } finally {
    accessSpy.mockRestore();
    retainedCleanup(projectRoot, completed);
  }
});

test.each([
  ['numeric', 9, 9],
  ['absent', undefined, 1],
  ['nonnumeric', '9', 1],
] as const)('Node CLI reports delegator errors with %s exit code', async (_label, exitCode, expectedCode) => {
  const cli = cliHarness();
  const error = Object.assign(new Error('Bun unavailable'), exitCode === undefined ? {} : { exitCode });
  await cli.run([], {
    bunRuntime: false,
    delegate: () => {
      throw error;
    },
  });
  expect(cli.messages).toEqual({ out: [], err: ['Bun unavailable'] });
  expect(cli.exit.exitCode).toBe(expectedCode);
});

test('a non-main initializer import performs no work', async () => {
  const idle = cliHarness({
    isMain: false,
    initialize: () => {
      throw new Error('should not run');
    },
  });

  await idle.run([]);
  expect(idle.messages).toEqual({ out: [], err: [] });
  expect(idle.exit.exitCode).toBeUndefined();
});

test('initializer rejects a missing configured marker before publishing integration state', async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'vida-init-missing-marker-'));
  let completed = false;

  try {
    const bundleRoot = createInitializationBundle(packageRoot, projectRoot);
    const templateFile = path.join(bundleRoot, 'templates/agent-runtime.config.template.v1.yaml');
    const template = readFileSync(templateFile, 'utf8');
    const expected = '    - agent-runtime.config.v1.yaml';
    expect(template.split(expected)).toHaveLength(2);
    writeFileSync(templateFile, template.replace(expected, expected + '\n    - OWNER.marker'));
    await expectRejection(
      initializeProjectFromBundle(validRequest(projectRoot), bundleRoot),
      'Missing configured root marker',
    );
    expect(readdirSync(projectRoot)).toEqual(['vida-agent']);
    expect(integrationNames.some((entry) => existsSync(path.join(projectRoot, entry)))).toBe(false);
    expect(existsSync(path.join(projectRoot, 'OWNER.marker'))).toBe(false);
    completed = true;
  } finally {
    retainedCleanup(projectRoot, completed);
  }
});

test('initializer resolves project-local and bundled local knowledge sources before publishing outputs', async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'vida-init-knowledge-sources-'));
  let completed = false;

  try {
    const bundleRoot = createInitializationBundle(packageRoot, projectRoot);
    const projectSource = path.join(projectRoot, 'docs', 'project-knowledge.md');
    mkdirSync(path.dirname(projectSource), { recursive: true });
    writeFileSync(projectSource, 'Project-owned knowledge source.\n');
    const templateFile = path.join(bundleRoot, 'templates/agent-runtime.config.template.v1.yaml');
    const template = readFileSync(templateFile, 'utf8');
    const expected = 'knowledge:\n  sources:\n';
    expect(template.split(expected)).toHaveLength(2);
    writeFileSync(
      templateFile,
      template.replace(
        expected,
        `${expected}    - id: project-knowledge\n      kind: local\n      location: docs/project-knowledge.md\n      title: Project knowledge\n    - id: bundled-knowledge\n      kind: local\n      location: vida-agent/instructions/knowledge-graph.md\n      title: Bundled knowledge\n`,
      ),
    );

    const result = await initializeProjectFromBundle(validRequest(projectRoot), bundleRoot);
    expect(result.status).toBe('initialized');
    const initializedConfig = loadRuntimeConfig(projectRoot);
    expect(initializedConfig.knowledge.sources).toContainEqual({
      id: 'project-knowledge',
      kind: 'local',
      location: 'docs/project-knowledge.md',
      title: 'Project knowledge',
    });
    expect(initializedConfig.knowledge.sources).toContainEqual({
      id: 'bundled-knowledge',
      kind: 'local',
      location: 'vida-agent/instructions/knowledge-graph.md',
      title: 'Bundled knowledge',
    });
    expect(integrationNames.filter((entry) => existsSync(path.join(projectRoot, entry)))).toEqual([
      'AGENTS.md',
      'AGENT.sidecar.md',
      'agent-runtime.config.v1.yaml',
      'docs',
      '.agent',
    ]);
    expect(existsSync(path.join(projectRoot, '.agent', 'runtime-initialization.v1.json'))).toBe(true);
    completed = true;
  } finally {
    retainedCleanup(projectRoot, completed);
  }
});

test('initializer rejects missing configured local knowledge before publishing and retains project documents', async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'vida-init-missing-knowledge-'));
  let completed = false;

  try {
    const bundleRoot = createInitializationBundle(packageRoot, projectRoot);
    const existingSource = path.join(projectRoot, 'docs', 'project-owned.md');
    const existingSourceBytes = Buffer.from('Project-owned source must remain unchanged.\n');
    mkdirSync(path.dirname(existingSource), { recursive: true });
    writeFileSync(existingSource, existingSourceBytes);
    const missingSource = path.join(projectRoot, 'docs', 'missing-knowledge.md');
    const templateFile = path.join(bundleRoot, 'templates/agent-runtime.config.template.v1.yaml');
    const template = readFileSync(templateFile, 'utf8');
    const expected = 'knowledge:\n  sources:\n';
    expect(template.split(expected)).toHaveLength(2);
    writeFileSync(
      templateFile,
      template.replace(
        expected,
        `${expected}    - id: missing-project-knowledge\n      kind: local\n      location: docs/missing-knowledge.md\n      title: Missing project knowledge\n`,
      ),
    );

    const initialization = initializeProjectFromBundle(validRequest(projectRoot), bundleRoot);
    await expectRejection(initialization, path.basename(missingSource));
    const failure = await rejectionReason(initialization);
    expect(failure).toMatchObject({ code: 'ENOENT' });
    expect(String(failure)).toContain(path.basename(missingSource));
    expect(readFileSync(existingSource)).toEqual(existingSourceBytes);
    expect(readdirSync(projectRoot).sort()).toEqual(['docs', 'vida-agent']);
    expect(readdirSync(path.join(projectRoot, 'docs'))).toEqual(['project-owned.md']);
    expect(
      ['AGENTS.md', 'AGENT.sidecar.md', 'agent-runtime.config.v1.yaml', '.agent'].some((entry) =>
        existsSync(path.join(projectRoot, entry)),
      ),
    ).toBe(false);
    expect(existsSync(path.join(projectRoot, '.agent', 'runtime-initialization.v1.json'))).toBe(false);
    completed = true;
  } finally {
    retainedCleanup(projectRoot, completed);
  }
});

test('init preserves explicit nested project roots and their distinct identities', async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'vida-init-v8-'));
  let completed = false;

  try {
    mkdirSync(path.join(projectRoot, 'child'));
    expect(readdirSync(projectRoot)).toEqual(['child']);

    const receipt = await initializeProjectFromBundle(
      validRequest(projectRoot, ['alpha=.', 'beta=child']),
      createInitializationBundle(packageRoot, projectRoot),
    );

    expect(receipt.status).toBe('initialized');
    expect(
      loadRuntimeConfig(projectRoot).projects.map(({ project_id, project_root }) => ({ project_id, project_root })),
    ).toEqual([
      { project_id: 'alpha', project_root: '.' },
      { project_id: 'beta', project_root: 'child' },
    ]);
    completed = true;
  } finally {
    retainedCleanup(projectRoot, completed);
  }
});

test.each([
  ['repository slug', { repository: 'Uppercase' }, 'Repository must be a lowercase slug'],
  ['traversal root', { projectMappings: ['alpha=../outside'] }, 'Project root must be a non-empty safe'],
  ['absolute root', { projectMappings: ['alpha=/outside'] }, 'Project root must be a non-empty safe'],
  ['Windows separator', { projectMappings: ['alpha=child\\outside'] }, 'Project root must be a non-empty safe'],
  ['duplicate project id', { projectMappings: ['alpha=one', 'alpha=two'] }, 'Project ids must be unique'],
  [
    'implicit multi-project root',
    { projectMappings: ['alpha', 'beta=child'] },
    'Multi-project initialization requires',
  ],
] as const)('original initializer rejects %s without creating state', async (_label, override, message) => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'vida-init-boundary-'));
  let completed = false;

  try {
    const bundleRoot = createInitializationBundle(packageRoot, projectRoot);
    const request = { ...validRequest(projectRoot), ...override };
    await Promise.resolve(expect(initializeProjectFromBundle(request, bundleRoot)).rejects.toThrow(message));
    expect(readdirSync(projectRoot)).toEqual(['vida-agent']);
    completed = true;
  } finally {
    retainedCleanup(projectRoot, completed);
  }
});

test('original initializer rejects an untrusted template before publishing integration files', async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'vida-init-template-'));
  let completed = false;

  try {
    const bundleRoot = createInitializationBundle(packageRoot, projectRoot);
    writeFileSync(path.join(bundleRoot, 'templates', 'AGENTS.template.md'), '{{UNTRUSTED}}');
    await Promise.resolve(
      expect(initializeProjectFromBundle(validRequest(projectRoot), bundleRoot)).rejects.toThrow(
        'Unknown template parameter: UNTRUSTED',
      ),
    );
    expect(readdirSync(projectRoot)).toEqual(['vida-agent']);
    expect(integrationNames.some((entry) => existsSync(path.join(projectRoot, entry)))).toBe(false);
    completed = true;
  } finally {
    retainedCleanup(projectRoot, completed);
  }
});

test.each([{ name: 'foreign-bundle' }, { name: 1 }, {}, null])(
  'initializer rejects a mismatched package identity before publishing authority: %j',
  async (manifest) => {
    const projectRoot = mkdtempSync(path.join(tmpdir(), 'vida-init-package-identity-'));
    let completed = false;

    try {
      const bundleRoot = createInitializationBundle(packageRoot, projectRoot);
      writeFileSync(path.join(bundleRoot, 'package.json'), JSON.stringify(manifest));
      await Promise.resolve(
        expect(initializeProjectFromBundle(validRequest(projectRoot), bundleRoot)).rejects.toThrow(
          'Runtime package identity differs',
        ),
      );
      expect(integrationNames.some((entry) => existsSync(path.join(projectRoot, entry)))).toBe(false);
      completed = true;
    } finally {
      retainedCleanup(projectRoot, completed);
    }
  },
);

test('bundle initializer writes a receipt and preserves project-owned files on repeat', async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'vida-init-original-'));
  let completed = false;

  try {
    const bundleRoot = createInitializationBundle(packageRoot, projectRoot);
    const options = validRequest(projectRoot, ['original-project=.']);
    await Promise.resolve(
      expect(initializeProjectFromBundle(options, bundleRoot)).resolves.toMatchObject({ status: 'initialized' }),
    );
    const policy = path.join(projectRoot, 'AGENTS.md');
    const sidecar = path.join(projectRoot, 'AGENT.sidecar.md');
    const yaml = path.join(projectRoot, 'agent-runtime.config.v1.yaml');
    const receipt = path.join(projectRoot, '.agent', 'runtime-initialization.v1.json');
    expect([policy, sidecar, yaml, receipt].every(existsSync)).toBe(true);
    expect(JSON.parse(readFileSync(receipt, 'utf8'))).toMatchObject({
      repository_id: 'safe-repository',
      project_ids: ['original-project'],
      bundle: 'vida-agent',
    });

    const ownedSidecar = readFileSync(sidecar, 'utf8').replace(
      'Business requirements: not yet supplied by the project owner.',
      'Business requirements: docs/requirements.md.',
    );

    expect(ownedSidecar).toContain('Business requirements: docs/requirements.md.');
    writeFileSync(sidecar, ownedSidecar);
    const yamlBytes = readFileSync(yaml);
    const policyBytes = readFileSync(policy);
    const receiptBytes = readFileSync(receipt);
    await Promise.resolve(
      expect(initializeProjectFromBundle(options, bundleRoot)).resolves.toMatchObject({
        status: 'existing',
        existing: [
          'AGENTS.md',
          'AGENT.sidecar.md',
          'agent-runtime.config.v1.yaml',
          'docs/agent-instructions/documentation-policy.v1.json',
          '.agent/runtime-initialization.v1.json',
        ],
      }),
    );
    expect(readFileSync(sidecar, 'utf8')).toBe(ownedSidecar);
    expect(readFileSync(yaml)).toEqual(yamlBytes);
    expect(readFileSync(policy)).toEqual(policyBytes);
    expect(readFileSync(receipt)).toEqual(receiptBytes);
    completed = true;
  } finally {
    retainedCleanup(projectRoot, completed);
  }
});

test('copied public initializer preserves project-owned integration values on a repeated run', async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'vida-init-existing-'));
  let dependencies: string | undefined;
  let completed = false;

  try {
    const bundle = createInitializationBundle(packageRoot, projectRoot, [
      'src',
      'schemas',
      'instructions',
      'templates',
      'tooling',
      'package.json',
      'README.md',
      'TESTING.md',
      'bun.lock',
      '.bun-version',
    ]);

    dependencies = path.join(bundle, 'node_modules');
    const template = path.join(bundle, 'templates/AGENT.sidecar.template.md');
    const marker = '<!-- copied-init-resource-origin -->';
    expect(readFileSync(path.join(packageRoot, 'templates/AGENT.sidecar.template.md'), 'utf8')).not.toContain(marker);
    writeFileSync(template, readFileSync(template, 'utf8') + '\n' + marker + '\n');
    cpSync(path.join(packageRoot, 'bin'), path.join(bundle, 'bin'), { recursive: true, dereference: false });
    symlinkSync(
      path.join(packageRoot, 'node_modules'),
      dependencies,
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    const copiedModule: unknown = await import(pathToFileURL(path.join(bundle, 'bin', 'init.ts')).href);

    if (!hasInitializeProject(copiedModule)) throw new Error('Copied public initializer export is missing');
    const initializeCopy = copiedModule.initializeProject;
    const options = validRequest(projectRoot, ['outside-project=.']);
    await Promise.resolve(expect(initializeCopy(options)).resolves.toMatchObject({ status: 'initialized' }));
    const sidecar = path.join(projectRoot, 'AGENT.sidecar.md');
    const yaml = path.join(projectRoot, 'agent-runtime.config.v1.yaml');
    const policy = path.join(projectRoot, 'AGENTS.md');
    const receipt = path.join(projectRoot, '.agent', 'runtime-initialization.v1.json');
    expect(readFileSync(sidecar, 'utf8')).toContain('Repository: safe-repository');
    expect(readFileSync(sidecar, 'utf8')).toContain('Selected projects: outside-project');
    expect(readFileSync(sidecar, 'utf8')).toContain(marker);
    expect(readFileSync(yaml, 'utf8')).toContain('repository_id: safe-repository');
    expect(readFileSync(yaml, 'utf8')).toContain('project_id: outside-project');
    expect(JSON.parse(readFileSync(receipt, 'utf8'))).toMatchObject({ repository_id: 'safe-repository' });

    const ownedSidecar = readFileSync(sidecar, 'utf8').replace(
      'Business requirements: not yet supplied by the project owner.',
      'Business requirements: docs/requirements.md.',
    );

    const ownedYaml = readFileSync(yaml, 'utf8').replace(
      'namespace: outside-project',
      'namespace: project-owned-namespace',
    );

    writeFileSync(sidecar, ownedSidecar);
    writeFileSync(yaml, ownedYaml);
    const policyBytes = readFileSync(policy);
    const receiptBytes = readFileSync(receipt);
    await Promise.resolve(
      expect(initializeCopy(options)).resolves.toMatchObject({
        status: 'existing',
        existing: [
          'AGENTS.md',
          'AGENT.sidecar.md',
          'agent-runtime.config.v1.yaml',
          'docs/agent-instructions/documentation-policy.v1.json',
          '.agent/runtime-initialization.v1.json',
        ],
      }),
    );
    expect(readFileSync(sidecar, 'utf8')).toBe(ownedSidecar);
    expect(readFileSync(yaml, 'utf8')).toBe(ownedYaml);
    expect(readFileSync(policy)).toEqual(policyBytes);
    expect(readFileSync(receipt)).toEqual(receiptBytes);
    completed = true;
  } finally {
    if (completed && dependencies !== undefined && existsSync(dependencies)) unlinkSync(dependencies);
    retainedCleanup(projectRoot, completed);
  }
});
