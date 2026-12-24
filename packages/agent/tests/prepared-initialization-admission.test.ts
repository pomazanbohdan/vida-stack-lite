import { expect, spyOn, test } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { stringify } from 'yaml';
import {
  captureInitializationRuntimeBinding,
  finishPreparedInitializationUnderAdmission,
  prepareInitializationUnderAdmission,
} from '../bin/init-core.ts';
import { sealCleanInitializationOperationV2 } from '../bin/consumer-clean-initialization-v2.ts';
import { initializeProject } from '../bin/init.ts';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import * as repositoryAccess from '../src/config/safe-repository-access.ts';
import { expectRejection } from './helpers/expect-rejection.ts';
import { parseRuntimeConfigYaml, validateRuntimeConfigRepairTargetBytes } from '../src/config/runtime-config.ts';
import * as runtimeConfig from '../src/config/runtime-config.ts';
import {
  withExclusiveInitConfigAdmission,
  type InitConfigAdmissionProof,
} from '../src/config/storage-read-admission.ts';
import { deriveWorkspaceId } from '../src/workspace-identity.ts';
import { CONSUMER_CLEAN_INITIALIZATION_PENDING_PATH } from '../src/config/project-paths.ts';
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

const pendingPath = '.agent/runtime-initialization.pending.v1.json';
const preservedPreparationTimeoutMs = 30_000;

test('prepared intent requires the live bound gate and resumes the exact journaled operation once', async () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'vida-prepared-init-')));

  const request = {
    projectRoot: root,
    repository: 'prepared-repo',
    projectMappings: ['agent=agent', 'codex=codex', 'powers=powers'],
  };

  let expired: InitConfigAdmissionProof | undefined;
  {
    for (const directory of ['.agent', 'agent', 'codex', 'powers']) mkdirSync(path.join(root, directory));
    const workspace = deriveWorkspaceId(request.repository, root);

    const clean = cleanWitness(request, workspace);

    writeFileSync(path.join(root, CONSUMER_CLEAN_INITIALIZATION_PENDING_PATH), clean);
    const access = requireSafeRepositoryAccess(root);
    await withExclusiveInitConfigAdmission(root, workspace, async (proof) => {
      expired = proof;
      const before = readdirSync(path.join(root, '.agent')).sort();

      for (const forged of [{ assertActive: () => {} }, { ...proof }])
        await Promise.resolve(
          expect(
            Promise.resolve().then(() => prepareInitializationUnderAdmission(forged, request, digest(clean))),
          ).rejects.toThrow(),
        );
      await Promise.resolve(
        expect(
          Promise.resolve().then(() =>
            prepareInitializationUnderAdmission(proof, { ...request, projectRoot: path.dirname(root) }, digest(clean)),
          ),
        ).rejects.toThrow(),
      );
      await Promise.resolve(
        expect(
          Promise.resolve().then(() => prepareInitializationUnderAdmission(proof, request, digest('foreign'))),
        ).rejects.toThrow(),
      );
      writeFileSync(path.join(root, pendingPath), 'foreign');
      await Promise.resolve(
        expect(
          Promise.resolve().then(() => prepareInitializationUnderAdmission(proof, request, digest(clean))),
        ).rejects.toThrow(),
      );
      expect(readFileSync(path.join(root, pendingPath), 'utf8')).toBe('foreign');
      unlinkSync(path.join(root, pendingPath));
      const prepared = prepareInitializationUnderAdmission(proof, request, digest(clean));
      expect(Object.isFrozen(prepared)).toBe(true);
      expect(Object.isFrozen(prepared.projectIdentities)).toBe(true);

      const forgedIntent = {
        ...prepared,
        intent: JSON.stringify({ ...JSON.parse(prepared.intent), config_digest: '0'.repeat(64) }) + '\n',
      };

      const pendingFile = path.join(root, CONSUMER_CLEAN_INITIALIZATION_PENDING_PATH);
      const forgedWitness = cleanWitness(request, workspace, forgedIntent);
      writeFileSync(pendingFile, forgedWitness);
      await Promise.resolve(
        expect(
          finishPreparedInitializationUnderAdmission(proof, request, forgedIntent, digest(forgedWitness)),
        ).rejects.toThrow('Prepared initialization inputs changed'),
      );
      const issued = cleanWitness(request, workspace, prepared);
      writeFileSync(pendingFile, issued);
      await Promise.resolve(
        expect(
          finishPreparedInitializationUnderAdmission(
            proof,
            { ...request, reconcileExisting: true },
            prepared,
            digest(issued),
          ),
        ).rejects.toThrow('requires a fresh request'),
      );
      expect(readdirSync(path.join(root, '.agent')).sort()).toEqual(before);
      expect(readFileSync(path.join(root, CONSUMER_CLEAN_INITIALIZATION_PENDING_PATH), 'utf8')).toBe(issued);
      await access.writeExclusiveAtomicAsync(pendingPath, prepared.intent, 'test handoff');
      const stale = { ...prepared, resourceDigest: '0'.repeat(64) };
      await Promise.resolve(
        expect(
          Promise.resolve().then(() =>
            finishPreparedInitializationUnderAdmission(proof, request, stale, digest(issued)),
          ),
        ).rejects.toThrow(),
      );
      await Promise.resolve(
        expect(
          Promise.resolve().then(() =>
            finishPreparedInitializationUnderAdmission(
              proof,
              { ...request, projectMappings: ['agent=codex', 'codex=agent', 'powers=powers'] },
              prepared,
              digest(issued),
            ),
          ),
        ).rejects.toThrow(),
      );
      expect(readFileSync(path.join(root, pendingPath), 'utf8')).toBe(prepared.intent);
      const foreign = prepared.intent.replace('prepared-repo', 'foreign-repo');
      await access.replaceAtomicAsync(pendingPath, digest(prepared.intent), foreign, 'test foreign intent');
      await Promise.resolve(
        expect(
          Promise.resolve().then(() =>
            finishPreparedInitializationUnderAdmission(proof, request, prepared, digest(issued)),
          ),
        ).rejects.toThrow(),
      );
      expect(readFileSync(path.join(root, pendingPath), 'utf8')).toBe(foreign);
      await access.replaceAtomicAsync(pendingPath, digest(foreign), prepared.intent, 'restore test intent');
      const mutableRequest = { ...request, projectMappings: [...request.projectMappings] };

      const rehydrated = {
        resourceDigest: prepared.resourceDigest,
        projectIdentities: [...prepared.projectIdentities],
        bundleIdentity: prepared.bundleIdentity,
        rootIdentity: prepared.rootIdentity,
        intent: prepared.intent,
      };

      await Promise.resolve(
        expect(
          Promise.resolve().then(() =>
            finishPreparedInitializationUnderAdmission(proof, request, prepared, digest('drift')),
          ),
        ).rejects.toThrow(),
      );
      writeFileSync(path.join(root, CONSUMER_CLEAN_INITIALIZATION_PENDING_PATH), issued + ' ');
      await Promise.resolve(
        expect(
          Promise.resolve().then(() =>
            finishPreparedInitializationUnderAdmission(proof, request, prepared, digest(issued)),
          ),
        ).rejects.toThrow(),
      );
      expect(readFileSync(path.join(root, pendingPath), 'utf8')).toBe(prepared.intent);
      writeFileSync(path.join(root, CONSUMER_CLEAN_INITIALIZATION_PENDING_PATH), issued);
      const running = finishPreparedInitializationUnderAdmission(proof, mutableRequest, rehydrated, digest(issued));
      mutableRequest.repository = 'changed-repo';
      mutableRequest.projectMappings[0] = 'agent=powers';
      rehydrated.resourceDigest = '0'.repeat(64);
      rehydrated.projectIdentities[0] = 'changed';
      rehydrated.intent = '{}';
      const finished = await running;
      expect(finished.status).toBe('resumed_initialization');
      const receipt = readFileSync(path.join(root, finished.receipt), 'utf8');
      expect(receipt).toBe(prepared.intent);
      expect(readFileSync(path.join(root, CONSUMER_CLEAN_INITIALIZATION_PENDING_PATH), 'utf8')).toBe(issued);
      expect((await finishPreparedInitializationUnderAdmission(proof, request, prepared, digest(issued))).status).toBe(
        'already_completed',
      );
      expect(readFileSync(path.join(root, finished.receipt), 'utf8')).toBe(receipt);
      expect(readFileSync(path.join(root, CONSUMER_CLEAN_INITIALIZATION_PENDING_PATH), 'utf8')).toBe(issued);
    });

    if (!expired) throw new Error('Proof was not captured');
    await Promise.resolve(
      expect(
        Promise.resolve().then(() => prepareInitializationUnderAdmission(expired!, request, digest('unused'))),
      ).rejects.toThrow(),
    );
    let failedProof: InitConfigAdmissionProof | undefined;
    await Promise.resolve(
      expect(
        withExclusiveInitConfigAdmission(root, workspace, async (proof) => {
          failedProof = proof;
          throw new Error('callback failure');
        }),
      ).rejects.toThrow('callback failure'),
    );
    await Promise.resolve(
      expect(
        Promise.resolve().then(() =>
          finishPreparedInitializationUnderAdmission(
            failedProof!,
            request,
            { intent: '', rootIdentity: '', bundleIdentity: '', projectIdentities: [], resourceDigest: '' },
            digest(clean),
          ),
        ),
      ).rejects.toThrow(),
    );
  }
}, 30_000);

test(
  'v2 preparation adopts exact preserved bytes into the fresh initialization receipt',
  async () => {
    const startedAt = performance.now();

    const assertWithinBudget = () => {
      if (performance.now() - startedAt >= preservedPreparationTimeoutMs)
        throw new Error('Preserved preparation fixture exceeded its 30000ms whole-case budget');
    };

    let allocatedRoot: string | undefined;
    let failed = false;
    let bodyError: unknown;

    try {
      assertWithinBudget();
      allocatedRoot = mkdtempSync(path.join(tmpdir(), 'vida-clean-preserved-'));
      console.error('Allocated v2 preservation fixture: ' + allocatedRoot);
      assertWithinBudget();
      const root = realpathSync(allocatedRoot);

      const request = {
        projectRoot: root,
        repository: 'prepared-repo',
        projectMappings: ['agent=agent', 'codex=codex', 'powers=powers'],
        executorModel: 'gpt-6.2-sol',
      };

      const sidecar = Buffer.from('project-owned sidecar bytes\n', 'utf8');
      const originalRoot = path.join(root, 'before-archive');
      mkdirSync(originalRoot);

      for (const directory of ['.agent', 'agent', 'codex', 'powers']) {
        assertWithinBudget();
        mkdirSync(path.join(root, directory));
        mkdirSync(path.join(originalRoot, directory));
      }

      await initializeProject({
        projectRoot: originalRoot,
        repository: request.repository,
        projectMappings: request.projectMappings,
      });
      const configName = 'agent-runtime.config.v1.yaml';
      const configPath = path.join(root, configName);
      const originalConfig = parseRuntimeConfigYaml(readFileSync(path.join(originalRoot, configName), 'utf8'));

      const archiveConfig = Buffer.from(
        stringify({
          ...originalConfig,
          projects: originalConfig.projects.map((project) =>
            project.project_id === 'agent' ? { ...project, delivery_group: 'preserved-archive-group' } : project,
          ),
        }),
      );

      writeFileSync(configPath, archiveConfig);
      assertWithinBudget();
      writeFileSync(path.join(root, 'AGENT.sidecar.md'), sidecar);
      assertWithinBudget();
      const access = requireSafeRepositoryAccess(root);
      assertWithinBudget();
      const identity = access.observeFileIdentity?.('AGENT.sidecar.md', 'test preserved sidecar');

      if (!identity) throw new Error('verified capture is unavailable');
      assertWithinBudget();
      const operationId = randomUUID();
      const workspace = deriveWorkspaceId(request.repository, root);
      const historyRoot = '.agent/clean-initialization-history';
      const operationRoot = historyRoot + '/' + operationId;
      const archiveRoot = operationRoot + '/payload';
      mkdirSync(path.join(root, archiveRoot), { recursive: true });
      const archiveTarget = archiveRoot + '/' + configName;
      const archivePath = path.join(root, archiveTarget);
      const archiveIdentity = access.observeFileIdentity?.(configName, 'test archived configuration');

      if (!archiveIdentity) throw new Error('archived configuration identity is unavailable');
      renameSync(configPath, archivePath);

      const operation = sealCleanInitializationOperationV2({
        schema: 'ConsumerCleanInitializationOperation/v2',
        version: 2,
        operation_id: operationId,
        root,
        root_identity: access.directoryIdentity('.', 'test root'),
        workspace_id: workspace,
        request,
        runtime: captureInitializationRuntimeBinding(),
        archive_root: archiveRoot,
        inventory: [
          {
            type: 'file',
            path: configName,
            identity: archiveIdentity,
            size: archiveConfig.length,
            sha256: digest(archiveConfig),
          },
        ],
        preserved: [
          {
            type: 'file',
            path: 'AGENT.sidecar.md',
            identity,
            size: sidecar.length,
            sha256: digest(sidecar),
          },
        ],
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

      const preserved = operation.preserved.map(({ type, path: file, identity: fileIdentity, size, sha256 }) => ({
        type,
        path: file,
        identity: fileIdentity,
        size,
        sha256,
      }));

      const clean = JSON.stringify({ ...operation, preserved }) + '\n';
      assertWithinBudget();
      writeFileSync(path.join(root, CONSUMER_CLEAN_INITIALIZATION_PENDING_PATH), clean);
      assertWithinBudget();
      await withExclusiveInitConfigAdmission(root, workspace, async (proof) => {
        assertWithinBudget();
        const prepared = prepareInitializationUnderAdmission(proof, request, digest(clean));
        assertWithinBudget();

        const receipt = preparedIntentReceipt(prepared.intent);

        expect(receipt.provenance).toBe('adopted_existing');
        expect(receipt.templates.find((entry) => entry.output === 'AGENT.sidecar.md')?.output_sha256).toBe(
          digest(sidecar),
        );
        expect(JSON.stringify(prepared.preserved)).toBe(JSON.stringify(preserved));
        expect(readFileSync(path.join(root, 'AGENT.sidecar.md')).equals(sidecar)).toBe(true);
        expect(readdirSync(path.join(root, '.agent')).sort()).toEqual([
          'clean-initialization-history',
          'consumer-clean-initialization.pending.v1.json',
        ]);
        assertWithinBudget();

        const issued = {
          ...Object.fromEntries(Object.entries(operation).filter(([key]) => key !== 'binding')),
          phase: 'initializing',
          prepared: {
            intent: prepared.intent,
            rootIdentity: prepared.rootIdentity,
            bundleIdentity: prepared.bundleIdentity,
            projectIdentities: prepared.projectIdentities,
            resourceDigest: prepared.resourceDigest,
          },
          initialization: 'issued',
        };

        const issuedBytes = JSON.stringify({ ...sealCleanInitializationOperationV2(issued), preserved }) + '\n';
        const issuedDigest = digest(issuedBytes);
        await access.replaceAtomicAsync(
          CONSUMER_CLEAN_INITIALIZATION_PENDING_PATH,
          digest(clean),
          issuedBytes,
          'publish issued fixture',
        );
        assertWithinBudget();
        let journalReads = 0;
        let archiveReads = 0;
        let archiveParses = 0;
        const attemptedWrites: { target: string; reads: number }[] = [];
        const observe = repositoryAccess.repositoryReadOnlyObservation;

        const observationSpy = spyOn(repositoryAccess, 'repositoryReadOnlyObservation').mockImplementation((owner) => {
          const observation = observe(owner);

          if (owner.repository_root !== root) return observation;

          return {
            ...observation,
            readBytes: (target, label) => {
              if (target === CONSUMER_CLEAN_INITIALIZATION_PENDING_PATH) journalReads++;

              if (target === archiveTarget) archiveReads++;

              return observation.readBytes(target, label);
            },
          };
        });

        const parseConfig = runtimeConfig.parseRuntimeConfigYaml;
        const archiveText = archiveConfig.toString('utf8');

        const parserSpy = spyOn(runtimeConfig, 'parseRuntimeConfigYaml').mockImplementation((text) => {
          if (text === archiveText) archiveParses++;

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
                  attemptedWrites.push({ target, reads: journalReads });

                  if (target === configName) throw new Error('Fixture interrupted before writing configuration');

                  return creator.writeExclusive(target, bytes, label);
                },
              };
            },
          };
        });

        try {
          await expectRejection(
            finishPreparedInitializationUnderAdmission(proof, request, prepared, issuedDigest),
            'Fixture interrupted before writing configuration',
          );
        } finally {
          writerSpy.mockRestore();
          parserSpy.mockRestore();
          observationSpy.mockRestore();
        }

        const firstOutput = readFileSync(path.join(root, 'AGENTS.md'));
        expect(attemptedWrites.map(({ target }) => target)).toEqual([pendingPath, 'AGENTS.md', configName]);
        expect(existsSync(configPath)).toBe(false);
        expect(readFileSync(path.join(root, pendingPath), 'utf8')).toBe(prepared.intent);
        expect(readFileSync(path.join(root, 'AGENT.sidecar.md'))).toEqual(sidecar);
        const changedArchive = Buffer.from(archiveConfig);
        changedArchive[0] = changedArchive[0]! ^ 1;
        writeFileSync(archivePath, changedArchive);

        try {
          await Promise.resolve(
            expect(finishPreparedInitializationUnderAdmission(proof, request, prepared, issuedDigest)).rejects.toThrow(
              'Archived initialization configuration witness changed',
            ),
          );
          expect(existsSync(configPath)).toBe(false);
          expect(readFileSync(path.join(root, pendingPath), 'utf8')).toBe(prepared.intent);
          expect(readFileSync(path.join(root, CONSUMER_CLEAN_INITIALIZATION_PENDING_PATH), 'utf8')).toBe(issuedBytes);
        } finally {
          writeFileSync(archivePath, archiveConfig);
        }

        assertWithinBudget();
        const result = await finishPreparedInitializationUnderAdmission(proof, request, prepared, issuedDigest);
        expect(result.status).toBe('resumed_initialization');
        expect(readFileSync(path.join(root, 'AGENT.sidecar.md')).equals(sidecar)).toBe(true);
        expect(readFileSync(path.join(root, result.receipt), 'utf8')).toBe(prepared.intent);
        const config = validateRuntimeConfigRepairTargetBytes(readFileSync(configPath), root);
        expect(config.agents.profiles.executor?.model).toBe(request.executorModel);
        expect(readFileSync(archivePath)).toEqual(archiveConfig);
        expect(config.projects.find((project) => project.project_id === 'agent')?.delivery_group).toBe(
          'preserved-archive-group',
        );
        expect(readFileSync(path.join(root, 'AGENTS.md'))).toEqual(firstOutput);
        expect(access.observeFileIdentity?.('AGENT.sidecar.md', 'test preserved sidecar')).toBe(identity);
        expect(existsSync(path.join(root, pendingPath))).toBe(false);

        const completed = sealCleanInitializationOperationV2({
          ...issued,
          phase: 'complete',
          initialization: 'completed',
        });

        const completedBytes = JSON.stringify({ ...completed, preserved }) + '\n';
        await access.replaceAtomicAsync(
          CONSUMER_CLEAN_INITIALIZATION_PENDING_PATH,
          issuedDigest,
          completedBytes,
          'publish completed fixture',
        );
        const completedDigest = digest(completedBytes);
        const retried = await finishPreparedInitializationUnderAdmission(proof, request, prepared, completedDigest);
        expect(retried).toEqual({ ...result, status: 'already_completed' });
        expect(readFileSync(path.join(root, result.receipt), 'utf8')).toBe(prepared.intent);
        expect(readFileSync(path.join(root, 'AGENT.sidecar.md'))).toEqual(sidecar);

        for (const drift of [
          {
            target: CONSUMER_CLEAN_INITIALIZATION_PENDING_PATH,
            original: Buffer.from(completedBytes),
            changed: Buffer.from(completedBytes + ' '),
            reason: 'Clean initialization pending witness differs',
          },
          {
            target: archiveTarget,
            original: archiveConfig,
            changed: changedArchive,
            reason: 'Archived initialization configuration witness changed',
          },
        ]) {
          const file = path.join(root, drift.target);
          let reads = 0;

          const driftSpy = spyOn(repositoryAccess, 'repositoryReadOnlyObservation').mockImplementation((owner) => {
            const observation = observe(owner);

            if (owner.repository_root !== root) return observation;

            return {
              ...observation,
              readBytes: (target, label) => {
                if (target === drift.target && ++reads === 2) writeFileSync(file, drift.changed);

                return observation.readBytes(target, label);
              },
            };
          });

          try {
            await expectRejection(
              finishPreparedInitializationUnderAdmission(proof, request, prepared, completedDigest),
              drift.reason,
            );
            expect(reads).toBe(2);
            expect(readFileSync(file)).toEqual(drift.changed);
            expect(readFileSync(path.join(root, result.receipt), 'utf8')).toBe(prepared.intent);
            expect(existsSync(path.join(root, pendingPath))).toBe(false);
          } finally {
            driftSpy.mockRestore();
            writeFileSync(file, drift.original);
          }
        }

        expect(attemptedWrites.slice(1).map(({ reads }, index) => reads - attemptedWrites[index]!.reads)).toEqual([
          1, 1,
        ]);
        expect({ journalReads, archiveReads, archiveParses }).toEqual({
          journalReads: 8,
          archiveReads: 8,
          archiveParses: 1,
        });
      });
    } catch (error) {
      failed = true;
      bodyError = error;
    } finally {
      if (allocatedRoot !== undefined) console.error('Retained v2 preservation fixture: ' + allocatedRoot);
    }

    const elapsedMs = performance.now() - startedAt;

    const budgetError =
      elapsedMs >= preservedPreparationTimeoutMs
        ? new Error('Preserved preparation fixture completed after its 30000ms budget: ' + elapsedMs.toFixed(3) + 'ms')
        : undefined;

    if (failed && budgetError) throw new AggregateError([bodyError, budgetError], 'Fixture body and budget failed');

    if (failed) throw bodyError;

    if (budgetError) throw budgetError;
  },
  preservedPreparationTimeoutMs,
);
