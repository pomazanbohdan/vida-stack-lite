import { test, expect, afterEach } from 'bun:test';
import { retainPendingAutomaticWorkAdmissionCase } from './helpers/automatic-work-admission-fixture.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { loadRuntimeConfig, type AgentRuntimeConfig } from '../src/config/runtime-config.ts';
import { HostStateStore, type MaintenanceFenceBinding, type MaintenanceReleaseVerifier } from '../src/host-state.ts';
import { stringify as stringifyYaml } from 'yaml';
import {
  parseImplementationScopeJson,
  parseScopedSourceSnapshotJson,
  requireRequestTransition,
  requireWorkspaceRows,
  assertCompleteWorkspaceSnapshot,
  parseAgentRuntimeConfigYaml,
  fixture,
  admitLocalSessionWork,
} from './helpers/automatic-work-absorption-support.ts';
import { expiredExecutionAdmissionRebinds } from './helpers/automatic-work-absorption-cases.ts';

afterEach(retainPendingAutomaticWorkAdmissionCase);

test('public admission preserves same-request parallel contours and atomically absorbs old same-session requests', () => {
  const f = fixture();

  try {
    const first = f.prepare('first', 'user:one'),
      parallel = f.prepare('parallel', 'user:one');

    f.admit(first);
    f.admit(parallel);
    const before = f.store.readWorkspaceSnapshot();
    const beforeRows = requireWorkspaceRows(before);
    expect(beforeRows.every((entry) => entry.work.execution.status === 'active')).toBe(true);
    const successor = f.prepare('next', 'user:two');
    const admitted = admitLocalSessionWork(successor);
    expect(requireRequestTransition(admitted.host.work).predecessor_work_ids).toEqual(['first', 'parallel']);
    const after = f.store.readWorkspaceSnapshot();
    assertCompleteWorkspaceSnapshot(after);
    expect(requireWorkspaceRows(after).filter((entry) => entry.work.execution.status === 'suspended')).toHaveLength(2);
    expect(after.ledger.claims.filter((claim) => claim.status === 'active')).toHaveLength(1);
    expect(admitLocalSessionWork(successor).host).toEqual(admitted.host);
    successor.workItem = { ...successor.workItem, title: 'Changed retry' };
    expect(() => admitLocalSessionWork(successor)).toThrow(/retry differs/);
  } finally {
    f.close();
  }
});

test('expired real execution-only admission rebinds only its owned execution resource', () =>
  expiredExecutionAdmissionRebinds());

test('public admission rejects drifted predecessor attribution without any effects and preserves foreign sessions', () => {
  const f = fixture();

  try {
    const foreign = f.prepare('foreign', 'user:foreign', 'another-session');
    f.admit(foreign);
    const old = f.prepare('old', 'user:old');
    f.admit(old);
    const foreignBeforeRows = requireWorkspaceRows(f.store.readWorkspaceSnapshot());
    const foreignBefore = foreignBeforeRows.find((entry) => entry.work.binding.lifecycle_work_id === 'foreign')?.work;

    if (!foreignBefore) throw new Error('foreign Work fixture is missing');
    const previous = f.store.readWorkspaceSnapshot();
    const bytes = readFileSync(path.join(f.root, old.scopePath));
    writeFileSync(path.join(f.root, old.scopePath), Buffer.concat([bytes, Buffer.from('\n')]));
    const next = f.prepare('next', 'user:next');
    expect(() => admitLocalSessionWork(next)).toThrow(/scope artifact changed/);
    expect(f.store.readWorkspaceSnapshot()).toEqual(previous);
    writeFileSync(path.join(f.root, old.scopePath), bytes);
    const admitted = admitLocalSessionWork(next);
    expect(requireRequestTransition(admitted.host.work).predecessor_work_ids).toEqual(['old']);

    const foreignAfter = requireWorkspaceRows(f.store.readWorkspaceSnapshot()).find(
      (entry) => entry.work.binding.lifecycle_work_id === 'foreign',
    )?.work;

    expect(foreignAfter).toEqual(foreignBefore);
  } finally {
    f.close();
  }
});

test('valid public intake records the admission cutoff before failed scope preparation', async () => {
  const f = fixture();

  try {
    const verifier: MaintenanceReleaseVerifier = {
      principal: 'fixture:consumer-maintenance',
      projectIds: ['sample'],
      verify: (fence) => {
        return {
          schema: 'MaintenanceReleaseAuthorization/v1',
          principal: 'fixture:consumer-maintenance',
          fence_digest: canonicalJsonDigest(fence),
          closure_digest: fence.binding.closure_digest,
          bundle_digest: fence.binding.bundle_digest,
        };
      },
    };

    const migration = new HostStateStore(f.database, f.store.workspaceId, undefined, undefined, undefined, verifier);

    const binding: MaintenanceFenceBinding = {
      schema: 'MaintenanceFenceBinding/v1',
      project_ids: ['sample'],
      operation_id: 'fixture-migration',
      manifest_digest: '1'.repeat(64),
      request_digest: '2'.repeat(64),
      bindings_digest: '3'.repeat(64),
      closure_digest: '4'.repeat(64),
      bundle_digest: '5'.repeat(64),
    };

    const baseline = migration.acquireMaintenanceFence(binding);
    migration.consumerMigrationState(baseline, 'baseline', () => undefined);
    await migration.releaseMaintenanceFence(baseline);
    expect(() => admitLocalSessionWork(f.prepare('failed-preparation', ''))).toThrow(/schema is invalid/);
    expect(f.store.readWorkspaceSnapshot().work).toHaveLength(0);
    expect(f.database.query('SELECT work_id,attempt FROM agent_host_admission_attempt').all()).toEqual([
      { work_id: 'failed-preparation', attempt: 1 },
    ]);
    const restore = migration.acquireMaintenanceFence(binding);
    let called = false;
    expect(() =>
      migration.consumerMigrationState(restore, 'restore', () => {
        called = true;
      }),
    ).toThrow(/new admission/);
    expect(called).toBe(false);
  } finally {
    f.close();
  }
});

test('admission rejects forged foreign implementation paths before source snapshot or writer ownership', () => {
  const f = fixture();

  try {
    const rawConfig = parseAgentRuntimeConfigYaml(
      readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), 'utf8'),
    );

    if (rawConfig.schema !== 'AgentRuntimeConfig/v1') throw new Error('Fixture requires a v1 runtime config');

    const project = rawConfig.projects[0],
      integration = rawConfig.integrations.providers[0];

    if (!project || !integration) throw new Error('fixture config is missing project or integration');

    const foreignProject = {
      ...structuredClone(project),
      project_id: 'foreign',
      prefix: 'FOREIGN',
      title: 'foreign',
      delivery_group: 'foreign',
      project_root: 'products/foreign',
    };

    const foreignIntegration = {
      ...structuredClone(integration),
      id: 'local-foreign',
      project_id: 'foreign',
      namespace: 'foreign',
    };

    const changedConfig: AgentRuntimeConfig = {
      ...rawConfig,
      projects: [{ ...project, project_root: 'products' }, foreignProject],
      integrations: {
        ...rawConfig.integrations,
        providers: [{ ...integration, project_id: 'sample', namespace: 'sample' }, foreignIntegration],
      },
    };

    writeFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), stringifyYaml(changedConfig));
    const config = loadRuntimeConfig(f.root);
    mkdirSync(path.join(f.root, 'products/foreign/src'), { recursive: true });
    writeFileSync(path.join(f.root, 'products/foreign/src/secret.ts'), 'foreign source');

    const input = f.prepare('forged-foreign-scope', 'user:forged-foreign-scope');
    const scopePath = path.join(f.root, input.scopePath);
    const scope = parseImplementationScopeJson(readFileSync(scopePath, 'utf8'));
    scope.allowed_paths = ['products/foreign/src/secret.ts'];
    scope.implementation_paths = ['products/foreign/src/secret.ts'];
    writeFileSync(scopePath, JSON.stringify(scope));

    expect(() => admitLocalSessionWork({ ...input, config })).toThrow(/outside selected project membership/);
    expect(f.store.readWorkspaceSnapshot().work).toEqual([]);
    expect(f.database.query('SELECT work_id,attempt FROM agent_host_admission_attempt').all()).toEqual([
      { work_id: 'forged-foreign-scope', attempt: 1 },
    ]);
  } finally {
    f.close();
  }
});

test('admission accepts an exact out-of-root shared path under the selected project context', () => {
  const f = fixture();

  try {
    const rawConfig = parseAgentRuntimeConfigYaml(
      readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), 'utf8'),
    );

    if (rawConfig.schema !== 'AgentRuntimeConfig/v1') throw new Error('Fixture requires a v1 runtime config');
    const project = rawConfig.projects[0];

    if (!project) throw new Error('fixture config has no project');

    const changedConfig: AgentRuntimeConfig = {
      ...rawConfig,
      projects: [{ ...project, project_root: 'products/sample' }, ...rawConfig.projects.slice(1)],
    };

    writeFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), stringifyYaml(changedConfig));
    mkdirSync(path.join(f.root, 'products/sample'), { recursive: true });
    const config = loadRuntimeConfig(f.root);
    const input = f.prepare('shared-path', 'user:shared-path');
    const admitted = admitLocalSessionWork({ ...input, config });
    expect(admitted.source.entries.map((entry) => entry.path)).toEqual(['AGENT.sidecar.md']);
    expect(admitted.host.work.binding.project_ids).toEqual(['sample']);
  } finally {
    f.close();
  }
});

test('second predecessor verification failure leaves every canonical row and raw journal unchanged', () => {
  const f = fixture();

  try {
    f.admit(f.prepare('one', 'user:old'));
    f.admit(f.prepare('two', 'user:old'));
    const before = f.store.readWorkspaceSnapshot();
    const journals = f.database.query('SELECT * FROM agent_host_mastra_session_ledger ORDER BY work_id').all();
    const admit = f.store.admitSuccessorWork.bind(f.store);

    type SuccessorAdmissionInput = Parameters<HostStateStore['admitSuccessorWork']>[0];

    let verified = 0,
      proposal: SuccessorAdmissionInput | undefined;

    f.store.admitSuccessorWork = (input: SuccessorAdmissionInput) => {
      proposal = input;

      return admit({
        ...input,
        verifyCurrent(work, journal, pointer) {
          input.verifyCurrent(work, journal, pointer);

          if (++verified === 2) throw new Error('injected second predecessor verification fault');
        },
      });
    };

    try {
      expect(() => admitLocalSessionWork(f.prepare('next', 'user:next'))).toThrow(/second predecessor/);
    } finally {
      f.store.admitSuccessorWork = admit;
    }

    expect(verified).toBe(2);
    expect(f.store.readWorkspaceSnapshot()).toEqual(before);
    expect(f.database.query('SELECT * FROM agent_host_mastra_session_ledger ORDER BY work_id').all()).toEqual(journals);

    if (!proposal) throw new Error('successor admission proposal was not captured');
    const acceptedProposal = proposal;

    const callbacks: readonly SuccessorAdmissionInput['verifyCurrent'][] = [
      () => Promise.resolve(),
      () => Promise.reject(new Error('rejected current proof')),
      () => true,
    ];

    for (const callback of callbacks) {
      expect(() => admit({ ...acceptedProposal, verifyCurrent: callback })).toThrow(/synchronously/);
      expect(f.store.readWorkspaceSnapshot()).toEqual(before);
      expect(f.database.query('SELECT * FROM agent_host_mastra_session_ledger ORDER BY work_id').all()).toEqual(
        journals,
      );
    }
  } finally {
    f.close();
  }
});

test('competing successor requests prepared against identical versions permit only one commit', () => {
  const f = fixture();

  try {
    f.admit(f.prepare('one', 'user:old'));
    f.admit(f.prepare('two', 'user:old'));
    const admit = f.store.admitSuccessorWork.bind(f.store);

    type SuccessorAdmissionInput = Parameters<HostStateStore['admitSuccessorWork']>[0];

    const proposals: SuccessorAdmissionInput[] = [];
    f.store.admitSuccessorWork = (input: SuccessorAdmissionInput) => {
      proposals.push(input);
      throw new Error('freeze proposal before transaction');
    };

    expect(() => admitLocalSessionWork(f.prepare('winner', 'user:new-one'))).toThrow(/freeze proposal/);
    expect(() => admitLocalSessionWork(f.prepare('loser', 'user:new-two'))).toThrow(/freeze proposal/);

    const firstProposal = proposals[0],
      secondProposal = proposals[1];

    if (!firstProposal || !secondProposal) throw new Error('both successor proposals were not captured');
    expect(firstProposal.expectedLedger).toEqual(secondProposal.expectedLedger);
    expect(firstProposal.predecessors).toEqual(secondProposal.predecessors);
    const result = admit(firstProposal);
    const committed = f.store.readWorkspaceSnapshot();
    expect(() => admit(secondProposal)).toThrow(/compare-and-swap conflict/);
    expect(f.store.readWorkspaceSnapshot()).toEqual(committed);
    expect(admit(firstProposal)).toEqual(result);
    expect(requireWorkspaceRows(committed).filter((row) => row.work.execution.status === 'active')).toHaveLength(1);
  } finally {
    f.close();
  }
});

test('two-predecessor SQL commit fault rolls back all work and coordination rows and preserves raw journals', () => {
  const f = fixture();

  try {
    f.admit(f.prepare('one', 'user:first'));
    f.admit(f.prepare('two', 'user:first'));
    const before = f.store.readWorkspaceSnapshot();

    const journalBytes = f.database
      .query('SELECT payload FROM agent_host_mastra_session_ledger ORDER BY work_id')
      .all();

    const next = f.prepare('next', 'user:second');
    f.database.exec(
      "CREATE TRIGGER fixture_commit_fault BEFORE UPDATE ON agent_host_state WHEN NEW.kind='ledger' BEGIN SELECT RAISE(ABORT,'fixture SQL commit fault'); END",
    );
    expect(() => admitLocalSessionWork(next)).toThrow(/fixture SQL commit fault/);
    const retainedPath = path.join(f.root, f.config.control.work_root, 'next', 'scoped-source-attempt-1.v1.json');
    const preparedBytes = readFileSync(retainedPath);
    expect(parseScopedSourceSnapshotJson(preparedBytes.toString('utf8'))).toEqual(f.source);
    expect(f.store.readWorkspaceSnapshot()).toEqual(before);
    expect(f.database.query('SELECT payload FROM agent_host_mastra_session_ledger ORDER BY work_id').all()).toEqual(
      journalBytes,
    );
    f.database.exec('DROP TRIGGER fixture_commit_fault');
    const admitted = admitLocalSessionWork(next);
    expect(readFileSync(retainedPath)).toEqual(preparedBytes);
    expect(requireRequestTransition(admitted.host.work).predecessor_work_ids).toEqual(['one', 'two']);
  } finally {
    f.close();
  }
});

test('invalid new request attribution and successor source drift fail before predecessor effects', () => {
  const f = fixture();

  try {
    f.admit(f.prepare('old', 'user:old'));
    const next = f.prepare('next', '');
    const before = f.store.readWorkspaceSnapshot();
    expect(() => admitLocalSessionWork(next)).toThrow(/schema is invalid/);
    expect(f.store.readWorkspaceSnapshot()).toEqual(before);
    const wrong = f.prepare('wrong', 'user:next', 'another-session');
    wrong.nativeSessionHandle = 'session';
    expect(() => admitLocalSessionWork(wrong)).toThrow(/session binding differs/);
    expect(f.store.readWorkspaceSnapshot()).toEqual(before);
    const drift = f.prepare('drift', 'user:next');
    writeFileSync(path.join(f.root, 'AGENT.sidecar.md'), 'Changed declared source');
    expect(() => admitLocalSessionWork(drift)).toThrow(/revision is stale/);
    expect(f.store.readWorkspaceSnapshot()).toEqual(before);
  } finally {
    f.close();
  }
});
