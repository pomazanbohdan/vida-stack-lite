import { expect } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { readPin } from '../../bin/bun.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import type { CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import { workflowWorkItemSchema } from '../../src/orchestration/workflow-session-reservation-contract.ts';
import { createInitializationBundle } from './init-bundle.ts';
import { parseInvocation } from './audit-writer.ts';

const actionSchema = z.object({
  issue_id: z.string(),
  request: z.object({ action_id: z.string(), stage_id: z.string(), role: z.string() }),
  host_attempt_id: z.string().optional(),
});

export type RunAction = z.infer<typeof actionSchema>;

const versionSchema = z.object({ revision: z.number().int().positive(), digest: z.string().regex(/^[a-f0-9]{64}$/u) });

const resultSchema = z.object({
  schema: z.literal('VidaAgentRunResult/v1'),
  status: z.string(),
  code: z.string().optional(),
  state_version: versionSchema.optional(),
  issued_actions: z.array(actionSchema).optional(),
});

type Version = z.infer<typeof versionSchema>;

function expectedVersion(version: Version) {
  return ['--expected-revision', String(version.revision), '--expected-digest', version.digest];
}

export function copyWriterBundle(root: string) {
  const pkg = path.resolve(import.meta.dirname, '../..');

  const bundle = createInitializationBundle(
    pkg,
    root,
    [
      'src',
      ...(existsSync(path.join(pkg, 'dist')) ? ['dist'] : []),
      'bin',
      'tooling',
      'schemas',
      'instructions',
      'templates',
      'package.json',
      'TESTING.md',
      'bun.lock',
      '.bun-version',
    ],
    'tools/agents',
  );

  symlinkSync(
    path.join(pkg, 'node_modules'),
    path.join(bundle, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  expect(process.versions.bun).toBe(readPin(bundle));

  return bundle;
}

function intake(root: string) {
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'task.ts'), 'export const task = true;\n');
  const source = snapshotDeclaredSources(requireSafeRepositoryAccess(root), ['src/task.ts']);
  const configDigest = runtimeConfigDigest(loadRuntimeConfig(root));
  const workDir = path.join(root, '.agent', 'work', 'writer-work');
  mkdirSync(workDir, { recursive: true });
  const relative = (name: string) => '.agent/work/writer-work/' + name;

  const put = (name: string, value: CanonicalJsonValue) =>
    writeFileSync(path.join(workDir, name), JSON.stringify(value));

  put('scope.json', {
    schema: 'ImplementationScope/v1',
    scope_id: 'writer-scope',
    work_id: 'writer-work',
    source_revision: source.digest,
    ac_ids: ['AC-WRITER-1'],
    allowed_paths: ['src/task.ts'],
    implementation_paths: ['src/task.ts'],
    documentation_paths: [],
    changed_symbols: [],
    non_goals: [],
    acceptance_trace: ['AC-WRITER-1'],
    behavior_trace: ['SR-WRITER-1'],
    test_trace: ['public writer issue'],
    diagnostic_trace: ['fixture'],
    attribution: { thread_id: 'writer-thread', pointer: relative('intake.json') },
    owner: 'fixture',
    created_at: new Date().toISOString(),
  });
  put('acceptance.json', {
    schema: 'AcceptanceManifest/v1',
    id: 'writer-acceptance',
    version: 1,
    ac_ids: ['AC-WRITER-1'],
    source: 'AGENT.sidecar.md',
    scope: 'writer-scope',
    source_revision: source.digest,
    contracts: [
      { id: 'AC-WRITER-1', definition: 'Reserve the exact writer files.', sr: 'SR-WRITER-1', evidence: ['fixture'] },
    ],
  });
  put('source-authorization.json', {
    schema: 'LocalSourceWriteAuthorization/v1',
    action: 'source.write',
    user_instruction_ref: 'fixture:source-write-authorized',
    work_id: 'writer-work',
    attempt: 1,
    scope_digest: source.digest,
    config_digest: configDigest,
    workflow_id: 'task_execution',
    stage_ids: ['develop_task'],
    implementation_paths: ['src/task.ts'],
    native_session_handle: 'writer-thread',
  });

  const workItem = workflowWorkItemSchema.parse({
    schema: 'WorkItem/v1',
    id: 'writer-work',
    provider: 'local',
    provider_type: 'Task',
    canonical_kind: 'task',
    intent: 'task_execution',
    project_id: 'writer-project',
    title: 'Public writer boundary fixture',
    description: 'Issue the configured writer.',
    labels: [],
    risk_flags: ['high'],
  });

  put('intake.json', {
    schema: 'VidaLocalSessionIntake/v1',
    native_session_handle: 'writer-thread',
    work_item: workItem,
    scope_path: relative('scope.json'),
    acceptance_path: relative('acceptance.json'),
    source_authorization_path: relative('source-authorization.json'),
    runtime_code_paths: ['tools/agents/bin/run.ts'],
    route: 'R3',
    risk: 'high',
    change_kind: 'fix',
  });

  return { workDir, sourceDigest: source.digest, configDigest, put };
}

function intakeCommand(bundle: string, args: string[]) {
  const entry = path.join(bundle, 'bin', 'run.ts');

  if (process.env.VIDA_WRITER_ENTRY_PRIVATE_CAUSE !== '1') return [entry, ...args];
  const moduleUrl = pathToFileURL(entry).href;

  const program =
    `const {main,run}=await import(${JSON.stringify(moduleUrl)});\n` +
    `await main({isMain:true,args:${JSON.stringify(args)},io:console,exit:process,execute:async(argv)=>{try{return await run(argv)}catch(error){const detail=error instanceof Error?(error.stack??error.message):String(error);process.stderr.write('TEST_ONLY_PRIVATE_RUN_CAUSE\\n'+detail+'\\n');throw error;}}});`;

  return ['--no-env-file', '--no-install', '--eval', program];
}

export function initializeWriter(root: string, bundle: string) {
  const options = { cwd: bundle, encoding: 'utf8', windowsHide: true, timeout: 60_000 } as const;
  const project = ['--project-root', root, '--repository', 'writer-repository', '--project', 'writer-project'];
  const initialized = spawnSync(process.execPath, [path.join(bundle, 'bin', 'init.ts'), ...project], options);

  if (initialized.error || initialized.signal || initialized.status === null)
    throw new Error('Writer initialization incomplete: ' + (initialized.error?.message ?? initialized.signal));
  expect(initialized.status, initialized.stderr).toBe(0);
  const { workDir, sourceDigest, configDigest, put } = intake(root);

  const args = [
    ...project,
    '--work-path',
    'src',
    '--work-id',
    'writer-work',
    '--attempt',
    '1',
    '--scope-digest',
    sourceDigest,
    '--team',
    'default-development',
    '--kind',
    'task',
    '--intent',
    'task_execution',
    '--workflow',
    'task_execution',
  ];

  const entry = path.join(bundle, 'bin', 'run.ts');

  function run(command: string[], expected = 0) {
    const result = parseInvocation(spawnSync(process.execPath, command, options));
    expect(result.status, result.stderr).toBe(expected);

    return resultSchema.parse(result.payload);
  }

  const prepared = run(intakeCommand(bundle, [...args, '--intake', path.join(workDir, 'intake.json')]));
  const initialVersion = versionSchema.parse(prepared.state_version);

  const issue = (version: Version, expected = 0) =>
    run([entry, ...args, '--issue-wave', 'true', ...expectedVersion(version)], expected);

  function report(item: RunAction, version: Version, kind: string, agent: string, summary: string, evidence: string[]) {
    const name = kind + '-report.json';
    put(name, {
      schema: 'VidaSessionObservation/v1',
      action_id: item.request.action_id,
      issue_id: item.issue_id,
      agent_id: agent,
      tool_call_ref: kind === 'synthesis' ? 'fixture:task-synthesis' : 'fixture:' + kind,
      status: 'reported_complete',
      summary,
      output_digest: canonicalJsonDigest(summary),
      evidence_refs: evidence,
    });
    const response = run([entry, ...args, ...expectedVersion(version), '--report', path.join(workDir, name)]);

    return versionSchema.parse(response.state_version);
  }

  return { sourceDigest, configDigest, initialVersion, issue, report };
}

export type WriterFixture = ReturnType<typeof initializeWriter>;

export type WriterVersion = Version;
