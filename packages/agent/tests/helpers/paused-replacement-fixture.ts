import { createHash, randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { deriveWorkspaceId, loadRuntimeConfig, runtimeConfigDigest } from '../../src/index.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import type { RuntimeInitializationReceipt } from '../../src/config/initialization-record.ts';
import { fixtureInitializationTemplates } from './runtime-initialization-fixture.ts';

const packageRoot = path.resolve(import.meta.dirname, '../..');
export const record = <T>(value: T) => JSON.stringify(value, null, 2) + '\n';

function initialize(root: string) {
  const bundleName = 'vida-agent';
  const fixtureBundle = path.join(root, bundleName);
  mkdirSync(fixtureBundle);

  for (const entry of [
    'src',
    'dist',
    'bin',
    'tooling',
    'schemas',
    'instructions',
    'templates',
    'package.json',
    'bunfig.toml',
    'TESTING.md',
    'bun.lock',
    '.bun-version',
  ])
    cpSync(path.join(packageRoot, entry), path.join(fixtureBundle, entry), { recursive: true, dereference: false });
  symlinkSync(
    path.join(packageRoot, 'node_modules'),
    path.join(fixtureBundle, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  writeFileSync(path.join(root, 'AGENTS.md'), '# Mutation fixture\n');
  writeFileSync(path.join(root, 'AGENT.sidecar.md'), '# Mutation fixture\n');

  const configText = readFileSync(path.join(packageRoot, 'templates', 'agent-runtime.config.template.v1.yaml'), 'utf8')
    .replaceAll('{{REPOSITORY}}', 'mutation-repository')
    .replaceAll('{{REPOSITORY_PREFIX}}', 'MUTATIONREPOSITORY')
    .replaceAll('{{PROJECT}}', 'mutation-project')
    .replaceAll('{{PRODUCT_PREFIX}}', 'MUTATIONPROJECT')
    .replaceAll('{{BUNDLE}}', bundleName);

  writeFileSync(path.join(root, 'agent-runtime.config.v1.yaml'), configText);
  mkdirSync(path.join(root, 'docs', 'agent-instructions'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'agent-instructions', 'documentation-policy.v1.json'), '{}\n');
  const config = loadRuntimeConfig(root);
  const schema = readFileSync(path.join(fixtureBundle, 'schemas', 'runtime-initialization.v1.schema.json'));
  const initializationPath = path.join(root, '.agent', 'runtime-initialization.v1.json');

  const initialization: RuntimeInitializationReceipt = {
    schema: 'RuntimeInitialization/v1',
    version: 1,
    repository_id: config.repository.repository_id,
    project_ids: config.projects.map((project) => project.project_id).sort(),
    integrations_digest: canonicalJsonDigest(config.integrations),
    workspace_id: deriveWorkspaceId(config.repository.repository_id, root),
    workspace_binding_status: 'pending',
    bundle: config.runtime.bundle,
    config_digest: runtimeConfigDigest(config),
    schema_sha256: createHash('sha256').update(schema).digest('hex'),
    templates: fixtureInitializationTemplates(root, fixtureBundle),
    created_at: new Date().toISOString(),
  };

  mkdirSync(path.dirname(initializationPath), { recursive: true });
  writeFileSync(initializationPath, record(initialization));
}

export function createImplementationTask(root: string) {
  initialize(root);
  const workId = 'mutation-run-' + randomUUID();
  mkdirSync(path.join(root, 'src', 'dist'), { recursive: true });

  if (!existsSync(path.join(root, 'src', 'dist', 'task.ts')))
    writeFileSync(path.join(root, 'src', 'dist', 'task.ts'), 'export const task = true;\n');
  const source = snapshotDeclaredSources(requireSafeRepositoryAccess(root), ['AGENT.sidecar.md', 'src/task.ts']);
  const scopeId = `${workId}-scope`;
  const workDir = path.join(root, '.agent', 'work', workId);
  mkdirSync(workDir, { recursive: true });
  const relative = (name: string) => `.agent/work/${workId}/${name}`;

  const scope = {
    schema: 'ImplementationScope/v1',
    scope_id: scopeId,
    work_id: workId,
    source_revision: source.digest,
    ac_ids: ['AC-TASK-1'],
    allowed_paths: ['AGENT.sidecar.md', 'src/task.ts'],
    implementation_paths: ['src/task.ts'],
    documentation_paths: [],
    changed_symbols: [],
    non_goals: [],
    acceptance_trace: ['AC-TASK-1'],
    behavior_trace: ['SR-TASK-1'],
    test_trace: ['fixture'],
    diagnostic_trace: ['fixture'],
    attribution: { thread_id: 'fixture-native-session', pointer: relative('intake.json') },
    owner: 'fixture',
    created_at: new Date().toISOString(),
  };

  const acceptance = {
    schema: 'AcceptanceManifest/v1',
    id: `${workId}-acceptance`,
    version: 1,
    ac_ids: ['AC-TASK-1'],
    source: 'AGENT.sidecar.md',
    scope: scopeId,
    source_revision: source.digest,
    contracts: [{ id: 'AC-TASK-1', definition: 'Scoped task is accepted.', sr: 'SR-TASK-1', evidence: ['fixture'] }],
  };

  const workItem = {
    schema: 'WorkItem/v1',
    id: workId,
    provider: 'local',
    provider_type: 'Task',
    canonical_kind: 'task',
    intent: 'task_execution',
    project_id: 'mutation-project',
    title: 'Fixture scoped task',
    description: '',
    labels: [],
    risk_flags: [],
  };

  const intake = {
    schema: 'VidaLocalSessionIntake/v1',
    native_session_handle: 'fixture-native-session',
    work_item: workItem,
    scope_path: relative('scope.json'),
    acceptance_path: relative('acceptance.json'),
    runtime_code_paths: ['vida-agent/bin/run.ts'],
    route: 'R2',
    risk: 'medium',
    change_kind: 'fix',
  };

  writeFileSync(path.join(workDir, 'scope.json'), record(scope));
  writeFileSync(path.join(workDir, 'acceptance.json'), record(acceptance));
  writeFileSync(path.join(workDir, 'intake.json'), record(intake));

  const args = [
    '--project-root',
    root,
    '--repository',
    'mutation-repository',
    '--project',
    'mutation-project',
    '--work-path',
    'vida-agent',
    '--work-id',
    workId,
    '--attempt',
    '1',
    '--scope-digest',
    source.digest,
    '--team',
    'default-development',
    '--kind',
    'task',
    '--intent',
    'implementation_change',
    '--workflow',
    'implementation_change',
    '--intake',
    path.join(workDir, 'intake.json'),
  ];

  return { args, workId };
}

export const fixtureObservation = (
  item: { issue_id: string; request: { action_id: string } },
  index: number,
  root: string,
) => {
  const sourceBytes = readFileSync(path.join(root, 'AGENT.sidecar.md'));
  const sourceDigest = createHash('sha256').update(sourceBytes).digest('hex');
  const sourceId = `fixture-source-${index}`;

  const sources = [sourceId];

  const shared = {
    uncertainties: [],
    conflicts: [],
    br_ids: [],
    sr_ids: ['SR-TASK-1'],
    ac_ids: ['AC-TASK-1'],
    gap_ids: [],
    options: [
      {
        option_id: 'retain',
        label: 'Retain evidence',
        description: 'Preserve the read-only finding.',
        evidence_refs: sources,
      },
    ],
    recommendation: {
      option_id: 'retain',
      rationale: 'Fixture source supports the finding.',
      evidence_refs: sources,
    },
    completeness: {
      status: 'pass',
      required_questions: ['What does the fixture show?'],
      answered_questions: ['What does the fixture show?'],
      missing_questions: [],
      material_gaps: [],
      external_validation: {
        required: false,
        source_count: 0,
        minimum_sources: 0,
        status: 'not_required',
        live_check: null,
      },
    },
    readiness: 'informational',
  };

  const output = {
    schema: 'VidaResearchObservationOutput/v1',
    topic: 'Read-only fixture research ' + index,
    objective: 'Inspect fixture source without changing code.',
    question: 'What does the fixture show?',
    source_refs: [
      {
        source_id: sourceId,
        source_kind: 'internal',
        locator: `AGENT.sidecar.md#fixture-${index}`,
        title: 'Fixture sidecar',
        claim: 'AC-TASK-1 SR-TASK-1: the implementation fixture source is present.',
        retrieved_at: '2026-09-28T00:00:00Z',
        version_or_date: '2026-09-28',
        independence_group: 'fixture',
        digest: sourceDigest,
      },
    ],
    findings: [
      {
        finding_id: `fixture-${index}`,
        statement: 'The fixture source is present.',
        source_ids: [sourceId],
        evidence_class: 'Code',
        status: 'confirmed',
      },
    ],
    evidence_classes: ['Code'],
    ...shared,
  };

  const summary = JSON.stringify(output);

  return {
    schema: 'VidaSessionObservation/v1',
    action_id: item.request.action_id,
    issue_id: item.issue_id,
    agent_id: 'fixture-native-agent',
    tool_call_ref: `fixture-native-call:${item.request.action_id}`,
    status: 'reported_complete',
    summary,
    output_digest: canonicalJsonDigest(summary),
    evidence_refs: sources,
  };
};
