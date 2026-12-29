import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { stringify as stringifyYaml } from 'yaml';
import { parseRuntimeConfigYaml } from '../src/config/runtime-config.ts';
import { PROJECT_CONFIGURATION_PATHS, STORAGE_ADMISSION_GATE_FILE } from '../src/config/project-paths.ts';
import { validateRuntimeInitializationReceipt } from '../src/config/runtime-initialization-receipt-validation.ts';
import { initializeProjectFromBundle } from '../bin/init-core.ts';
import { expectAsyncReturned, expectRejection, rejectionReason } from './helpers/expect-rejection.ts';
import {
  source,
  fixture,
  integrationOutputs,
  compareNames,
  v8CoverageTest,
  hash,
  parseJsonRecord,
  stringField,
  readInitializationReceipt,
  run,
  init,
  useInitializationBundle,
} from './helpers/initialization-fixture.ts';

useInitializationBundle();

v8CoverageTest(
  'invalid legacy pending is denied before creating admission state',
  async (budget) => {
    await mkdir(path.join(fixture.root, '.agent'), { recursive: true });
    const pending = path.join(fixture.root, '.agent/runtime-initialization.pending.v1.json');
    const bytes = '{"schema":"RuntimeInitialization/v1","version":1}';
    await writeFile(pending, bytes);
    const result = await init(budget, ['--reconcile-existing']);
    expect(result.exitCode).not.toBe(0);
    expect(await readFile(pending, 'utf8')).toBe(bytes);
    expect((await readdir(fixture.root)).sort()).toEqual(['.agent', 'tools']);
    expect(await readdir(path.join(fixture.root, '.agent'))).toEqual(['runtime-initialization.pending.v1.json']);
  },
  30_000,
);

async function assertForeignReceiptRefused(
  receiptPath: string,
  canonicalReceipt: Buffer,
  reconcile: () => ReturnType<typeof initializeProjectFromBundle>,
) {
  const foreignReceipt = JSON.stringify({
    ...parseJsonRecord(canonicalReceipt.toString('utf8'), 'initialization receipt'),
    repository_id: 'foreign-repository',
  });

  await writeFile(receiptPath, foreignReceipt);
  await expectRejection(reconcile(), 'Existing initialization receipt differs');
  expect(await readFile(receiptPath, 'utf8')).toBe(foreignReceipt);
  await writeFile(receiptPath, canonicalReceipt);
}

test('direct initialization validates existing bindings and resumes the same pending receipt with and without its canonical receipt', async () => {
  const projectRoot = await mkdtemp(path.join(tmpdir(), 'portable-runtime-init-core-'));

  const request = {
    projectRoot,
    repository: 'different-repository',
    projectMappings: ['second-project=nested', 'different-project=.'],
  } as const;

  let completed = false;

  try {
    await mkdir(path.join(projectRoot, 'nested'));
    const initialized = await expectAsyncReturned(() => initializeProjectFromBundle(request, source));
    expect(initialized.status).toBe('initialized');

    const reconcile = () => initializeProjectFromBundle({ ...request, reconcileExisting: true }, source);
    const existing = await expectAsyncReturned(reconcile);

    expect(existing).toMatchObject({
      status: 'existing',
      receipt: '.agent/runtime-initialization.v1.json',
    });

    const beforeDeniedReconciliation = await Promise.all(
      integrationOutputs.map(async (output) => [output, await readFile(path.join(projectRoot, output))] as const),
    );

    await expectRejection(
      initializeProjectFromBundle({ ...request, repository: 'foreign-repository', reconcileExisting: true }, source),
      'Existing configuration does not match',
    );

    for (const [output, before] of beforeDeniedReconciliation) {
      expect(await readFile(path.join(projectRoot, output))).toEqual(before);
    }

    const receiptPath = path.join(projectRoot, '.agent/runtime-initialization.v1.json');
    const pendingPath = path.join(projectRoot, '.agent/runtime-initialization.pending.v1.json');
    const archiveDirectory = path.join(projectRoot, '.agent/initialization-provenance');
    const [archiveName] = await readdir(archiveDirectory);

    if (!archiveName) throw new Error('Initialization did not archive its pending intent.');
    const archivePath = path.join(archiveDirectory, archiveName);
    const archivedIntent = await readFile(archivePath);
    const canonicalReceipt = await readFile(receiptPath);

    await assertForeignReceiptRefused(receiptPath, canonicalReceipt, reconcile);
    await writeFile(pendingPath, archivedIntent);
    await rm(archivePath);

    await expectRejection(initializeProjectFromBundle(request, source), 'partial_not_ready');
    expect(await readFile(pendingPath)).toEqual(archivedIntent);
    expect(await readFile(receiptPath)).toEqual(canonicalReceipt);

    const withReceipt = await expectAsyncReturned(reconcile);

    expect(withReceipt.status).toBe('resumed_initialization');
    expect(await rejectionReason(readFile(pendingPath))).toMatchObject({ code: 'ENOENT' });
    expect(await readFile(receiptPath)).toEqual(canonicalReceipt);

    await writeFile(pendingPath, archivedIntent);
    await rm(archivePath);
    await rm(receiptPath);

    const withoutReceipt = await expectAsyncReturned(reconcile);

    expect(withoutReceipt.status).toBe('resumed_initialization');
    const receiptValue: unknown = JSON.parse(await readFile(receiptPath, 'utf8'));
    const rawSchema = await readFile(path.join(source, 'schemas/runtime-initialization.v1.schema.json'), 'utf8');
    expect(validateRuntimeInitializationReceipt(receiptValue, rawSchema)).toMatchObject({
      provenance: 'generated',
      workspace_binding_status: 'pending',
    });
    expect(await rejectionReason(readFile(pendingPath))).toMatchObject({ code: 'ENOENT' });

    await rm(receiptPath);
    const sidecarPath = path.join(projectRoot, 'AGENT.sidecar.md');
    const ownerSidecar = Buffer.concat([await readFile(sidecarPath), Buffer.from('\nProject-owned note.\n')]);
    await writeFile(sidecarPath, ownerSidecar);

    const adopted = await expectAsyncReturned(reconcile);

    expect(adopted.status).toBe('reconciled_existing');
    expect(await readFile(sidecarPath)).toEqual(ownerSidecar);
    const adoptedValue: unknown = JSON.parse(await readFile(receiptPath, 'utf8'));
    expect(validateRuntimeInitializationReceipt(adoptedValue, rawSchema)).toMatchObject({
      provenance: 'adopted_existing',
    });
    completed = true;
  } finally {
    if (completed) await rm(projectRoot, { recursive: true, force: true });
    else console.error(`Retained failed init-core fixture: ${projectRoot}`);
  }
}, 20_000);

test('explicit recovery recreates missing generated outputs and the documentation policy directory', async () => {
  const projectRoot = await mkdtemp(path.join(tmpdir(), 'portable-runtime-init-recovery-'));

  const request = {
    projectRoot,
    repository: 'different-repository',
    projectMappings: ['different-project'],
  } as const;

  let completed = false;

  try {
    const initialized = await expectAsyncReturned(() => initializeProjectFromBundle(request, source));
    expect(initialized.status).toBe('initialized');

    const agentsPath = path.join(projectRoot, 'AGENTS.md');
    const sidecarPath = path.join(projectRoot, 'AGENT.sidecar.md');
    const configPath = path.join(projectRoot, 'agent-runtime.config.v1.yaml');
    const policyPath = path.join(projectRoot, 'docs/agent-instructions/documentation-policy.v1.json');
    const receiptPath = path.join(projectRoot, '.agent/runtime-initialization.v1.json');
    const pendingPath = path.join(projectRoot, '.agent/runtime-initialization.pending.v1.json');
    const archiveDirectory = path.join(projectRoot, '.agent/initialization-provenance');
    const [archiveName] = await readdir(archiveDirectory);

    if (!archiveName) throw new Error('Initialization did not archive its pending intent.');

    const originalAgents = await readFile(agentsPath);
    const originalSidecar = await readFile(sidecarPath);
    const originalConfig = await readFile(configPath);
    const originalPolicy = await readFile(policyPath);
    const originalReceipt = await readInitializationReceipt(receiptPath);
    const archivePath = path.join(archiveDirectory, archiveName);
    const archivedIntent = await readFile(archivePath);

    await writeFile(pendingPath, archivedIntent);
    await rm(archivePath);
    await rm(receiptPath);
    await rm(agentsPath);
    await rm(path.join(projectRoot, 'docs'), { recursive: true, force: true });

    const config = parseRuntimeConfigYaml(originalConfig.toString('utf8'));
    const externalMarker = 'owner-required.md';
    await writeFile(
      configPath,
      stringifyYaml({
        ...config,
        repository: { ...config.repository, root_markers: [...config.repository.root_markers, externalMarker] },
      }),
    );
    const reconcile = { ...request, reconcileExisting: true };
    expect(await rejectionReason(initializeProjectFromBundle(reconcile, source))).toMatchObject({
      message: 'required reference ' + externalMarker + ' is unavailable',
    });
    expect(await readFile(pendingPath)).toEqual(archivedIntent);
    expect(await rejectionReason(readFile(agentsPath))).toMatchObject({ code: 'ENOENT' });
    await writeFile(configPath, originalConfig);

    const unactivatedProject = path.join(projectRoot, PROJECT_CONFIGURATION_PATHS.project);
    await mkdir(path.dirname(unactivatedProject), { recursive: true });
    await writeFile(unactivatedProject, 'unactivated project configuration\n', { flag: 'wx' });
    expect(await rejectionReason(initializeProjectFromBundle(reconcile, source))).toMatchObject({
      message:
        'Project activation is missing while current .vida outputs remain; recover the existing upgrade before configuration access.',
    });
    expect(await readFile(pendingPath)).toEqual(archivedIntent);
    expect(await rejectionReason(readFile(agentsPath))).toMatchObject({ code: 'ENOENT' });
    await rm(unactivatedProject);

    const recovered = await expectAsyncReturned(() => initializeProjectFromBundle(reconcile, source));
    expect(recovered).toMatchObject({
      status: 'resumed_initialization',
      receipt: '.agent/runtime-initialization.v1.json',
    });
    expect(await readFile(agentsPath)).toEqual(originalAgents);
    expect(await readFile(sidecarPath)).toEqual(originalSidecar);
    expect(await readFile(configPath)).toEqual(originalConfig);
    expect(await readFile(policyPath)).toEqual(originalPolicy);
    expect(await readInitializationReceipt(receiptPath)).toMatchObject({
      config_digest: originalReceipt.config_digest,
      integrations_digest: originalReceipt.integrations_digest,
      provenance: 'generated',
      workspace_binding_status: 'pending',
    });
    expect(await rejectionReason(readFile(pendingPath))).toMatchObject({ code: 'ENOENT' });
    completed = true;
  } finally {
    if (completed) await rm(projectRoot, { recursive: true, force: true });
    else console.error(`Retained failed init recovery fixture: ${projectRoot}`);
  }
}, 20_000);

v8CoverageTest(
  'explicit reconciliation adopts only complete matching existing integration files',
  async (budget) => {
    const initialized = await init(budget);
    expect(initialized.exitCode, initialized.stderr).toBe(0);
    const receipt = path.join(fixture.root, '.agent/runtime-initialization.v1.json');
    await rm(receipt);
    const sidecar = path.join(fixture.root, 'AGENT.sidecar.md');
    const preservedSidecar = Buffer.concat([await readFile(sidecar), Buffer.from('\nProject-owned note.\n')]);
    await writeFile(sidecar, preservedSidecar);
    const originalConfig = await readFile(path.join(fixture.root, 'agent-runtime.config.v1.yaml'));

    const partial = await run(budget, [
      path.join(fixture.bundle, 'bin/init.ts'),
      '--project-root',
      fixture.root,
      '--repository',
      'different-repository',
      '--project',
      'foreign=other',
      '--reconcile-existing',
    ]);

    expect(partial.exitCode).toBe(1);
    expect(partial.stderr).toContain('Existing configuration does not match');
    expect(await readdir(path.join(fixture.root, '.agent'))).not.toContain('runtime-initialization.v1.json');
    await rm(sidecar);
    const missing = await init(budget, ['--reconcile-existing']);
    expect(missing.exitCode).toBe(1);
    expect(missing.stderr).toContain('requires all existing project integration files');
    await writeFile(sidecar, preservedSidecar);
    const adopted = await init(budget, ['--reconcile-existing']);
    expect(adopted.exitCode, adopted.stderr).toBe(0);
    expect(stringField(parseJsonRecord(adopted.stdout, 'adoption output'), 'status', 'adoption output')).toBe(
      'reconciled_existing',
    );
    const body = await readInitializationReceipt(receipt);
    expect(body.provenance).toBe('adopted_existing');
    expect(body.workspace_binding_status).toBe('pending');
    const sidecarTemplate = body.templates[1];

    if (sidecarTemplate === undefined) throw new Error('Adoption receipt has no sidecar template entry.');
    expect(sidecarTemplate.output_sha256).toBe(hash(preservedSidecar));
    expect(await readFile(sidecar)).toEqual(preservedSidecar);
    expect(await readFile(path.join(fixture.root, 'agent-runtime.config.v1.yaml'))).toEqual(originalConfig);
    const repeat = await init(budget, ['--reconcile-existing']);
    expect(repeat.exitCode, repeat.stderr).toBe(0);
    expect(stringField(parseJsonRecord(repeat.stdout, 'repeat adoption output'), 'status', 'repeat output')).toBe(
      'existing',
    );
    expect(await readInitializationReceipt(receipt)).toEqual(body);
  },
  30_000,
);

v8CoverageTest(
  'interrupted exclusive creation preserves partial output and refuses implicit resume',
  async (budget) => {
    const safeAccessUrl = pathToFileURL(path.join(fixture.bundle, 'src/config/safe-repository-access.ts')).href;
    const initializerUrl = pathToFileURL(path.join(fixture.bundle, 'bin/init.ts')).href;

    const script = `
    import { mock } from 'bun:test';
    const actual = await import(${JSON.stringify(safeAccessUrl)});
    const requireRealAccess = actual.requireSafeRepositoryAccess;
    mock.module(${JSON.stringify(safeAccessUrl)}, () => ({
      ...actual,
      requireSafeRepositoryAccess(projectRoot) {
        const access = requireRealAccess(projectRoot);
        return {
          ...access,
          prepareExclusiveCreation: async () => {
            const creator = await access.prepareExclusiveCreation();
            let writes = 0;
            return {
              ...creator,
              writeExclusive: async (...args) => {
                if (++writes === 3) throw new Error('injected exclusive creation failure');
                return creator.writeExclusive(...args);
              },
            };
          },
        };
      },
    }));
    const { initializeProject } = await import(${JSON.stringify(initializerUrl)});
    try {
      await initializeProject({
        projectRoot: ${JSON.stringify(fixture.root)},
        repository: 'different-repository',
        projectMappings: ['different-project'],
      });
      throw new Error('expected exclusive creation failure');
    } catch (error) {
      if (error.message !== 'injected exclusive creation failure') throw error;
    }
  `;

    const failed = await run(budget, ['-e', script]);
    expect(failed.exitCode, failed.stderr).toBe(0);
    const firstBytes = await readFile(path.join(fixture.root, 'AGENTS.md'));
    const template = await readFile(path.join(fixture.bundle, 'templates/AGENTS.template.md'), 'utf8');
    expect(firstBytes.toString()).toBe(template.replaceAll('{{BUNDLE}}', 'tools/agents'));
    const partialPaths = ['.agent', '.vida', 'AGENTS.md', 'tools'];
    const pendingPath = path.join(fixture.root, '.agent/runtime-initialization.pending.v1.json');
    const pendingBytes = await readFile(pendingPath);
    expect((await readdir(fixture.root)).sort(compareNames)).toEqual(partialPaths);
    expect(await readdir(path.join(fixture.root, '.vida'))).toEqual([STORAGE_ADMISSION_GATE_FILE]);
    const repeated = await init(budget);
    expect(repeated.exitCode, repeated.stderr).toBe(1);
    expect(parseJsonRecord(repeated.stderr, 'partial initialization error')).toMatchObject({
      status: 'partial_not_ready',
      existing: ['AGENTS.md'],
    });
    expect(await readFile(path.join(fixture.root, 'AGENTS.md'))).toEqual(firstBytes);
    expect(await readFile(pendingPath)).toEqual(pendingBytes);
    expect((await readdir(fixture.root)).sort(compareNames)).toEqual(partialPaths);
    expect(await readdir(path.join(fixture.root, '.vida'))).toEqual([STORAGE_ADMISSION_GATE_FILE]);
  },
  30_000,
);
