import { expect, mock } from 'bun:test';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { sealCleanInitializationOperationV2 } from '../../bin/consumer-clean-initialization-v2.ts';
import type { PreparedInitialization } from '../../bin/init-core.ts';

/**
 * A sealed pending journal of an empty consumer whose archive is complete. With `prepared`
 * it records the issued initialization that a resume has to match.
 */
export function cleanWitness(
  request: { readonly projectRoot: string; readonly repository: string; readonly projectMappings: readonly string[] },
  workspaceId: string,
  prepared?: PreparedInitialization,
): string {
  const archiveRoot = '.agent/clean-initialization-history/test/payload';
  const digest = 'a'.repeat(64);

  return (
    JSON.stringify(
      sealCleanInitializationOperationV2({
        schema: 'ConsumerCleanInitializationOperation/v2',
        version: 2,
        operation_id: 'test',
        root: request.projectRoot,
        root_identity: prepared?.rootIdentity ?? 'root-id',
        workspace_id: workspaceId,
        request,
        runtime: {
          version: '1.2.3',
          bundle_identity: prepared?.bundleIdentity ?? 'bundle-id',
          resource_digest: prepared?.resourceDigest ?? digest,
        },
        archive_root: archiveRoot,
        inventory: [{ type: 'file', path: 'AGENTS.md', identity: 'agents-id', size: 7, sha256: digest }],
        preserved: [],
        protected_paths: ['.agent/coordination', '.agent/work'],
        moves: [
          {
            kind: 'archive',
            source: 'AGENTS.md',
            target: `${archiveRoot}/AGENTS.md`,
            source_identity: 'agents-id',
            type: 'file',
            state: 'completed',
          },
        ],
        containers: [
          '.agent/clean-initialization-history',
          '.agent/clean-initialization-history/test',
          archiveRoot,
        ].map((container) => ({ path: container, state: 'completed', identity: 'container-id' })),
        phase: prepared ? 'initializing' : 'archive_complete',
        prepared: prepared
          ? {
              intent: prepared.intent,
              rootIdentity: prepared.rootIdentity,
              bundleIdentity: prepared.bundleIdentity,
              projectIdentities: prepared.projectIdentities,
              resourceDigest: prepared.resourceDigest,
            }
          : null,
        initialization: prepared ? 'issued' : 'not-started',
      }),
    ) + '\n'
  );
}

export function preparedIntentReceipt(intent: string) {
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

export function checkExecutorSnapshot<T extends { executorModel: string }>(
  request: T,
  prepare: (input: T) => PreparedInitialization,
) {
  let reads = 0;
  let mapReads = 0;

  const observed = {
    ...request,
    get executorModel() {
      return ++reads === 1 ? request.executorModel : 'different-model';
    },
    get legacyProjectIdMap() {
      if (++mapReads > 1) throw new Error('Project mapping read after validation');

      return undefined;
    },
  };

  const prepared = prepare(observed);
  expect(reads).toBe(1);
  expect(mapReads).toBe(1);
  const toString = mock(() => request.executorModel);
  const invalid = Object.defineProperty({ ...request }, 'executorModel', { value: { toString } });
  expect(() => prepare(invalid)).toThrow('Executor model is not a supported scalar');
  expect(toString).not.toHaveBeenCalled();

  return prepared;
}
