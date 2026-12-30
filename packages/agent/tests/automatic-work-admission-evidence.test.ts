import { test, expect, afterEach } from 'bun:test';
import {
  withAutomaticWorkAdmissionCase,
  retainPendingAutomaticWorkAdmissionCase,
} from './helpers/automatic-work-admission-fixture.js';
import { readFileSync, writeFileSync, unlinkSync, linkSync, symlinkSync, existsSync } from 'node:fs';
import path from 'node:path';
import { canonicalJson } from '../src/contracts/public-ingress.ts';
import { loadRuntimeConfig, type AgentRuntimeConfig } from '../src/config/runtime-config.ts';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../src/config/storage-read-admission.ts';
import { snapshotDeclaredSources } from '../src/orchestration/scoped-source-snapshot.ts';
import { HostStateStore, openHostStateDatabase } from '../src/host-state.ts';
import { stringify as stringifyYaml } from 'yaml';
import {
  parseImplementationScopeJson,
  parseScopedSourceSnapshotJson,
  parseAcceptanceManifestJson,
  requireWorkspaceRows,
  parseAgentRuntimeConfigYaml,
  fixture,
  assertCompleteHostSnapshot,
  admitLocalSessionWork,
  requireWorkArtifact,
} from './helpers/automatic-work-absorption-support.ts';

afterEach(retainPendingAutomaticWorkAdmissionCase);

test('admission rejects canonical intake drift before committing Work and Ledger', () =>
  withAutomaticWorkAdmissionCase(({ createFixture }) => {
    const f = createFixture();
    const input = f.prepare('intake-drift', 'user:intake-drift');
    const intakePath = '.agent/work/intake-drift/request.json';
    writeFileSync(path.join(f.root, intakePath), canonicalJson({ work_item: input.workItem }));
    const before = f.store.readWorkspaceSnapshot();
    const admit = f.store.admitSuccessorWork.bind(f.store);
    f.store.admitSuccessorWork = (request) => {
      writeFileSync(path.join(f.root, '.agent/work/intake-drift/local-session-intake.v1.json'), '{}');

      return admit(request);
    };

    expect(() => admitLocalSessionWork({ ...input, intakePath })).toThrow('canonical intake changed before admission');
    expect(f.store.readWorkspaceSnapshot()).toEqual(before);
  }));

test('admission retains complete original entries and exact retry rejects a different base attempt', () => {
  const f = fixture();

  try {
    const source = snapshotDeclaredSources(requireSafeRepositoryAccess(f.root), ['missing.ts', 'AGENT.sidecar.md']);

    const input = f.prepare(
      'retained',
      'user:retained',
      'session',
      ['AGENT.sidecar.md'],
      source.entries.map((entry) => entry.path),
    );

    const scope = parseImplementationScopeJson(readFileSync(path.join(f.root, input.scopePath), 'utf8'));
    const acceptance = parseAcceptanceManifestJson(readFileSync(path.join(f.root, input.acceptancePath), 'utf8'));
    expect(scope.source_revision).toBe(source.digest);
    expect(acceptance.source_revision).toBe(source.digest);
    const admitted = admitLocalSessionWork(input);
    const reference = requireWorkArtifact(admitted.host.work, 'admission-source-snapshot');
    expect(reference.schema).toBe('ScopedSourceSnapshot/v1');
    expect(reference.path).toBe(`${f.config.control.work_root}/retained/scoped-source-attempt-1.v1.json`);
    const bytes = readFileSync(path.join(f.root, reference.path));
    const retainedSource = parseScopedSourceSnapshotJson(bytes.toString('utf8'));
    expect(retainedSource).toEqual(source);
    expect(retainedSource.entries.find((entry) => entry.path === 'missing.ts')?.exists).toBe(false);
    expect(admitLocalSessionWork(input)).toEqual(admitted);
    expect(readFileSync(path.join(f.root, reference.path))).toEqual(bytes);
    const restartedDatabase = openHostStateDatabase(f.root, 'fixture.sqlite', f.store.workspaceId);

    try {
      const restarted = new HostStateStore(restartedDatabase, f.store.workspaceId);
      expect(admitLocalSessionWork({ ...input, store: restarted })).toEqual(admitted);
      expect(readFileSync(path.join(f.root, reference.path))).toEqual(bytes);
    } finally {
      closeWorkspaceDatabaseWithAdmission(restartedDatabase);
    }

    const before = f.store.readWorkspaceSnapshot();
    expect(() => admitLocalSessionWork({ ...input, context: { ...input.context, attempt: 2 } })).toThrow(
      /original attempt/,
    );
    expect(f.store.readWorkspaceSnapshot()).toEqual(before);
    expect(existsSync(path.join(f.root, reference.path.replace('attempt-1', 'attempt-2')))).toBe(false);
    writeFileSync(path.join(f.root, 'missing.ts'), 'appeared after original admission');
    expect(() => admitLocalSessionWork(input)).toThrow(/revision is stale/);
    expect(readFileSync(path.join(f.root, reference.path))).toEqual(bytes);
  } finally {
    f.close();
  }
});

for (const mode of ['missing', 'changed'] as const) {
  test('admission retry never reconstructs ' + mode + ' retained original evidence', () =>
    withAutomaticWorkAdmissionCase(({ createFixture }) => {
      const f = createFixture();

      const input = f.prepare('retry', 'user:retry'),
        admitted = admitLocalSessionWork(input);

      const reference = requireWorkArtifact(admitted.host.work, 'admission-source-snapshot');
      const target = path.join(f.root, reference.path);

      if (mode === 'missing') unlinkSync(target);
      else writeFileSync(target, '{}');
      const before = f.store.readWorkspaceSnapshot();
      const retry = () => admitLocalSessionWork(input);

      if (mode === 'changed') expect(retry).toThrow('retained admission source snapshot differs');
      else expect(retry).toThrow();
      expect(f.store.readWorkspaceSnapshot()).toEqual(before);

      if (mode === 'missing') expect(existsSync(target)).toBe(false);
      else expect(readFileSync(target, 'utf8')).toBe('{}');
    }),
  );
}

test('admission uses the validated configured work root for retained evidence', () => {
  const f = fixture();

  try {
    const configPath = path.join(f.root, 'agent-runtime.config.v1.yaml'),
      config = parseAgentRuntimeConfigYaml(readFileSync(configPath, 'utf8'));

    const changedConfig: AgentRuntimeConfig = {
      ...config,
      control: { ...config.control, work_root: '.agent/owned-work' },
    };

    writeFileSync(configPath, stringifyYaml(changedConfig));
    const input = { ...f.prepare('configured-root', 'user:configured-root'), config: loadRuntimeConfig(f.root) };
    const admitted = admitLocalSessionWork(input);
    const reference = requireWorkArtifact(admitted.host.work, 'admission-source-snapshot');
    expect(reference.path).toBe('.agent/owned-work/configured-root/scoped-source-attempt-1.v1.json');
    expect(parseScopedSourceSnapshotJson(readFileSync(path.join(f.root, reference.path), 'utf8'))).toEqual(f.source);
    expect(existsSync(path.join(f.root, '.agent/work/configured-root/scoped-source-attempt-1.v1.json'))).toBe(false);
  } finally {
    f.close();
  }
});

for (const mode of ['partial', 'oversized', 'hardlink', 'reparse'] as const) {
  test('admission preparation refuses ' + mode + ' evidence without overwriting or granting rights', () =>
    withAutomaticWorkAdmissionCase(({ createFixture }) => {
      const f = createFixture();
      const input = f.prepare('blocked', 'user:blocked');
      const target = path.join(f.root, f.config.control.work_root, 'blocked', 'scoped-source-attempt-1.v1.json');
      const origin = path.join(f.root, 'foreign-snapshot.json');
      writeFileSync(origin, canonicalJson(f.source));

      if (mode === 'partial') writeFileSync(target, '{');
      else if (mode === 'oversized') writeFileSync(target, Buffer.alloc(8 * 1024 * 1024 + 1));
      else if (mode === 'hardlink') linkSync(origin, target);
      else if (process.platform === 'win32') symlinkSync(f.root, target, 'junction');
      else symlinkSync(origin, target, 'file');
      const before = f.store.readWorkspaceSnapshot();
      expect(() => admitLocalSessionWork(input)).toThrow();
      expect(f.store.readWorkspaceSnapshot()).toEqual(before);

      if (mode === 'oversized') expect(readFileSync(target).length).toBe(8 * 1024 * 1024 + 1);
      else if (mode !== 'reparse' || process.platform !== 'win32')
        expect(readFileSync(target, 'utf8')).toBe(mode === 'partial' ? '{' : canonicalJson(f.source));
      else expect(() => readFileSync(target)).toThrow();
      expect(readFileSync(origin, 'utf8')).toBe(canonicalJson(f.source));
    }),
  );
}

test('historical admitted Work without a retained snapshot is not backfilled from current source', () => {
  const f = fixture();

  try {
    const input = f.prepare('historical', 'user:historical');
    const admit = f.store.admitSuccessorWork.bind(f.store);
    let proposal: Parameters<HostStateStore['admitSuccessorWork']>[0] | undefined;
    f.store.admitSuccessorWork = (request) => {
      proposal = request;
      throw Error('freeze legacy fixture');
    };

    expect(() => admitLocalSessionWork(input)).toThrow(/freeze legacy fixture/);

    if (!proposal) throw new Error('admission did not freeze its successor proposal');
    const reference = requireWorkArtifact(proposal.nextWork, 'admission-source-snapshot');
    const legacy = admit({ ...proposal, nextWork: { ...proposal.nextWork, artifacts: [] } });
    assertCompleteHostSnapshot(legacy);
    unlinkSync(path.join(f.root, reference.path));
    f.store.admitSuccessorWork = admit;
    expect(admitLocalSessionWork(input).host).toEqual(legacy);
    expect(existsSync(path.join(f.root, reference.path))).toBe(false);
    const historicalRows = requireWorkspaceRows(f.store.readWorkspaceSnapshot());
    expect(historicalRows[0]?.work.artifacts).toEqual([]);
  } finally {
    f.close();
  }
});

test('source or retained artifact drift inside Host admission denies the actual transaction', () => {
  for (const mode of ['source', 'artifact']) {
    const f = fixture();

    try {
      const input = f.prepare('drift', 'user:drift');

      const before = f.store.readWorkspaceSnapshot(),
        admit = f.store.admitSuccessorWork.bind(f.store);

      f.store.admitSuccessorWork = (request) => {
        const target =
          mode === 'source'
            ? 'AGENT.sidecar.md'
            : requireWorkArtifact(request.nextWork, 'admission-source-snapshot').path;

        writeFileSync(path.join(f.root, target), 'changed before actual commit');

        return admit(request);
      };

      expect(() => admitLocalSessionWork(input)).toThrow(/snapshot differs|source changed/);
      expect(f.store.readWorkspaceSnapshot()).toEqual(before);
    } finally {
      f.close();
    }
  }
});
