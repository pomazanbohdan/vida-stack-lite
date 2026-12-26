import { expect, spyOn, test } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { stringify } from 'yaml';
import {
  captureInitializationRuntimeBinding,
  finishPreparedInitializationUnderAdmission as finishPrepared,
  prepareInitializationUnderAdmission as prepare,
} from '../bin/init-core.ts';
import { sealCleanInitializationOperationV2 as sealV2 } from '../bin/consumer-clean-initialization-v2.ts';
import { initializeProject } from '../bin/init.ts';
import * as repositoryAccess from '../src/config/safe-repository-access.ts';
import { expectRejection } from './helpers/expect-rejection.ts';
import * as runtimeConfig from '../src/config/runtime-config.ts';
import * as admission from '../src/config/storage-read-admission.ts';
import { deriveWorkspaceId } from '../src/workspace-identity.ts';
import { CONSUMER_CLEAN_INITIALIZATION_PENDING_PATH as cleanPath } from '../src/config/project-paths.ts';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';
import { cleanWitness } from './helpers/clean-witness.ts';

const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');

function preparedIntentReceipt(intent: string) {
  const parsed: unknown = JSON.parse(intent);

  if (!isRecord(parsed) || !isStringValue(parsed.provenance) || !Array.isArray(parsed.templates))
    throw new Error('Prepared initialization intent is malformed');
  const templates: Array<{ output: string; output_sha256: string }> = [];

  for (const entry of parsed.templates) {
    if (!isRecord(entry) || !isStringValue(entry.output) || !isStringValue(entry.output_sha256))
      throw new Error('Prepared initialization intent template is malformed');
    templates.push({ output: entry.output, output_sha256: entry.output_sha256 });
  }

  return { provenance: parsed.provenance, templates };
}

type Request = Parameters<typeof finishPrepared>[1];

type Finish = () => ReturnType<typeof finishPrepared>;

const pendingPath = '.agent/runtime-initialization.pending.v1.json';
const preservedPreparationTimeoutMs = 30_000;

const configName = 'agent-runtime.config.v1.yaml';
const sidecarName = 'AGENT.sidecar.md';
const directories = ['.agent', 'agent', 'codex', 'powers'];

const witnessChanged = 'Clean initialization pending witness differs';
const archiveChanged = 'Archived initialization configuration witness changed';

const requestFor = (projectRoot: string) => ({
  projectRoot,
  repository: 'prepared-repo',
  projectMappings: ['agent=agent', 'codex=codex', 'powers=powers'],
});

function journalIntent(value: ReturnType<typeof prepare>) {
  const { intent, rootIdentity, bundleIdentity, projectIdentities, resourceDigest } = value;

  return { intent, rootIdentity, bundleIdentity, projectIdentities: [...projectIdentities], resourceDigest };
}

test('prepared intent requires the live bound gate and resumes the exact journaled operation once', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'vida-prepared-init-')));
  const request = requestFor(root);
  const workspace = deriveWorkspaceId(request.repository, root);

  for (const directory of directories) fs.mkdirSync(path.join(root, directory));
  const pendingFile = path.join(root, cleanPath);
  const journal = path.join(root, pendingPath);
  const clean = cleanWitness(request, workspace);
  const hash = digest(clean);
  fs.writeFileSync(pendingFile, clean);
  const access = repositoryAccess.requireSafeRepositoryAccess(root);

  const expired = await admission.withExclusiveInitConfigAdmission(root, workspace, async (proof) => {
    const before = fs.readdirSync(path.join(root, '.agent')).sort();

    for (const forged of [{ assertActive: () => {} }, { ...proof }])
      expect(() => prepare(forged, request, hash)).toThrow();
    expect(() => prepare(proof, { ...request, projectRoot: path.dirname(root) }, hash)).toThrow();
    expect(() => prepare(proof, request, digest('foreign'))).toThrow();
    fs.writeFileSync(journal, 'foreign');
    expect(() => prepare(proof, request, hash)).toThrow();
    expect(fs.readFileSync(journal, 'utf8')).toBe('foreign');
    fs.unlinkSync(journal);
    const prepared = prepare(proof, request, hash);
    expect(Object.isFrozen(prepared)).toBe(true);
    expect(Object.isFrozen(prepared.projectIdentities)).toBe(true);

    const forgedIntent = {
      ...prepared,
      intent: JSON.stringify({ ...JSON.parse(prepared.intent), config_digest: '0'.repeat(64) }) + '\n',
    };

    const forgedWitness = cleanWitness(request, workspace, forgedIntent);
    fs.writeFileSync(pendingFile, forgedWitness);
    await expectRejection(
      finishPrepared(proof, request, forgedIntent, digest(forgedWitness)),
      'Prepared initialization inputs changed',
    );
    const issued = cleanWitness(request, workspace, prepared);
    fs.writeFileSync(pendingFile, issued);

    const finish = (value = prepared, input: Request = request, witness = issued) =>
      finishPrepared(proof, input, value, digest(witness));

    await expectRejection(finish(prepared, { ...request, reconcileExisting: true }), 'requires a fresh request');
    expect(fs.readdirSync(path.join(root, '.agent')).sort()).toEqual(before);
    expect(fs.readFileSync(pendingFile, 'utf8')).toBe(issued);
    await access.writeExclusiveAtomicAsync(pendingPath, prepared.intent, 'test handoff');
    await expectRejection(finish({ ...prepared, resourceDigest: '0'.repeat(64) }));
    await expectRejection(
      finish(prepared, { ...request, projectMappings: ['agent=codex', 'codex=agent', 'powers=powers'] }),
    );
    expect(fs.readFileSync(journal, 'utf8')).toBe(prepared.intent);
    const foreign = prepared.intent.replace('prepared-repo', 'foreign-repo');
    await access.replaceAtomicAsync(pendingPath, digest(prepared.intent), foreign, 'test foreign intent');
    await expectRejection(finish());
    expect(fs.readFileSync(journal, 'utf8')).toBe(foreign);
    await access.replaceAtomicAsync(pendingPath, digest(foreign), prepared.intent, 'restore test intent');
    const mutableRequest = { ...request, projectMappings: [...request.projectMappings] };
    const rehydrated = journalIntent(prepared);
    await expectRejection(finish(prepared, request, 'drift'));
    fs.writeFileSync(pendingFile, issued + ' ');
    await expectRejection(finish());
    expect(fs.readFileSync(journal, 'utf8')).toBe(prepared.intent);
    fs.writeFileSync(pendingFile, issued);
    const running = finish(rehydrated, mutableRequest);
    mutableRequest.repository = 'changed-repo';
    mutableRequest.projectMappings[0] = 'agent=powers';
    rehydrated.resourceDigest = '0'.repeat(64);
    rehydrated.projectIdentities[0] = 'changed';
    rehydrated.intent = '{}';
    const finished = await running;
    expect(finished.status).toBe('resumed_initialization');
    const receipt = fs.readFileSync(path.join(root, finished.receipt), 'utf8');
    expect(receipt).toBe(prepared.intent);
    expect(fs.readFileSync(pendingFile, 'utf8')).toBe(issued);
    expect((await finish()).status).toBe('already_completed');
    expect(fs.readFileSync(path.join(root, finished.receipt), 'utf8')).toBe(receipt);
    expect(fs.readFileSync(pendingFile, 'utf8')).toBe(issued);

    return proof;
  });

  if (!expired) throw new Error('Proof was not captured');
  expect(() => prepare(expired, request, digest('unused'))).toThrow();
  let failedProof: admission.InitConfigAdmissionProof | undefined;
  await expectRejection(
    admission.withExclusiveInitConfigAdmission(root, workspace, async (proof) => {
      failedProof = proof;
      throw new Error('callback failure');
    }),
    'callback failure',
  );
  const empty = { intent: '', rootIdentity: '', bundleIdentity: '', projectIdentities: [], resourceDigest: '' };
  await expectRejection(finishPrepared(failedProof!, request, empty, hash));
}, 30_000);

async function stageArchive(root: string, assertWithinBudget: () => void) {
  const request = { ...requestFor(root), executorModel: 'gpt-6.2-sol' };
  const sidecar = Buffer.from('project-owned sidecar bytes\n', 'utf8');
  const originalRoot = path.join(root, 'before-archive');
  fs.mkdirSync(originalRoot);

  for (const directory of directories) {
    assertWithinBudget();
    fs.mkdirSync(path.join(root, directory));
    fs.mkdirSync(path.join(originalRoot, directory));
  }

  await initializeProject(requestFor(originalRoot));
  const configPath = path.join(root, configName);
  const originalYaml = fs.readFileSync(path.join(originalRoot, configName), 'utf8');
  const originalConfig = runtimeConfig.parseRuntimeConfigYaml(originalYaml);

  const archiveConfig = Buffer.from(
    stringify({
      ...originalConfig,
      projects: originalConfig.projects.map((project) =>
        project.project_id === 'agent' ? { ...project, delivery_group: 'preserved-archive-group' } : project,
      ),
    }),
  );

  fs.writeFileSync(configPath, archiveConfig);
  assertWithinBudget();
  fs.writeFileSync(path.join(root, sidecarName), sidecar);
  assertWithinBudget();
  const access = repositoryAccess.requireSafeRepositoryAccess(root);
  assertWithinBudget();
  const identity = access.observeFileIdentity?.(sidecarName, 'test preserved sidecar');

  if (!identity) throw new Error('verified capture is unavailable');
  assertWithinBudget();
  const operationId = randomUUID();
  const workspace = deriveWorkspaceId(request.repository, root);
  const historyRoot = '.agent/clean-initialization-history';
  const operationRoot = historyRoot + '/' + operationId;
  const archiveRoot = operationRoot + '/payload';
  fs.mkdirSync(path.join(root, archiveRoot), { recursive: true });
  const archiveTarget = archiveRoot + '/' + configName;
  const archivePath = path.join(root, archiveTarget);
  const archiveIdentity = access.observeFileIdentity?.(configName, 'test archived configuration');

  if (!archiveIdentity) throw new Error('archived configuration identity is unavailable');
  fs.renameSync(configPath, archivePath);

  const record = (path: string, identity: string, bytes: Buffer) => {
    const size = bytes.length;

    return { type: 'file', path, identity, size, sha256: digest(bytes) };
  };

  const preserved = [record(sidecarName, identity, sidecar)];

  const operation = sealV2({
    schema: 'ConsumerCleanInitializationOperation/v2',
    version: 2,
    operation_id: operationId,
    root,
    root_identity: access.directoryIdentity('.', 'test root'),
    workspace_id: workspace,
    request,
    runtime: captureInitializationRuntimeBinding(),
    archive_root: archiveRoot,
    inventory: [record(configName, archiveIdentity, archiveConfig)],
    preserved,
    protected_paths: ['.agent/coordination', '.agent/work'],
    moves: [
      {
        kind: 'archive',
        source: configName,
        target: archiveTarget,
        source_identity: archiveIdentity,
        type: 'file',
        state: 'completed',
      },
    ],
    containers: [historyRoot, operationRoot, archiveRoot].map((directory) => ({
      path: directory,
      state: 'completed',
      identity: access.directoryIdentity(directory, 'test archive container'),
    })),
    phase: 'archive_complete',
    prepared: null,
    initialization: 'not-started',
  });

  const clean = JSON.stringify({ ...operation, preserved }) + '\n';
  assertWithinBudget();
  fs.writeFileSync(path.join(root, cleanPath), clean);
  assertWithinBudget();
  const archive = { archiveConfig, archiveTarget, archivePath, configPath };

  return { request, access, workspace, sidecar, identity, archive, operation, preserved, clean };
}

type Archive = Awaited<ReturnType<typeof stageArchive>>;

function onRead(root: string, beforeRead: (target: string) => void) {
  const observe = repositoryAccess.repositoryReadOnlyObservation;

  return spyOn(repositoryAccess, 'repositoryReadOnlyObservation').mockImplementation((owner) => {
    const observation = observe(owner);

    if (owner.repository_root !== root) return observation;

    return {
      ...observation,
      readBytes: (target, label) => {
        beforeRead(target);

        return observation.readBytes(target, label);
      },
    };
  });
}

async function interruptWrite(root: string, archive: Archive['archive'], finish: Finish) {
  const { archiveConfig, archiveTarget } = archive;
  const counts = { journalReads: 0, archiveReads: 0, archiveParses: 0 };
  const attemptedWrites: { target: string; reads: number }[] = [];

  const observationSpy = onRead(root, (target) => {
    if (target === cleanPath) counts.journalReads++;

    if (target === archiveTarget) counts.archiveReads++;
  });

  const parseConfig = runtimeConfig.parseRuntimeConfigYaml;
  const archiveText = archiveConfig.toString('utf8');

  const parserSpy = spyOn(runtimeConfig, 'parseRuntimeConfigYaml').mockImplementation((text) => {
    if (text === archiveText) counts.archiveParses++;

    return parseConfig(text);
  });

  const realAccess = repositoryAccess.requireSafeRepositoryAccess;

  const writerSpy = spyOn(repositoryAccess, 'requireSafeRepositoryAccess').mockImplementation((directory) => {
    const owner = realAccess(directory);

    if (owner.repository_root !== root) return owner;

    return {
      ...owner,
      prepareExclusiveCreation: async () => {
        const creator = await owner.prepareExclusiveCreation();

        return {
          ...creator,
          writeExclusive: async (target, bytes, label) => {
            attemptedWrites.push({ target, reads: counts.journalReads });

            if (target === configName) throw new Error('Fixture interrupted before writing configuration');

            return creator.writeExclusive(target, bytes, label);
          },
        };
      },
    };
  });

  try {
    await expectRejection(finish(), 'Fixture interrupted before writing configuration');
  } finally {
    writerSpy.mockRestore();
    parserSpy.mockRestore();
    observationSpy.mockRestore();
  }

  return { attemptedWrites, counts };
}

async function checkPreservation(root: string, fixture: Archive, assertWithinBudget: () => void) {
  const { request, access, workspace, sidecar, identity, archive, operation, preserved, clean } = fixture;
  const { archiveConfig, archivePath, configPath } = archive;
  await admission.withExclusiveInitConfigAdmission(root, workspace, async (proof) => {
    assertWithinBudget();
    const prepared = prepare(proof, request, digest(clean));
    assertWithinBudget();

    const receipt = preparedIntentReceipt(prepared.intent);

    expect(receipt.provenance).toBe('adopted_existing');
    expect(receipt.templates.find((entry) => entry.output === sidecarName)?.output_sha256).toBe(digest(sidecar));
    expect(JSON.stringify(prepared.preserved)).toBe(JSON.stringify(preserved));
    expect(fs.readFileSync(path.join(root, sidecarName)).equals(sidecar)).toBe(true);
    expect(fs.readdirSync(path.join(root, '.agent')).sort()).toEqual([
      'clean-initialization-history',
      'consumer-clean-initialization.pending.v1.json',
    ]);
    assertWithinBudget();

    const issued = {
      ...Object.fromEntries(Object.entries(operation).filter(([key]) => key !== 'binding')),
      phase: 'initializing',
      prepared: journalIntent(prepared),
      initialization: 'issued',
    };

    const issuedBytes = JSON.stringify({ ...sealV2(issued), preserved }) + '\n';
    const issuedDigest = digest(issuedBytes);
    const finish = (hash = issuedDigest) => finishPrepared(proof, request, prepared, hash);

    const publish = (previous: string, bytes: string, label: string) =>
      access.replaceAtomicAsync(cleanPath, previous, bytes, label);

    await publish(digest(clean), issuedBytes, 'publish issued fixture');
    assertWithinBudget();
    const { attemptedWrites, counts } = await interruptWrite(root, archive, finish);
    const journal = path.join(root, pendingPath);
    const firstOutput = fs.readFileSync(path.join(root, 'AGENTS.md'));
    expect(attemptedWrites.map(({ target }) => target)).toEqual([pendingPath, 'AGENTS.md', configName]);
    expect(fs.existsSync(configPath)).toBe(false);
    expect(fs.readFileSync(journal, 'utf8')).toBe(prepared.intent);
    expect(fs.readFileSync(path.join(root, sidecarName))).toEqual(sidecar);
    const changedArchive = Buffer.from(archiveConfig);
    changedArchive[0] = changedArchive[0]! ^ 1;
    fs.writeFileSync(archivePath, changedArchive);

    try {
      await expectRejection(finish(), archiveChanged);
      expect(fs.existsSync(configPath)).toBe(false);
      expect(fs.readFileSync(journal, 'utf8')).toBe(prepared.intent);
      expect(fs.readFileSync(path.join(root, cleanPath), 'utf8')).toBe(issuedBytes);
    } finally {
      fs.writeFileSync(archivePath, archiveConfig);
    }

    assertWithinBudget();
    const result = await finish();
    expect(result.status).toBe('resumed_initialization');
    expect(fs.readFileSync(path.join(root, sidecarName)).equals(sidecar)).toBe(true);
    expect(fs.readFileSync(path.join(root, result.receipt), 'utf8')).toBe(prepared.intent);
    const config = runtimeConfig.validateRuntimeConfigRepairTargetBytes(fs.readFileSync(configPath), root);
    expect(config.agents.profiles.executor?.model).toBe(request.executorModel);
    expect(fs.readFileSync(archivePath)).toEqual(archiveConfig);
    expect(config.projects.find((project) => project.project_id === 'agent')?.delivery_group).toBe(
      'preserved-archive-group',
    );
    expect(fs.readFileSync(path.join(root, 'AGENTS.md'))).toEqual(firstOutput);
    expect(access.observeFileIdentity?.(sidecarName, 'test preserved sidecar')).toBe(identity);
    expect(fs.existsSync(path.join(root, pendingPath))).toBe(false);

    const completed = sealV2({ ...issued, phase: 'complete', initialization: 'completed' });

    const completedBytes = JSON.stringify({ ...completed, preserved }) + '\n';
    await publish(issuedDigest, completedBytes, 'publish completed fixture');
    const retry = () => finish(digest(completedBytes));
    expect(await retry()).toEqual({ ...result, status: 'already_completed' });
    expect(fs.readFileSync(path.join(root, result.receipt), 'utf8')).toBe(prepared.intent);
    expect(fs.readFileSync(path.join(root, sidecarName))).toEqual(sidecar);

    await checkRetryDrift(root, archive, completedBytes, changedArchive, retry, result.receipt, prepared.intent);
    expect(attemptedWrites.slice(1).map(({ reads }, index) => reads - attemptedWrites[index]!.reads)).toEqual([1, 1]);
    expect(counts).toEqual({ journalReads: 8, archiveReads: 8, archiveParses: 1 });
  });
}

async function checkRetryDrift(
  root: string,
  { archiveTarget, archiveConfig }: Archive['archive'],
  completedBytes: string,
  changedArchive: Buffer<ArrayBuffer>,
  retry: Finish,
  receipt: string,
  intent: string,
) {
  for (const [target, original, altered, reason] of [
    [cleanPath, Buffer.from(completedBytes), Buffer.from(completedBytes + ' '), witnessChanged],
    [archiveTarget, archiveConfig, changedArchive, archiveChanged],
  ] as const) {
    const file = path.join(root, target);
    let reads = 0;

    const driftSpy = onRead(root, (fileRead) => {
      if (fileRead === target && ++reads === 2) fs.writeFileSync(file, altered);
    });

    try {
      await expectRejection(retry(), reason);
      expect(reads).toBe(2);
      expect(fs.readFileSync(file)).toEqual(altered);
      expect(fs.readFileSync(path.join(root, receipt), 'utf8')).toBe(intent);
      expect(fs.existsSync(path.join(root, pendingPath))).toBe(false);
    } finally {
      driftSpy.mockRestore();
      fs.writeFileSync(file, original);
    }
  }
}

test(
  'v2 preparation adopts exact preserved bytes into the fresh initialization receipt',
  async () => {
    const startedAt = performance.now();

    const assertWithinBudget = () => {
      if (performance.now() - startedAt >= preservedPreparationTimeoutMs)
        throw new Error('Preserved preparation fixture exceeded its 30000ms whole-case budget');
    };

    let allocatedRoot: string | undefined;
    const errors: unknown[] = [];

    try {
      assertWithinBudget();
      allocatedRoot = fs.mkdtempSync(path.join(tmpdir(), 'vida-clean-preserved-'));
      console.error('Allocated v2 preservation fixture: ' + allocatedRoot);
      assertWithinBudget();
      const root = fs.realpathSync(allocatedRoot);
      await checkPreservation(root, await stageArchive(root, assertWithinBudget), assertWithinBudget);
    } catch (error) {
      errors.push(error);
    } finally {
      if (allocatedRoot !== undefined) console.error('Retained v2 preservation fixture: ' + allocatedRoot);
    }

    const elapsedMs = performance.now() - startedAt;

    if (elapsedMs >= preservedPreparationTimeoutMs)
      errors.push(
        new Error(`Preserved preparation fixture completed after its 30000ms budget: ${elapsedMs.toFixed(3)}ms`),
      );

    if (errors.length > 1) throw new AggregateError(errors, 'Fixture body and budget failed');

    if (errors.length) throw errors[0];
  },
  preservedPreparationTimeoutMs,
);
