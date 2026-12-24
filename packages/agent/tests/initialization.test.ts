import { expect, spyOn, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseRuntimeConfigYaml } from '../src/config/runtime-config.ts';
import * as safeRepositoryAccess from '../src/config/safe-repository-access.ts';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import { snapshotDeclaredSources } from '../src/orchestration/scoped-source-snapshot.ts';
import { deriveWorkspaceId } from '../src/workspace-identity.ts';
import { initializeProjectFromBundle } from '../bin/init-core.ts';
import { expectRejection, rejectionReason } from './helpers/expect-rejection.ts';
import {
  source,
  fixture,
  v8CoverageTest,
  hash,
  jsonRecord,
  parseJsonRecord,
  stringField,
  arrayField,
  outputStatus,
  readInitializationReceipt,
  run,
  init,
  initializationOutcomeUnknown,
  useInitializationBundle,
} from './helpers/initialization-fixture.ts';

useInitializationBundle();

v8CoverageTest(
  'copied bundle with reused locked dependencies initializes explicit identity and records raw template hashes',
  async (budget) => {
    const result = await init(budget, [], { AGENT_RUNTIME_CONFIG: fixture.externalConfig });
    expect(result.stderr).toBe('');
    expect(result.exitCode, result.stderr).toBe(0);
    expect(
      stringField(parseJsonRecord(result.stdout, 'initialization output'), 'status', 'initialization output'),
    ).toBe('initialized');
    const configBytes = await readFile(path.join(fixture.root, 'agent-runtime.config.v1.yaml'));
    const config = parseRuntimeConfigYaml(configBytes.toString());
    expect(config.config_id).toBe('different-repository');
    expect(config.repository.repository_id).toBe('different-repository');
    expect(config.projects.map((project) => project.project_id)).toEqual(['different-project']);
    expect(config.integrations.providers).toEqual([
      expect.objectContaining({
        project_id: 'different-project',
        provider: 'local',
        tenant_id: 'local',
      }),
    ]);
    expect(config.runtime.bundle).toBe('tools/agents');
    expect(config.runtime.instruction_root).toBe('tools/agents/instructions');
    const agents = await readFile(path.join(fixture.root, 'AGENTS.md'), 'utf8');
    expect(agents).toContain('vida-agent instructions --path development-lifecycle');
    expect(agents).toContain('vida-agent instructions --path NAME');
    expect(agents).not.toContain('tools/agents/instructions/');
    const agentTemplate = await readFile(path.join(fixture.bundle, 'templates/AGENTS.template.md'), 'utf8');
    expect(agents).toBe(agentTemplate.replaceAll('{{BUNDLE}}', config.runtime.bundle));
    expect(agents).not.toContain('{{BUNDLE}}');
    const receipt = await readInitializationReceipt(path.join(fixture.root, '.agent/runtime-initialization.v1.json'));
    expect(receipt.schema).toBe('RuntimeInitialization/v1');
    expect(receipt.workspace_id).toBe(deriveWorkspaceId(config.repository.repository_id, fixture.root));

    for (const entry of receipt.templates) {
      expect(entry.template_sha256).toBe(hash(await readFile(path.join(fixture.bundle, entry.template))));
      expect(entry.output_sha256).toBe(hash(await readFile(path.join(fixture.root, entry.output))));
    }

    const repeated = await init(budget);
    expect(
      stringField(parseJsonRecord(repeated.stdout, 'repeat initialization output'), 'status', 'repeat output'),
    ).toBe('existing');
    expect(await readFile(path.join(fixture.root, 'agent-runtime.config.v1.yaml'))).toEqual(configBytes);
    expect(await readFile(path.join(fixture.root, 'AGENTS.md'), 'utf8')).toBe(agents);
  },
  30_000,
);

test('fresh initialization refuses changed pending intent before publishing the receipt', async () => {
  const projectRoot = await realpath(await mkdtemp(path.join(tmpdir(), 'portable-runtime-init-pending-change-')));
  const pending = path.join(projectRoot, '.agent/runtime-initialization.pending.v1.json');
  const receipt = path.join(projectRoot, '.agent/runtime-initialization.v1.json');
  const originalRequire = safeRepositoryAccess.requireSafeRepositoryAccess;
  let changed: Buffer | undefined;
  let completed = false;

  const spy = spyOn(safeRepositoryAccess, 'requireSafeRepositoryAccess').mockImplementation((accessRoot) => {
    const nativeAccess = originalRequire(accessRoot);

    if (path.resolve(accessRoot) !== projectRoot) return nativeAccess;

    return {
      ...nativeAccess,
      readBytes(target, label) {
        const result = nativeAccess.readBytes(target, label);

        if (label === 'newly initialized runtime configuration') {
          changed = Buffer.concat([readFileSync(pending), Buffer.from('\n')]);
          writeFileSync(pending, changed);
        }

        return result;
      },
    };
  });

  try {
    await expectRejection(
      initializeProjectFromBundle({ projectRoot, repository: 'pending-change', projectMappings: ['app'] }, source),
      'Pending initialization intent changed before receipt publication',
    );

    if (!changed) throw new Error('Pending intent fixture was not changed');
    expect((await readFile(pending)).equals(changed)).toBe(true);
    expect(await rejectionReason(readFile(receipt))).toMatchObject({ code: 'ENOENT' });
    completed = true;
  } finally {
    spy.mockRestore();

    if (completed) await rm(projectRoot, { recursive: true, force: true });
    else console.error(`Retained failed fresh pending fixture: ${projectRoot}`);
  }
}, 30_000);

v8CoverageTest(
  'fresh local initialization exposes the current Mastra session prepare packet',
  async (budget) => {
    const initialized = await init(budget, [], { AGENT_RUNTIME_CONFIG: fixture.externalConfig });
    expect(initialized.exitCode, initialized.stderr).toBe(0);

    const config = parseRuntimeConfigYaml(
      await readFile(path.join(fixture.root, 'agent-runtime.config.v1.yaml'), 'utf8'),
    );

    const firstProject = config.projects[0];

    if (!firstProject) throw new Error('Initialized configuration has no project.');
    const workId = 'work-17';
    const nativeSessionHandle = 'initialization-test-session';
    const scopeDigest = snapshotDeclaredSources(requireSafeRepositoryAccess(fixture.root), ['AGENTS.md']).digest;
    await mkdir(path.join(fixture.root, '.agent/work', workId), { recursive: true });

    const scope = {
      schema: 'ImplementationScope/v1',
      scope_id: 'scope-' + workId,
      work_id: workId,
      source_revision: scopeDigest,
      ac_ids: ['AC-INITIALIZATION-PREPARE'],
      allowed_paths: ['AGENTS.md'],
      implementation_paths: ['AGENTS.md'],
      documentation_paths: [],
      changed_symbols: [],
      non_goals: ['Source mutation'],
      acceptance_trace: ['AC-INITIALIZATION-PREPARE'],
      behavior_trace: ['Prepare a Mastra session packet for admitted local work.'],
      test_trace: ['fresh local initialization exposes the current Mastra session prepare packet'],
      diagnostic_trace: ['Verify prepared and resumed packet identity.'],
      attribution: { thread_id: nativeSessionHandle, pointer: 'test:initialization/' + workId },
      owner: 'initialization test fixture',
      created_at: new Date().toISOString(),
    };

    const scopePath = `.agent/work/${workId}/scope.json`;
    const acceptancePath = `.agent/work/${workId}/acceptance.json`;
    const intakePath = `.agent/work/${workId}/intake.json`;
    await writeFile(path.join(fixture.root, scopePath), JSON.stringify(scope));
    await writeFile(
      path.join(fixture.root, acceptancePath),
      JSON.stringify({
        schema: 'AcceptanceManifest/v1',
        id: 'acceptance-' + workId,
        version: 1,
        ac_ids: scope.ac_ids,
        source: 'AGENTS.md',
        scope: scope.scope_id,
        source_revision: scopeDigest,
        contracts: [
          {
            id: 'AC-INITIALIZATION-PREPARE',
            definition: 'Prepare and resume one admitted local Mastra session.',
            sr: 'SR-INITIALIZATION-PREPARE',
            evidence: ['prepared and resumed packet identity'],
          },
        ],
      }),
    );
    await writeFile(
      path.join(fixture.root, intakePath),
      JSON.stringify({
        schema: 'VidaLocalSessionIntake/v1',
        native_session_handle: nativeSessionHandle,
        work_item: {
          schema: 'WorkItem/v1',
          id: workId,
          provider: 'local',
          provider_type: 'Research',
          canonical_kind: 'research',
          intent: 'information_research',
          project_id: firstProject.project_id,
          title: 'Initialization Mastra packet fixture',
          description: 'Exercise first preparation and same-attempt resume.',
          labels: [],
          risk_flags: [],
        },
        scope_path: scopePath,
        acceptance_path: acceptancePath,
        runtime_code_paths: ['tools/agents/bin/run.ts'],
        route: 'R2',
        risk: 'low',
        change_kind: 'feature',
      }),
    );

    const runArgs = [
      path.join(fixture.bundle, 'bin/run.ts'),
      '--project-root',
      fixture.root,
      '--repository',
      config.repository.repository_id,
      '--project',
      firstProject.project_id,
      '--work-path',
      'tools/agents',
      '--work-id',
      workId,
      '--attempt',
      '1',
      '--scope-digest',
      scopeDigest,
      '--scope-path',
      'AGENTS.md',
      '--intake',
      path.join(fixture.root, intakePath),
      '--team',
      'default-development',
      '--kind',
      'research',
      '--intent',
      'information_research',
      '--workflow',
      'information_research_light',
    ];

    const result = await run(budget, runArgs);
    expect(result.exitCode, result.stderr).toBe(0);
    const prepared = parseJsonRecord(result.stdout, 'prepared run output');
    expect(prepared).toMatchObject({
      schema: 'VidaAgentRunResult/v1',
      status: 'prepared',
      execution_status: 'suspended',
      initialization_status: 'pending',
      resume_status: 'ready',
      state_version: { revision: 1 },
    });
    const nextActions = arrayField(prepared, 'next_actions', 'prepared run output');
    expect(nextActions.length).toBeGreaterThan(0);

    const actionIds = nextActions.map((item, index) => {
      const action = jsonRecord(item, `prepared run output.next_actions[${index}]`);
      const request = jsonRecord(action.request, `prepared run output.next_actions[${index}].request`);

      return stringField(request, 'action_id', `prepared run output.next_actions[${index}].request`);
    });

    const resumed = await run(budget, runArgs);
    expect(resumed.exitCode, resumed.stderr).toBe(0);
    const resumedPacket = parseJsonRecord(resumed.stdout, 'resumed run output');
    expect(stringField(resumedPacket, 'resume_status', 'resumed run output')).toBe('ready');
    expect(resumedPacket.state_version).toEqual(prepared.state_version);
    const resumedActions = arrayField(resumedPacket, 'next_actions', 'resumed run output');

    const resumedActionIds = resumedActions.map((item, index) => {
      const action = jsonRecord(item, `resumed run output.next_actions[${index}]`);
      const request = jsonRecord(action.request, `resumed run output.next_actions[${index}].request`);

      return stringField(request, 'action_id', `resumed run output.next_actions[${index}].request`);
    });

    expect(resumedActionIds).toEqual(actionIds);
  },
  60_000,
);

v8CoverageTest(
  'published initializer launched through the pinned Bun launcher initializes explicit identity',
  async (budget) => {
    const result = await run(
      budget,
      [
        path.join(fixture.bundle, 'bin/bun.ts'),
        path.join(fixture.bundle, 'bin/init.ts'),
        '--project-root',
        fixture.root,
        '--repository',
        'delegated-repository',
        '--project',
        'delegated-project',
      ],
      {},
      fixture.root,
    );

    expect(result.exitCode, result.stderr).toBe(0);
    expect(outputStatus(result.stdout, 'delegated initializer output')).toBe('initialized');

    const config = parseRuntimeConfigYaml(
      await readFile(path.join(fixture.root, 'agent-runtime.config.v1.yaml'), 'utf8'),
    );

    expect(config.runtime.bundle).toBe('tools/agents');
    expect(config.repository.repository_id).toBe('delegated-repository');
    const firstProject = config.projects[0];

    if (!firstProject) throw new Error('Initialized configuration has no project.');
    expect(firstProject.project_id).toBe('delegated-project');
  },
  60_000,
);

v8CoverageTest('absent root configuration fails even with the template installed', async (budget) => {
  const module = new URL('file:///' + path.join(fixture.bundle, 'src/config/runtime-config.ts').replaceAll('\\', '/'))
    .href;

  const result = await run(budget, [
    '-e',
    `const {loadRuntimeConfig}=await import(${JSON.stringify(module)});loadRuntimeConfig(${JSON.stringify(fixture.root)});`,
  ]);

  expect(result.exitCode).toBe(1);
  expect(await readdir(fixture.root)).toEqual(['tools']);
});

v8CoverageTest(
  'installed public run rejects an incomplete prepared selector without creating cutoff or work state',
  async (budget) => {
    const ordinaryBundle = fixture.bundle;
    const installedBundle = path.join(fixture.root, 'vida-agent');
    const ordinaryConfig = await readFile(fixture.externalConfig, 'utf8');

    try {
      await mkdir(installedBundle);

      for (const entry of [
        'src',
        'dist',
        'bin',
        'schemas',
        'instructions',
        'templates',
        'tooling',
        'package.json',
        'TESTING.md',
        'bun.lock',
        '.bun-version',
      ])
        await cp(path.join(source, entry), path.join(installedBundle, entry), { recursive: true });
      await symlink(path.join(ordinaryBundle, 'node_modules'), path.join(installedBundle, 'node_modules'), 'junction');
      expect(await realpath(path.join(installedBundle, 'node_modules'))).toBe(
        await realpath(path.join(ordinaryBundle, 'node_modules')),
      );
      fixture.bundle = installedBundle;
      await writeFile(fixture.externalConfig, ordinaryConfig.replaceAll('tools/agents', 'vida-agent'));
      const initialized = await init(budget, [], { AGENT_RUNTIME_CONFIG: fixture.externalConfig });
      expect(initialized.exitCode, initialized.stderr).toBe(0);

      const config = parseRuntimeConfigYaml(
        await readFile(path.join(fixture.root, 'agent-runtime.config.v1.yaml'), 'utf8'),
      );

      const firstProject = config.projects[0];

      if (!firstProject) throw new Error('Initialized configuration has no project.');
      const generation = 'cutover-test';

      const selector = {
        schema: 'ActiveRuntimeSelector/v1',
        generation,
        runtime: 'vida-agent',
        bundle_root: 'vida-agent',
        config_path: 'agent-runtime.config.v1.yaml',
        archive_manifest_sha256: 'a'.repeat(64),
        plan_sha256: 'b'.repeat(64),
        payload_manifest_sha256: 'c'.repeat(64),
        state_policy: 'clean_start_no_ticket_transfer',
      };

      const journalRoot = path.join(fixture.root, '.agent/cutover', generation);
      await mkdir(journalRoot, { recursive: true });
      const selectorPath = path.join(fixture.root, '.agent/active-runtime-selector.v1.json');
      const record = (value: { schema: string }): string => `${JSON.stringify(value, null, 2)}\n`;

      const runArgs = [
        path.join(installedBundle, 'bin/run.ts'),
        '--project-root',
        fixture.root,
        '--repository',
        config.repository.repository_id,
        '--project',
        firstProject.project_id,
        '--work-path',
        'vida-agent',
        '--work-id',
        'cutover-work',
        '--attempt',
        '1',
        '--scope-digest',
        'd'.repeat(64),
        '--team',
        'default-development',
        '--kind',
        'research',
        '--intent',
        'information_research',
        '--workflow',
        'information_research_light',
      ];

      await writeFile(
        path.join(journalRoot, 'prepared-install.json'),
        record({ schema: 'VidaPreparedInstallJournal/v1' }),
      );
      const interrupted = await run(budget, runArgs);
      expect(interrupted.exitCode).toBe(1);
      expect(stringField(parseJsonRecord(interrupted.stderr, 'selector error'), 'code', 'selector error')).toBe(
        'GAP-VIDA-RUN-SELECTOR-001',
      );
      await writeFile(selectorPath, record(selector));
      const incomplete = await run(budget, runArgs);
      expect(incomplete.exitCode).toBe(1);
      expect(outputStatus(incomplete.stderr, 'incomplete selector error')).toBe('blocked');
      expect(await readFile(selectorPath, 'utf8')).toBe(record(selector));
      expect(
        stringField(parseJsonRecord(incomplete.stderr, 'incomplete selector error'), 'code', 'selector error'),
      ).toBe('GAP-VIDA-RUN-SELECTOR-001');
      await Promise.resolve(
        expect(readFile(path.join(journalRoot, 'cutoff-witness.json'))).rejects.toMatchObject({ code: 'ENOENT' }),
      );
      await Promise.resolve(
        expect(readFile(path.join(fixture.root, '.agent/work/session-handoff.v1.sqlite'))).rejects.toMatchObject({
          code: 'ENOENT',
        }),
      );
    } finally {
      fixture.bundle = ordinaryBundle;

      if (!initializationOutcomeUnknown()) {
        await writeFile(fixture.externalConfig, ordinaryConfig);
        await rm(installedBundle, { recursive: true, force: true });
      }
    }
  },
  180_000,
);
