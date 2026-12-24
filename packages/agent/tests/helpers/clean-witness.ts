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
