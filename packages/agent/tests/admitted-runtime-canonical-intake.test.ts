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
import { z } from 'zod';

type AdmissionFixture = ReturnType<typeof fixture>;

function writeIntake(f: AdmissionFixture, id: string, options: { authorization?: string; description?: string } = {}) {
  const input = f.prepare(id, 'user:' + id);
  input.intakePath = '.agent/work/' + id + '/raw-intake.json';

  if (options.description !== undefined) input.workItem = { ...input.workItem, description: options.description };

  const rawIntake = {
    schema: 'VidaLocalSessionIntake/v1',
    work_item: input.workItem,
    native_session_handle: input.nativeSessionHandle,
    scope_path: input.scopePath,
    acceptance_path: input.acceptancePath,
    source_authorization_path: options.authorization,
    runtime_code_paths: input.runtimeCodePaths,
    route: input.route,
    risk: input.risk,
    change_kind: input.changeKind,
  };

  const raw = JSON.stringify(rawIntake);
  const rawPath = path.join(f.root, input.intakePath);
  writeFileSync(rawPath, raw);

  return { input, rawIntake, raw, rawPath };
}

function admitIntake(f: AdmissionFixture, id: string, authorization?: string) {
  const source = writeIntake(f, id, authorization === undefined ? {} : { authorization });
  const work = f.admit(source.input).host.work;

  if (!work) throw new Error('Admitted fixture has no Host work');
  const reference = work.artifacts.find((artifact) => artifact.artifact_id === 'local-session-intake');

  if (!reference) throw new Error('Canonical intake artifact is missing');
  const canonicalPath = path.join(f.root, reference.path);
  expect(canonicalPath).not.toBe(source.rawPath);
  expect(readFileSync(source.rawPath, 'utf8')).toBe(source.raw);

  const identity = {
    repository_id: work.binding.repository_id,
    project_ids: work.binding.project_ids,
    integrations_digest: work.binding.integrations_digest,
    work_id: id,
  };

  return { ...source, work, reference, identity, canonicalPath };
}

function readCanonical(file: string) {
  return z.looseObject({ runtime_code_paths: z.array(z.string()) }).parse(JSON.parse(readFileSync(file, 'utf8')));
}

test.each(['runtime', 'context'] as const)(
  'admission normalizes a caller runtime subset into one immutable canonical intake without changing raw input: %s',
  (reader) => {
    const f = fixture(false, true);

    try {
      const { input, rawIntake, raw, rawPath, identity, canonicalPath } = admitIntake(f, 'canonical');
      const normalized = readCanonical(canonicalPath);
      expect(normalized.runtime_code_paths).toEqual([...runtimePackageCodePaths(f.config.runtime.bundle)]);
      expect(normalized.runtime_code_paths).toContain('vida-agent/src/runtime-kernel.ts');
      writeFileSync(rawPath, JSON.stringify({ ...rawIntake, runtime_code_paths: ['vida-agent/bin/scope.ts'] }));
      const readContext = () => readAdmittedSessionExecutionContext(f.root, f.store, 'sample', 'canonical');

      if (reader === 'runtime') {
        expect(assertAdmittedRuntimeWithSingleSnapshot(f.root, f.store, identity).native_session_handle).toBe(
          input.nativeSessionHandle,
        );
      } else {
        const data = readContext();
        expect(data.identity).toEqual(identity);
        expect(data.workItem).toEqual(input.workItem);
        expect(Object.hasOwn(data, 'composition')).toBe(false);
      }

      const configPath = path.join(f.root, 'agent-runtime.config.v1.yaml'),
        originalConfig = readFileSync(configPath, 'utf8');

      writeFileSync(configPath, originalConfig.replace(/config_revision: \d+/, 'config_revision: 2'));
      expect(readContext).toThrow('configuration or project differs');
      writeFileSync(configPath, originalConfig);
      writeFileSync(canonicalPath, raw);
      expect(() => assertAdmittedRuntimeCodeCurrent(f.root, f.store, identity)).toThrow(/intake changed/);
      expect(readContext).toThrow(/intake changed/);
    } finally {
      f.close();
    }
  },
);

test('admitted session intake preserves and validates its optional Source authorization path', () => {
  const f = fixture(false, true);

  try {
    const sourceAuthorizationPath = '.agent/work/source-authorization/authorization.json';

    const { work, reference, rawIntake, canonicalPath } = admitIntake(
      f,
      'source-authorization',
      sourceAuthorizationPath,
    );

    const preserved = readAdmittedSessionIntakeForWork(f.root, work);
    expect('source_authorization_path' in preserved ? preserved.source_authorization_path : undefined).toBe(
      sourceAuthorizationPath,
    );

    function readWith(
      fields: { source_authorization_path: string | number } | { runtime_code_paths: (string | number)[] | null },
    ) {
      const bytes = Buffer.from(JSON.stringify({ ...rawIntake, ...fields }));
      writeFileSync(canonicalPath, bytes);

      const updatedWork = {
        ...work,
        artifacts: work.artifacts.map((artifact) =>
          artifact === reference ? { ...artifact, sha256: createHash('sha256').update(bytes).digest('hex') } : artifact,
        ),
      };

      return readAdmittedSessionIntakeForWork(f.root, updatedWork);
    }

    for (const invalid of ['', 42] as const) {
      expect(() => readWith({ source_authorization_path: invalid })).toThrow(
        'admitted local session intake Source authorization path is invalid',
      );
    }

    for (const paths of [[], ['Z', 'a', '𐀀', '\uE000']]) {
      expect(readWith({ runtime_code_paths: paths }).runtime_code_paths).toEqual(paths);
    }

    for (const paths of [
      null,
      [42],
      [''],
      ['a', 'a'],
      ['a', 'Z'],
      ['a//b'],
      ['a/'],
      ['/a'],
      ['a\\b'],
      ['./a'],
      ['a/../b'],
    ]) {
      expect(() => readWith({ runtime_code_paths: paths })).toThrow(
        'admitted local session intake identity or protected runtime path inventory differs',
      );
    }
  } finally {
    f.close();
  }
});

test('admitted runtime guard denies a stale-inventory intake with no successor or continuation join', () => {
  const f = fixture(false, true);

  try {
    const { identity, canonicalPath } = admitIntake(f, 'stale-inventory');
    const intake = readCanonical(canonicalPath);
    const runtimeCodePaths = intake.runtime_code_paths;

    const stale = runtimeCodePaths.filter(
      (entry) => entry !== 'vida-agent/src/orchestration/historical-corrective-rebind.ts',
    );

    expect(stale.length).toBe(runtimeCodePaths.length - 1);
    const bytes = Buffer.from(JSON.stringify({ ...intake, runtime_code_paths: stale }));
    writeFileSync(canonicalPath, bytes);

    const row = f.database
      .query<{ payload: string }, string>(
        "SELECT payload FROM agent_host_state WHERE kind='work' AND json_extract(payload,'$.binding.lifecycle_work_id')=?",
      )
      .get('stale-inventory');

    if (row === null) throw new Error('Stored work row is missing');

    const stored = z
      .looseObject({ artifacts: z.array(z.looseObject({ artifact_id: z.string(), sha256: z.string() })) })
      .parse(JSON.parse(row.payload));

    const intakeRefs = stored.artifacts.filter((artifact) => artifact.artifact_id === 'local-session-intake');
    expect(intakeRefs).toHaveLength(1);
    intakeRefs[0]!.sha256 = createHash('sha256').update(bytes).digest('hex');

    const update = f.database
      .query(
        "UPDATE agent_host_state SET payload=?,digest=? WHERE kind='work' AND json_extract(payload,'$.binding.lifecycle_work_id')=?",
      )
      .run(canonicalJson(stored), canonicalJsonDigest(stored), identity.work_id);

    expect(update.changes).toBe(1);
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
    const { input, raw, rawPath } = writeIntake(f, 'oversized-canonical', { description: 'x'.repeat(30000) });
    expect(Buffer.byteLength(raw)).toBeLessThanOrEqual(32768);
    expect(() => f.admit(input)).toThrow(/canonical local session intake exceeds/);
    expect(() =>
      readFileSync(path.join(f.root, '.agent/work/oversized-canonical/local-session-intake.v1.json')),
    ).toThrow(/ENOENT/);
    expect(readFileSync(rawPath, 'utf8')).toBe(raw);
    expect(f.store.readWorkspaceSnapshot().work).toHaveLength(0);
  } finally {
    f.close();
  }
});
