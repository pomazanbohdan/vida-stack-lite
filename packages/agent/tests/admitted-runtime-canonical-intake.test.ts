import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { canonicalJson, canonicalJsonDigest } from '../src/contracts/public-ingress.js';
import { runtimePackageCodePaths } from '../src/config/runtime-config.js';
import {
  assertAdmittedRuntimeCodeCurrent,
  readAdmittedSessionExecutionContext,
  readAdmittedSessionIntakeForWork,
} from '../src/orchestration/admitted-session-execution.js';
import { assertAdmittedRuntimeWithSingleSnapshot } from './helpers/admitted-runtime-snapshot-observer.js';
import { createAutomaticWorkAdmissionFixture as fixture } from './helpers/automatic-work-admission-fixture.js';
import { isObjectValue, isStringValue } from '../src/contracts/predicate-primitives.ts';

test.each(['runtime', 'context'] as const)(
  'admission normalizes a caller runtime subset into one immutable canonical intake without changing raw input: %s',
  (reader) => {
    const f = fixture(false, true);

    try {
      const input = f.prepare('canonical', 'user:canonical');
      input.intakePath = '.agent/work/canonical/raw-intake.json';

      const rawIntake = {
        schema: 'VidaLocalSessionIntake/v1',
        work_item: input.workItem,
        native_session_handle: input.nativeSessionHandle,
        scope_path: input.scopePath,
        acceptance_path: input.acceptancePath,
        runtime_code_paths: input.runtimeCodePaths,
        route: input.route,
        risk: input.risk,
        change_kind: input.changeKind,
      };

      const raw = JSON.stringify(rawIntake);
      writeFileSync(path.join(f.root, input.intakePath), raw);
      const result = f.admit(input);

      if (result.host.work === null) throw new Error('Admitted fixture has no Host work');
      const reference = result.host.work.artifacts.find((artifact) => artifact.artifact_id === 'local-session-intake');

      if (reference === undefined) throw new Error('Canonical intake artifact is missing');
      expect(reference.path).not.toBe(input.intakePath);
      const normalized: unknown = JSON.parse(readFileSync(path.join(f.root, reference.path), 'utf8'));

      if (normalized === null || !isObjectValue(normalized) || !('runtime_code_paths' in normalized))
        throw new Error('Canonical intake inventory is missing');
      expect(normalized.runtime_code_paths).toEqual(runtimePackageCodePaths(f.config.runtime.bundle));
      expect(normalized.runtime_code_paths).toContain('vida-agent/src/runtime-kernel.ts');
      expect(readFileSync(path.join(f.root, input.intakePath), 'utf8')).toBe(raw);
      // The successful runtime/context checks also prove that subsequent caller
      // input changes cannot replace the protected canonical intake.
      writeFileSync(
        path.join(f.root, input.intakePath),
        JSON.stringify({ ...rawIntake, runtime_code_paths: ['vida-agent/bin/scope.ts'] }),
      );

      const work = result.host.work,
        identity = {
          repository_id: work.binding.repository_id,
          project_ids: work.binding.project_ids,
          integrations_digest: work.binding.integrations_digest,
          work_id: 'canonical',
        };

      if (reader === 'runtime') {
        expect(assertAdmittedRuntimeWithSingleSnapshot(f.root, f.store, identity).native_session_handle).toBe(
          input.nativeSessionHandle,
        );
      } else {
        const data = readAdmittedSessionExecutionContext(f.root, f.store, 'sample', 'canonical');
        expect(data.identity).toEqual(identity);
        expect(data.workItem).toEqual(input.workItem);
        expect(Object.hasOwn(data, 'composition')).toBe(false);
      }

      const configPath = path.join(f.root, 'agent-runtime.config.v1.yaml'),
        originalConfig = readFileSync(configPath, 'utf8');

      writeFileSync(configPath, originalConfig.replace(/config_revision: \d+/, 'config_revision: 2'));
      expect(() => readAdmittedSessionExecutionContext(f.root, f.store, 'sample', 'canonical')).toThrow(
        'configuration or project differs',
      );
      writeFileSync(configPath, originalConfig);
      writeFileSync(path.join(f.root, reference.path), raw);
      expect(() => assertAdmittedRuntimeCodeCurrent(f.root, f.store, identity)).toThrow(/intake changed/);
      expect(() => readAdmittedSessionExecutionContext(f.root, f.store, 'sample', 'canonical')).toThrow(
        /intake changed/,
      );
    } finally {
      f.close();
    }
  },
);

test('admitted session intake preserves and validates its optional Source authorization path', () => {
  const f = fixture(false, true);

  try {
    const input = f.prepare('source-authorization', 'user:source-authorization');
    input.intakePath = '.agent/work/source-authorization/raw-intake.json';
    const sourceAuthorizationPath = '.agent/work/source-authorization/authorization.json';

    const rawIntake = {
      schema: 'VidaLocalSessionIntake/v1',
      work_item: input.workItem,
      native_session_handle: input.nativeSessionHandle,
      scope_path: input.scopePath,
      acceptance_path: input.acceptancePath,
      source_authorization_path: sourceAuthorizationPath,
      runtime_code_paths: input.runtimeCodePaths,
      route: input.route,
      risk: input.risk,
      change_kind: input.changeKind,
    };

    writeFileSync(path.join(f.root, input.intakePath), JSON.stringify(rawIntake));
    const result = f.admit(input);

    if (result.host.work === null) throw new Error('Admitted fixture has no Host work');

    const work = result.host.work,
      reference = work.artifacts.find((artifact) => artifact.artifact_id === 'local-session-intake');

    if (reference === undefined) throw new Error('Canonical intake artifact is missing');
    const preserved = readAdmittedSessionIntakeForWork(f.root, work);
    expect('source_authorization_path' in preserved ? preserved.source_authorization_path : undefined).toBe(
      sourceAuthorizationPath,
    );

    for (const invalid of ['', 42] as const) {
      const bytes = Buffer.from(JSON.stringify({ ...rawIntake, source_authorization_path: invalid }));
      writeFileSync(path.join(f.root, reference.path), bytes);

      const invalidWork = {
        ...work,
        artifacts: work.artifacts.map((artifact) =>
          artifact === reference ? { ...artifact, sha256: createHash('sha256').update(bytes).digest('hex') } : artifact,
        ),
      };

      expect(() => readAdmittedSessionIntakeForWork(f.root, invalidWork)).toThrow(
        'admitted local session intake Source authorization path is invalid',
      );
    }
  } finally {
    f.close();
  }
});

test('admitted runtime guard denies a stale-inventory intake with no successor or continuation join', () => {
  const f = fixture(false, true);

  try {
    const input = f.prepare('stale-inventory', 'user:stale-inventory');
    input.intakePath = '.agent/work/stale-inventory/raw-intake.json';
    writeFileSync(
      path.join(f.root, input.intakePath),
      JSON.stringify({
        schema: 'VidaLocalSessionIntake/v1',
        work_item: input.workItem,
        native_session_handle: input.nativeSessionHandle,
        scope_path: input.scopePath,
        acceptance_path: input.acceptancePath,
        runtime_code_paths: input.runtimeCodePaths,
        route: input.route,
        risk: input.risk,
        change_kind: input.changeKind,
      }),
    );
    const result = f.admit(input);

    if (result.host.work === null) throw new Error('Admitted fixture has no Host work');

    const work = result.host.work,
      identity = {
        repository_id: work.binding.repository_id,
        project_ids: work.binding.project_ids,
        integrations_digest: work.binding.integrations_digest,
        work_id: 'stale-inventory',
      },
      reference = work.artifacts.find((artifact) => artifact.artifact_id === 'local-session-intake');

    if (reference === undefined) throw new Error('Canonical intake artifact is missing');
    // Prior-bundle inventory: live inventory minus the successor module.
    // Only the artifact SHA is refreshed; no join record exists.

    const intake: unknown = JSON.parse(readFileSync(path.join(f.root, reference.path), 'utf8'));

    if (!isObjectValue(intake) || intake === null || Array.isArray(intake))
      throw new Error('Canonical intake is missing');

    const rawRuntimeCodePaths: unknown = Object.getOwnPropertyDescriptor(intake, 'runtime_code_paths')?.value;

    if (!Array.isArray(rawRuntimeCodePaths)) throw new Error('Canonical intake runtime paths are missing');

    const runtimeCodePaths: string[] = [];

    for (const entry of rawRuntimeCodePaths) {
      if (!isStringValue(entry)) throw new Error('Canonical intake runtime path is invalid');
      runtimeCodePaths.push(entry);
    }

    const stale = runtimeCodePaths.filter(
      (entry) => entry !== 'vida-agent/src/orchestration/historical-corrective-rebind.ts',
    );

    expect(stale.length).toBe(runtimeCodePaths.length - 1);
    const bytes = Buffer.from(JSON.stringify({ ...intake, runtime_code_paths: stale }));
    writeFileSync(path.join(f.root, reference.path), bytes);

    const row = f.database
      .query<{ payload: string }, string>(
        "SELECT payload FROM agent_host_state WHERE kind='work' AND json_extract(payload,'$.binding.lifecycle_work_id')=?",
      )
      .get('stale-inventory');

    if (row === null) throw new Error('Stored work row is missing');

    const stored: unknown = JSON.parse(row.payload);

    if (!isObjectValue(stored) || stored === null || Array.isArray(stored))
      throw new Error('Stored work payload is missing');

    const artifacts: unknown = Object.getOwnPropertyDescriptor(stored, 'artifacts')?.value;

    if (!Array.isArray(artifacts)) throw new Error('Stored work artifacts are missing');

    for (const artifact of artifacts) {
      if (!isObjectValue(artifact) || artifact === null || Array.isArray(artifact)) continue;

      if (Object.getOwnPropertyDescriptor(artifact, 'artifact_id')?.value === 'local-session-intake')
        Reflect.set(artifact, 'sha256', createHash('sha256').update(bytes).digest('hex'));
    }

    f.database
      .query(
        "UPDATE agent_host_state SET payload=?,digest=? WHERE kind='work' AND json_extract(payload,'$.binding.lifecycle_work_id')=?",
      )
      .run(canonicalJson(stored), canonicalJsonDigest(stored), 'stale-inventory');
    expect(() => assertAdmittedRuntimeCodeCurrent(f.root, f.store, identity)).toThrow(
      /admitted runtime inventory differs/,
    );
  } finally {
    f.close();
  }
});

test('admission rejects a canonical intake that normalization expands beyond the reader limit', () => {
  const f = fixture(false, true);

  try {
    const input = f.prepare('oversized-canonical', 'user:oversized-canonical');
    input.intakePath = '.agent/work/oversized-canonical/raw-intake.json';
    input.workItem = { ...input.workItem, description: 'x'.repeat(30000) };

    const raw = JSON.stringify({
      schema: 'VidaLocalSessionIntake/v1',
      work_item: input.workItem,
      native_session_handle: input.nativeSessionHandle,
      scope_path: input.scopePath,
      acceptance_path: input.acceptancePath,
      runtime_code_paths: input.runtimeCodePaths,
      route: input.route,
      risk: input.risk,
      change_kind: input.changeKind,
    });

    expect(Buffer.byteLength(raw)).toBeLessThanOrEqual(32768);
    writeFileSync(path.join(f.root, input.intakePath), raw);
    expect(() => f.admit(input)).toThrow(/canonical local session intake exceeds/);
    expect(() =>
      readFileSync(path.join(f.root, '.agent/work/oversized-canonical/local-session-intake.v1.json')),
    ).toThrow();
    expect(f.store.readWorkspaceSnapshot().work).toHaveLength(0);
  } finally {
    f.close();
  }
});
