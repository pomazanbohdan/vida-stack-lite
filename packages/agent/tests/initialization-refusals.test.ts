import { initUsage } from '../bin/cli-command-contracts.ts';
import { expect, spyOn, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as safeRepositoryAccess from '../src/config/safe-repository-access.ts';
import { initializeProjectFromBundle } from '../bin/init-core.ts';
import { expectAsyncReturned, expectRejection, rejectionReason } from './helpers/expect-rejection.ts';
import { completeOwnedCleanup } from '../tooling/owned-cleanup-completion.ts';
import {
  source,
  fixture,
  integrationOutputs,
  compareNames,
  firstPathSegment,
  v8CoverageTest,
  parseJsonRecord,
  arrayField,
  run,
  init,
  initializationOutcomeUnknown,
  useInitializationBundle,
} from './helpers/initialization-fixture.ts';

useInitializationBundle();

v8CoverageTest(
  'each pre-existing integration file or receipt makes the entire invocation read-only',
  async (budget) => {
    for (const existing of [...integrationOutputs, '.agent/runtime-initialization.v1.json']) {
      await mkdir(path.dirname(path.join(fixture.root, existing)), { recursive: true });
      await writeFile(path.join(fixture.root, existing), 'owner bytes');
      const result = await init(budget);
      expect(result.exitCode).toBe(1);
      expect(
        arrayField(parseJsonRecord(result.stderr, 'initialization error'), 'existing', 'initialization error'),
      ).toEqual([existing]);
      expect(await readFile(path.join(fixture.root, existing), 'utf8')).toBe('owner bytes');
      expect((await readdir(fixture.root)).sort(compareNames)).toEqual(
        [firstPathSegment(existing), 'tools'].sort(compareNames),
      );
      await rm(path.join(fixture.root, firstPathSegment(existing)), {
        recursive: true,
        force: true,
      });
    }
  },
  30_000,
);

test('pending initialization intent changed at the final resume guard prevents canonical receipt publication', async () => {
  const projectRoot = await mkdtemp(path.join(tmpdir(), 'portable-runtime-init-pending-cas-'));
  let completed = false;

  try {
    const request = {
      projectRoot,
      repository: 'different-repository',
      projectMappings: ['different-project'],
    } as const;

    const initialized = await expectAsyncReturned(() => initializeProjectFromBundle(request, source));
    expect(initialized.status).toBe('initialized');
    const receiptPath = path.join(projectRoot, '.agent/runtime-initialization.v1.json');
    const pendingPath = path.join(projectRoot, '.agent/runtime-initialization.pending.v1.json');
    const archiveDirectory = path.join(projectRoot, '.agent/initialization-provenance');
    const [archiveName] = await readdir(archiveDirectory);

    if (!archiveName) throw new Error('Initialization did not archive its pending intent.');
    const archivePath = path.join(archiveDirectory, archiveName);
    const pendingIntent = await readFile(archivePath);
    await rm(archivePath);
    await writeFile(pendingPath, pendingIntent);
    await rm(receiptPath);

    const ownerBytes = await Promise.all(
      integrationOutputs.map(async (output) => ({ output, bytes: await readFile(path.join(projectRoot, output)) })),
    );

    const originalRequire = safeRepositoryAccess.requireSafeRepositoryAccess;

    const accessSpy = spyOn(safeRepositoryAccess, 'requireSafeRepositoryAccess').mockImplementation((accessRoot) => {
      const nativeAccess = originalRequire(accessRoot);

      if (path.resolve(accessRoot) !== path.resolve(projectRoot)) return nativeAccess;

      return {
        ...nativeAccess,
        prepareExclusiveCreation: async () => {
          const creator = await nativeAccess.prepareExclusiveCreation();
          await writeFile(pendingPath, Buffer.concat([await readFile(pendingPath), Buffer.from('\n')]));

          return creator;
        },
      };
    });

    let failure: { error: unknown } | undefined;

    try {
      await expectRejection(
        initializeProjectFromBundle({ ...request, reconcileExisting: true }, source),
        'Pending initialization intent changed during resume',
      );
      expect(await readFile(pendingPath)).toEqual(Buffer.concat([pendingIntent, Buffer.from('\n')]));
      expect(await rejectionReason(readFile(receiptPath))).toMatchObject({ code: 'ENOENT' });

      for (const { output, bytes } of ownerBytes) {
        expect(await readFile(path.join(projectRoot, output))).toEqual(bytes);
      }

      completed = true;
    } catch (error) {
      failure = { error };
      throw error;
    } finally {
      completeOwnedCleanup(
        [
          () => {
            accessSpy.mockRestore();

            return undefined;
          },
        ],
        failure,
      );
    }
  } finally {
    if (completed) await rm(projectRoot, { recursive: true, force: true });
    else console.error(`Retained failed pending CAS fixture: ${projectRoot}`);
  }
}, 20_000);

v8CoverageTest(
  'malformed template and invalid generated configuration fail before output',
  async (budget) => {
    for (const content of [
      fixture.originalTemplate + '\nunknown: true\n',
      fixture.originalTemplate.replace('{{REPOSITORY}}', '{{UNKNOWN}}'),
      fixture.originalTemplate.replace('sidecar: AGENT.sidecar.md', 'sidecar: missing.md'),
    ]) {
      await writeFile(path.join(fixture.bundle, 'templates/agent-runtime.config.template.v1.yaml'), content);
      const result = await init(budget);
      expect(result.exitCode).toBe(1);
      expect(await readdir(fixture.root)).toEqual(['tools']);
    }
  },
  30_000,
);

v8CoverageTest(
  'configured instructions must exist in the copied bundle before initialization writes',
  async (budget) => {
    const instruction = path.join(fixture.bundle, 'instructions/development-lifecycle.md');
    const content = await readFile(instruction);
    await rm(instruction);

    try {
      const result = await init(budget);
      expect(result.exitCode).toBe(1);
    } finally {
      if (!initializationOutcomeUnknown()) await writeFile(instruction, content);
    }

    expect(await readdir(fixture.root)).toEqual(['tools']);
  },
  30_000,
);

v8CoverageTest(
  'unsupported native write capability, tenant input and malformed identity produce no outputs',
  async (budget) => {
    const disabled = await init(budget, [], { FS_SAFE_NATIVE_MODE: 'off' });
    expect(disabled.exitCode).toBe(1);

    expect(await readdir(fixture.root)).toEqual(['tools']);

    const cases = [
      { project: 'valid-project', extra: ['--tenant', 'forbidden'], reason: initUsage },
      { project: 'Uppercase', extra: [], reason: 'Project id must be a lowercase slug' },
    ];

    for (const { project, extra, reason } of cases) {
      const result = await run(budget, [
        path.join(fixture.bundle, 'bin/init.ts'),
        '--project-root',
        fixture.root,
        '--repository',
        'valid-repository',
        '--project',
        project,
        ...extra,
      ]);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(reason);
      expect(await readdir(fixture.root)).toEqual(['tools']);
    }
  },
  30_000,
);

v8CoverageTest('reparse receipt ancestors fail without writing any root integration file', async (budget) => {
  const outside = await mkdtemp(path.join(tmpdir(), 'portable-init-outside-'));

  try {
    await symlink(outside, path.join(fixture.root, '.agent'), process.platform === 'win32' ? 'junction' : 'dir');
    const result = await init(budget);
    expect(result.exitCode).toBe(1);
    expect((await readdir(fixture.root)).sort(compareNames)).toEqual(['.agent', 'tools']);
    expect(await readdir(outside)).toEqual([]);
  } finally {
    if (!initializationOutcomeUnknown()) {
      await rm(path.join(fixture.root, '.agent'), { force: true, recursive: true });
      await rm(outside, { force: true, recursive: true });
    }
  }
});
