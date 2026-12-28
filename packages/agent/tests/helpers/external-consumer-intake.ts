import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export function writeExternalConsumerIntake(root: string, sourceRevision: string, spec: string): string {
  const workDirectory = path.join(root, '.agent/work/fixture-auto-scope');
  mkdirSync(workDirectory, { recursive: true });
  const intakePath = path.join(workDirectory, 'intake.json');
  const relative = (name: string) => `.agent/work/fixture-auto-scope/${name}`;

  const scope = {
    schema: 'ImplementationScope/v1',
    scope_id: 'scope-fixture-auto-scope',
    work_id: 'fixture-auto-scope',
    source_revision: sourceRevision,
    ac_ids: ['AC-SCOPE-1'],
    allowed_paths: [spec],
    implementation_paths: [spec],
    documentation_paths: [spec],
    changed_symbols: [],
    non_goals: ['Source mutation'],
    acceptance_trace: ['AC-SCOPE-1'],
    behavior_trace: ['SR-SCOPE-1'],
    test_trace: ['external consumer scope preparation'],
    diagnostic_trace: ['fixture'],
    attribution: { thread_id: 'fixture-native-session', pointer: relative('intake.json') },
    owner: 'fixture',
    created_at: new Date().toISOString(),
  };

  const acceptance = {
    schema: 'AcceptanceManifest/v1',
    id: 'acceptance-fixture-auto-scope',
    version: 1,
    ac_ids: scope.ac_ids,
    source: relative('scope.json'),
    scope: scope.scope_id,
    source_revision: sourceRevision,
    contracts: [
      {
        id: 'AC-SCOPE-1',
        definition: 'Prepare the selected external consumer scope without widening its source paths.',
        sr: 'SR-SCOPE-1',
        evidence: ['scoped-source-snapshot.test.ts'],
      },
    ],
  };

  const intake = {
    schema: 'VidaLocalSessionIntake/v1',
    native_session_handle: 'fixture-native-session',
    work_item: {
      schema: 'WorkItem/v1',
      id: 'fixture-auto-scope',
      provider: 'local',
      provider_type: 'Task',
      canonical_kind: 'task',
      intent: 'task_execution',
      project_id: 'plugin',
      title: 'Prepare an external consumer task',
      description: 'Verify scoped source preparation in an initialized external project.',
      labels: [],
      risk_flags: [],
    },
    scope_path: relative('scope.json'),
    acceptance_path: relative('acceptance.json'),
    runtime_code_paths: ['vida-agent/bin/run.mjs'],
    route: 'R2',
    risk: 'low',
    change_kind: 'documentation',
  };

  writeFileSync(path.join(workDirectory, 'scope.json'), JSON.stringify(scope));
  writeFileSync(path.join(workDirectory, 'acceptance.json'), JSON.stringify(acceptance));
  writeFileSync(intakePath, JSON.stringify(intake));

  return intakePath;
}
