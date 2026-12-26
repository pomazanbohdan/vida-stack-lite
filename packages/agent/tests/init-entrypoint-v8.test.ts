import { expect, test } from 'bun:test';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { initializeProjectFromBundle } from '../bin/init-core.ts';
import { initializeProject } from '../bin/init.ts';
import { createInitializationBundle } from './helpers/init-bundle.js';
import { expectRejection, rejectionReason } from './helpers/expect-rejection.ts';
import { loadRuntimeConfig } from '../src/config/runtime-config.js';
import {
  checkRecovery,
  interruptFirstWrite,
  interfere,
  corruptRecovery,
  recoveryFailures,
  initGapFixture,
  inProject,
  initState,
  fixtureRecord,
  packageRoot,
  integrationNames,
  restoreNativePending,
  validRequest,
} from './helpers/init-entrypoint-v8-recovery.ts';
import { packageReads } from './helpers/init-entrypoint-v8-reader.ts';
import * as cliChecks from './helpers/init-entrypoint-v8-cli.ts';

import * as bundleChecks from './helpers/init-entrypoint-v8-bundle.ts';

// Windows verifies package resources and publishes each file through real exclusive creation.
const publicationTimeout = process.platform === 'win32' ? 20_000 : 5_000;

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
    const before = fs.readFileSync(target, 'utf8');
    const changed = change(before);
    expect(changed).not.toBe(before);
    fs.writeFileSync(target, changed);
    const baseline = initState(projectRoot);
    await expectRejection(initializeProjectFromBundle(request, bundle), error);
    expect(initState(projectRoot)).toEqual(baseline);
    expect(fs.existsSync(path.join(projectRoot, '.agent'))).toBe(false);
  });
});

test(
  'direct init gap: dot template paths rebase to the explicit nested project',
  async () => {
    await initGapFixture(async ({ projectRoot, bundle, request }) => {
      const target = path.join(bundle, 'templates/agent-runtime.config.template.v1.yaml');
      const before = fs.readFileSync(target, 'utf8');
      const template = fixtureRecord<unknown>(parseYaml(before));

      if (!Array.isArray(template.projects)) throw new Error('Fixture project template missing');
      fixtureRecord<unknown>(fixtureRecord<unknown>(template.projects[0]).documents).root = '.';
      fs.writeFileSync(target, stringifyYaml(template));
      fs.mkdirSync(path.join(projectRoot, 'nested'));
      const result = await initializeProjectFromBundle({ ...request, projectMappings: ['alpha=nested'] }, bundle);
      expect(result.status).toBe('initialized');
      const config = loadRuntimeConfig(projectRoot);

      if (config.schema !== 'AgentRuntimeConfig/v1') throw new Error('Fixture requires a v1 runtime config');
      expect(config.projects[0]?.documents.root).toBe('nested');
    });
  },
  publicationTimeout,
);

test('direct init gap: linked parent root is refused before physical project writes', async () => {
  await initGapFixture(async ({ projectRoot, bundle, request }) => {
    const physical = path.join(projectRoot, 'physical');
    const target = path.join(physical, 'project');
    const alias = path.join(projectRoot, 'alias');
    fs.mkdirSync(target, { recursive: true });
    fs.symlinkSync(physical, alias, process.platform === 'win32' ? 'junction' : 'dir');
    await expectRejection(
      initializeProjectFromBundle({ ...request, projectRoot: path.join(alias, 'project') }, bundle),
      'canonical physical project root',
    );
    expect(fs.readdirSync(target)).toEqual([]);
  });
});

test.each(recoveryFailures)(
  'direct init gap: %s keeps the denied recovery state unchanged',
  async (variant) => {
    await initGapFixture(async (fixture) => {
      const { projectRoot, bundle, request } = fixture;
      expect((await initializeProjectFromBundle(request, bundle)).status).toBe('initialized');
      const message = corruptRecovery(fixture, variant);
      const baseline = initState(projectRoot);
      await expectRejection(initializeProjectFromBundle({ ...request, reconcileExisting: true }, bundle), message);
      expect(initState(projectRoot)).toEqual(baseline);
    });
  },
  publicationTimeout,
);

test(
  'direct init gap: native pending intent selects recovery guidance and adopts owner output',
  async () => {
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
      const owner = fs.readFileSync(sidecar, 'utf8') + '\nOwner-preserved note.\n';
      fs.writeFileSync(sidecar, owner);
      expect((await initializeProjectFromBundle({ ...request, reconcileExisting: true }, bundle)).status).toBe(
        'resumed_initialization',
      );
      expect(fs.readFileSync(sidecar, 'utf8')).toBe(owner);

      const receipt: unknown = JSON.parse(
        fs.readFileSync(path.join(projectRoot, '.agent/runtime-initialization.v1.json'), 'utf8'),
      );

      expect(receipt).toMatchObject({ provenance: 'adopted_existing' });
    });
  },
  publicationTimeout,
);

for (const [title, run] of [
  ['direct init keeps recovery guidance when the pending intent and every output exist', checkRecovery],
  ['direct init gap: first-output interruption resumes from a real pending intent without config', interruptFirstWrite],
] as const)
  test(title, () => initGapFixture(run), publicationTimeout);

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
          fs.rmSync(path.join(projectRoot, 'AGENTS.md'));
        } else fs.rmSync(path.join(projectRoot, '.agent/runtime-initialization.v1.json'));
      }

      const race = interfere(projectRoot, variant);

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
        race.restore();
      }

      race.verify();
    });
  },
  publicationTimeout,
);

for (const [title, reconcile] of [
  ['init CLI passes parsed values to the fixed-root initializer and prints its receipt', false],
  ['init CLI forwards the explicit reconcile flag with repeated project mappings', true],
] as const)
  test(title, () => cliChecks.parsed(reconcile));

test.each(cliChecks.malformed)('init CLI rejects %s before invoking the initializer', async (_name, args) => {
  let invoked = false;

  const cli = cliChecks.cliHarness({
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

test.each([true, false])(
  'callable initializer help bypasses parsing and initialization with Bun runtime %j',
  async (bunRuntime) => {
    let initialized = false;

    const cli = cliChecks.cliHarness({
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

    expect(JSON.parse(cli.messages.out[0]!)).toMatchObject(cliChecks.help);
  },
);

for (const [title, run] of [
  ['public init help works without project configuration', cliChecks.commandHelp],
  ['init CLI reports initializer failure without printing a success receipt', cliChecks.initializerFailure],
  ['Node CLI delegates the same arguments to pinned Bun and preserves its exit status', cliChecks.delegate],
  ['default init delegation selects the maintained pinned Bun owner', cliChecks.pinned],
  ['a non-main initializer import performs no work', cliChecks.idle],
] as const)
  test(title, () => run());

test.each([
  ['numeric', 9, 9],
  ['absent', undefined, 1],
  ['nonnumeric', '9', 1],
] as const)('Node CLI reports delegator errors with %s exit code', async (_label, exitCode, expectedCode) => {
  const cli = cliChecks.cliHarness();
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

test('public initializer rejects relative and linked project roots before initialization', async () => {
  const failure = await rejectionReason(
    initializeProject({
      projectRoot: 'relative',
      repository: 'candidate',
      projectMappings: ['candidate'],
    }),
  );

  expect(failure).toBeInstanceOf(Error);
  expect(failure).toHaveProperty('message', 'Initialization requires an explicit canonical absolute project root');
  const parent = fs.mkdtempSync(path.join(tmpdir(), 'vida-init-linked-root-'));

  try {
    const target = path.join(parent, 'target');
    const alias = path.join(parent, 'alias');
    fs.mkdirSync(target);
    fs.symlinkSync(target, alias, process.platform === 'win32' ? 'junction' : 'dir');
    await expectRejection(
      initializeProject({ projectRoot: alias, repository: 'candidate', projectMappings: ['candidate'] }),
      /repository root must be a non-link directory/u,
    );
    expect(fs.readdirSync(target)).toEqual([]);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

for (const [name, label, run, timeout] of [
  [
    'init CLI rejects an omitted project mapping before creating integration state',
    'missing-project',
    cliChecks.missingProject,
  ],
  [
    'initializer entrypoint help works without project configuration or file mutation',
    'entrypoint-help',
    cliChecks.commandHelp,
  ],
  [
    'native init CLI initializes an isolated project and preserves terminal evidence before assertions',
    'native-cli',
    cliChecks.native,
    publicationTimeout,
  ],
  [
    'initializer rejects a missing configured marker before publishing integration state',
    'missing-marker',
    bundleChecks.missingMarker,
  ],
  [
    'initializer resolves project-local and bundled local knowledge sources before publishing outputs',
    'knowledge-sources',
    bundleChecks.knowledge,
    publicationTimeout,
  ],
  [
    'initializer rejects missing configured local knowledge before publishing and retains project documents',
    'missing-knowledge',
    bundleChecks.missingKnowledge,
  ],
  [
    'init preserves explicit nested project roots and their distinct identities',
    'v8',
    bundleChecks.nested,
    publicationTimeout,
  ],
  [
    'original initializer rejects an untrusted template before publishing integration files',
    'template',
    bundleChecks.untrusted,
  ],
  [
    'bundle initializer writes a receipt and preserves project-owned files on repeat',
    'original',
    bundleChecks.repeat,
    publicationTimeout,
  ],
  [
    'copied public initializer preserves project-owned integration values on a repeated run',
    'existing',
    bundleChecks.copy,
    publicationTimeout,
  ],
] as const)
  test(name, () => inProject(label, run), timeout ?? 5000);

for (const [title, failure] of [
  ['public initializer reads executing-package resources through the maintained package reader', undefined],
  [
    'public initializer does not fall back or publish when a verified package read fails',
    new Error('fixture verified package read failure'),
  ],
] as const)
  test(
    title,
    () => inProject(failure ? 'package-reader-failure' : 'package-reader', (root) => packageReads(root, failure)),
    failure ? 5000 : publicationTimeout,
  );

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
  await inProject('boundary', async (projectRoot) => {
    const bundleRoot = createInitializationBundle(packageRoot, projectRoot);
    const request = { ...validRequest(projectRoot), ...override };
    await Promise.resolve(expect(initializeProjectFromBundle(request, bundleRoot)).rejects.toThrow(message));
    expect(fs.readdirSync(projectRoot)).toEqual(['vida-agent']);
  });
});

test.each([{ name: 'foreign-bundle' }, { name: 1 }, {}, null])(
  'initializer rejects a mismatched package identity before publishing authority: %j',
  async (manifest) => {
    await inProject('package-identity', async (projectRoot) => {
      const bundleRoot = createInitializationBundle(packageRoot, projectRoot);
      fs.writeFileSync(path.join(bundleRoot, 'package.json'), JSON.stringify(manifest));
      await Promise.resolve(
        expect(initializeProjectFromBundle(validRequest(projectRoot), bundleRoot)).rejects.toThrow(
          'Runtime package identity differs',
        ),
      );
      expect(integrationNames.some((entry) => fs.existsSync(path.join(projectRoot, entry)))).toBe(false);
    });
  },
);
