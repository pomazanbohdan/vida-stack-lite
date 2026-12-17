// Shared host-state fixture lifecycle state and hooks for tests/bun/host-state.test.ts.
// Moved state variables are exported live bindings so test bodies observe per-test updates.
// The three fixture-held variables (store, database, preserveHostFixtureRoot) remain in the test
// file; hooks mirror them through accessors and write mirrors back at every exit path.

import { afterEach, beforeAll, beforeEach } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HostStateStore, openHostStateDatabase, type WorkIdentity } from '../../src/host-state.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.ts';
import { configuredTestContext } from '../configured-context.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { loadRuntimeConfig } from '../../src/config/runtime-config.ts';

export const workspace = 'a'.repeat(64);

export const runtimeConfigPrefix = (value: string): string => {
  const cleaned = value.toUpperCase().replace(/[^A-Z0-9]/g, '');

  return /^[A-Z]/.test(cleaned) ? cleaned : `P${cleaned}`;
};

export const bundleRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const identity = {
  repository_id: 'project-repository',
  project_ids: ['project'],
  integrations_digest: 'e'.repeat(64),
  work_id: 'work',
} satisfies WorkIdentity;

export let root!: string;
export let configuredInstructionRoot!: string;

type HostFixtureInputs = { instructions: Buffer; sidecar: Buffer; runtimeTemplate: string };

let hostFixtureInputs!: HostFixtureInputs;

export let databasePath!: string;

export const handles: Database[] = [];
export const admittedHostDatabases = new WeakSet<Database>();
export const children: import('node:child_process').ChildProcess[] = [];
export const producerRoots: string[] = [];
export const failedProducerRoots = new Set<string>();

export let sourceLeaseConfig: ReturnType<typeof loadRuntimeConfig>;

export function firstOf<T>(values: readonly T[], label: string): T {
  const first = values[0];

  if (first === undefined) throw new Error(`${label} fixture is missing`);

  return first;
}

export type HostStateFixtureHookAccessors = {
  getStore: () => HostStateStore;
  setStore: (store: HostStateStore) => void;
  getDatabase: () => Database;
  setDatabase: (database: Database) => void;
  getPreserveHostFixtureRoot: () => boolean | 'expected UNKNOWN' | 'case failed or timed out';
  setPreserveHostFixtureRoot: (value: boolean | 'expected UNKNOWN' | 'case failed or timed out') => void;
};

export function registerHostStateFixtureHooks(accessors: HostStateFixtureHookAccessors): void {
  const { getStore, setStore, getDatabase, setDatabase, getPreserveHostFixtureRoot, setPreserveHostFixtureRoot } =
    accessors;

  beforeAll(() => {
    configuredInstructionRoot = configuredTestContext().repositoryRoot;
    hostFixtureInputs = {
      instructions: readFileSync(path.join(configuredInstructionRoot, 'AGENTS.md')),
      sidecar: readFileSync(path.join(configuredInstructionRoot, 'AGENT.sidecar.md')),
      runtimeTemplate: readFileSync(path.join(bundleRoot, 'templates/agent-runtime.config.template.v1.yaml'), 'utf8'),
    };
  });

  beforeEach(async () => {
    let store = getStore();
    let database = getDatabase();
    let preserveHostFixtureRoot = getPreserveHostFixtureRoot();
    preserveHostFixtureRoot = false;
    root = await mkdtemp(path.join(tmpdir(), 'host-state-'));

    try {
      writeFileSync(path.join(root, 'AGENTS.md'), hostFixtureInputs.instructions);
      writeFileSync(path.join(root, 'AGENT.sidecar.md'), hostFixtureInputs.sidecar);
      const policyRoot = path.join(root, 'docs/agent-instructions');
      mkdirSync(policyRoot, { recursive: true });
      writeFileSync(
        path.join(policyRoot, 'documentation-policy.v1.json'),
        JSON.stringify(
          {
            schema: 'DocumentationPolicy/v1',
            policy_id: 'host-state-test-documentation',
            project_id: firstOf(identity.project_ids, 'fixture project identity'),
            source_path: 'docs/agent-instructions/documentation-policy.v1.json',
            owner: 'project:host-state-test',
            required: true,
            canonical_roots: ['docs/agent-instructions'],
            map_paths: ['docs/agent-instructions/index.md'],
            excluded_roots: ['.agent', '.planning'],
            changelog_required: false,
            changelog_path: null,
            relations: ['documents'],
            updated_at: '2026-10-13T00:00:00.000Z',
          },
          null,
          2,
        ) + '\n',
      );
      writeFileSync(path.join(policyRoot, 'index.md'), '# Fixture documentation map\n');

      const runtimeTemplate = hostFixtureInputs.runtimeTemplate
        .replaceAll('{{REPOSITORY}}', identity.repository_id)
        .replaceAll('{{REPOSITORY_PREFIX}}', runtimeConfigPrefix(identity.repository_id))
        .replaceAll('{{PROJECT}}', firstOf(identity.project_ids, 'project identity'))
        .replaceAll('{{PRODUCT_PREFIX}}', runtimeConfigPrefix(firstOf(identity.project_ids, 'project identity')))
        .replaceAll('{{BUNDLE}}', 'vida-agent');

      writeFileSync(path.join(root, 'agent-runtime.config.v1.yaml'), runtimeTemplate);
      // The configured development-lifecycle source is package-owned and is resolved through runtimePackageAccess.
      sourceLeaseConfig = loadRuntimeConfig(root);
      databasePath = path.join(root, 'authority.db');
      database = openHostStateDatabase(root, 'authority.db', workspace);
      admittedHostDatabases.add(database);
      handles.push(database);
      store = new HostStateStore(database, workspace);
    } catch (error) {
      preserveHostFixtureRoot = true;
      throw error;
    } finally {
      setStore(store);
      setDatabase(database);
      setPreserveHostFixtureRoot(preserveHostFixtureRoot);
    }
  });

  afterEach(async () => {
    let preserveHostFixtureRoot = getPreserveHostFixtureRoot();

    try {
      identity.integrations_digest = 'e'.repeat(64);

      for (const child of children.splice(0)) if (child.exitCode === null) child.kill();

      for (const handle of handles.splice(0)) {
        if (admittedHostDatabases.has(handle)) closeWorkspaceDatabaseWithAdmission(handle);
        else handle.close();
      }

      for (const fixtureRoot of producerRoots.splice(0)) {
        if (
          path.dirname(fixtureRoot) !== path.resolve(tmpdir()) ||
          !path.basename(fixtureRoot).startsWith('vida-producer-')
        )
          throw new Error('unsafe producer fixture cleanup');

        if (failedProducerRoots.delete(fixtureRoot)) {
          console.error('Failed producer fixture retained: ' + fixtureRoot);
          continue;
        }

        try {
          await rm(fixtureRoot, { recursive: true, force: true });
        } catch (error) {
          if (!(error instanceof Error) || !('code' in error) || error.code !== 'EBUSY') throw error;
          console.error('Closed producer fixture retained (OS EBUSY): ' + fixtureRoot);
        }
      }

      const relative = path.relative(path.resolve(tmpdir()), path.resolve(root));

      if (!relative.startsWith('host-state-') || relative.includes(path.sep)) throw new Error('unsafe scratch cleanup');

      if (preserveHostFixtureRoot) {
        const reason = isStringValue(preserveHostFixtureRoot) ? preserveHostFixtureRoot : 'setup failed';
        preserveHostFixtureRoot = false;
        console.error(`Host fixture ${reason}; scratch root retained: ${root}`);

        return;
      }

      await rm(root, { recursive: true, force: true });
    } finally {
      setPreserveHostFixtureRoot(preserveHostFixtureRoot);
    }
  });
}
