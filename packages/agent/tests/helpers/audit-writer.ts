import { expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import type { SpawnSyncReturns } from 'node:child_process';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import { runtimeExecutableInventory } from '../../tooling/maintained-source-inventory.ts';
import { structuredJsonValue, type CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import { createInitializationBundle } from './init-bundle.ts';

type ChildResult = {
  readonly payload: unknown;
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
};

type HostStateRow = { readonly kind: string; readonly payload: string };

export function rowValue(
  rows: readonly { readonly kind: string; readonly value: CanonicalJsonValue }[],
  kind: string,
): CanonicalJsonValue {
  const row = rows.find((candidate) => candidate.kind === kind);

  if (row === undefined) throw new Error(`Host state row ${kind} is missing`);

  return row.value;
}

export function parseInvocation(result: SpawnSyncReturns<string>): ChildResult {
  if (result.error !== undefined || result.signal !== null || !Number.isInteger(result.status))
    throw new Error('child process outcome is unknown');
  const stdout = result.stdout;
  const stderr = result.stderr;
  const output = result.status === 0 ? stdout : stderr;
  const lastLine = output.trim().split(/\r?\n/).at(-1);

  if (lastLine === undefined) throw new Error('child process returned invalid JSON result');
  let payload: unknown;

  try {
    payload = JSON.parse(lastLine);
  } catch {
    throw new Error('child process returned invalid JSON result');
  }

  return { status: result.status, stdout, stderr, payload };
}

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export function prepareAuditWriter(root: string) {
  const bundle = createInitializationBundle(
    packageRoot,
    root,
    [
      'src',
      ...(existsSync(path.join(packageRoot, 'dist')) ? ['dist'] : []),
      'bin',
      'schemas',
      'instructions',
      'templates',
      'tooling',
      'package.json',
      'TESTING.md',
      'bun.lock',
      '.bun-version',
    ],
    'tools/agents',
  );

  symlinkSync(
    path.join(packageRoot, 'node_modules'),
    path.join(bundle, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );

  const invoke = (entry: string, args: string[]) =>
    spawnSync(process.execPath, [path.join(bundle, 'bin', entry), ...args], {
      cwd: bundle,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 60_000,
    });

  const initialized = invoke('init.ts', [
    '--project-root',
    root,
    '--repository',
    'writer-repository',
    '--project',
    'writer-project',
  ]);

  expect(initialized.status, initialized.stderr).toBe(0);
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'task.ts'), 'export const task = true;\n');
  const source = snapshotDeclaredSources(requireSafeRepositoryAccess(root), ['src/task.ts']);
  const config = loadRuntimeConfig(root);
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
    config_digest: runtimeConfigDigest(config),
    workflow_id: 'task_execution',
    stage_ids: ['develop_task'],
    implementation_paths: ['src/task.ts'],
    native_session_handle: 'writer-thread',
  });
  put('intake.json', {
    schema: 'VidaLocalSessionIntake/v1',
    native_session_handle: 'writer-thread',
    work_item: {
      schema: 'WorkItem/v1',
      id: 'writer-work',
      provider: 'local',
      provider_type: 'Task',
      canonical_kind: 'task',
      intent: 'task_execution',
      project_id: 'writer-project',
      title: 'Public writer boundary fixture',
      description: 'Issue the configured writer.',
      labels: ['audit-sensitive'],
      risk_flags: ['concurrency'],
    },
    scope_path: relative('scope.json'),
    acceptance_path: relative('acceptance.json'),
    source_authorization_path: relative('source-authorization.json'),
    runtime_code_paths: runtimeExecutableInventory(bundle).map((file) => 'tools/agents/' + file),
    route: 'R2',
    risk: 'low',
    change_kind: 'fix',
  });

  const args = [
    '--project-root',
    root,
    '--repository',
    'writer-repository',
    '--project',
    'writer-project',
    '--work-path',
    'src',
    '--work-id',
    'writer-work',
    '--attempt',
    '1',
    '--scope-digest',
    source.digest,
    '--team',
    'default-development',
    '--kind',
    'task',
    '--intent',
    'task_execution',
    '--workflow',
    'task_execution',
  ];

  const prepared = parseInvocation(invoke('run.ts', [...args, '--intake', path.join(workDir, 'intake.json')]));
  expect(prepared.status, prepared.stderr).toBe(0);
  const dbPath = path.join(root, '.agent', 'work', 'session-handoff.v1.sqlite');

  const rows = (): Array<{ readonly kind: string; readonly value: CanonicalJsonValue }> => {
    const db = new Database(dbPath, { readonly: true });

    try {
      return db
        .query<HostStateRow, []>('SELECT kind,payload FROM agent_host_state')
        .all()
        .map((row) => {
          const parsed: unknown = JSON.parse(row.payload);
          const value = structuredJsonValue(parsed);

          return { kind: row.kind, value };
        });
    } finally {
      db.close();
    }
  };

  const issueWave = (revision: number, digest: string) =>
    parseInvocation(
      invoke('run.ts', [
        ...args,
        '--issue-wave',
        'true',
        '--expected-revision',
        String(revision),
        '--expected-digest',
        digest,
      ]),
    );

  const reportArgs = (reportPath: string, version: { readonly revision: number; readonly digest: string }) => [
    ...args,
    '--report',
    reportPath,
    '--expected-revision',
    String(version.revision),
    '--expected-digest',
    version.digest,
  ];

  return { config, dbPath, rows, args, invoke, issueWave, reportArgs };
}
