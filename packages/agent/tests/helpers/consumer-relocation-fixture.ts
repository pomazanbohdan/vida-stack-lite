import { createHash } from 'node:crypto';
import { freezeConsumerRelocation } from '../../bin/consumer-configuration-operation.ts';
import type { ConsumerConfigurationOperation } from '../../bin/consumer-configuration-validation.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { deriveWorkspaceId } from '../../src/workspace-identity.ts';

export const encoded = (bytes: Uint8Array) => ({
  base64: Buffer.from(bytes).toString('base64'),
  sha256: createHash('sha256').update(bytes).digest('hex'),
});

export function relocationRecord(
  request: Parameters<typeof freezeConsumerRelocation>[0],
  capture: Parameters<typeof freezeConsumerRelocation>[1],
) {
  const root = request.projectRoot;
  const identity = requireSafeRepositoryAccess(root).directoryIdentity('.', 'configuration root');
  const relocation = freezeConsumerRelocation(request, capture, identity);

  const record = {
    schema: 'ConsumerConfigurationOperation/v2',
    version: 2,
    operation_id: capture.plan.operation_id,
    root,
    root_identity: identity,
    workspace_id: deriveWorkspaceId(request.repository, root),
    request,
    binding: capture.plan.binding,
    before: capture.before.map(encoded),
    target: encoded(Buffer.from(capture.targetConfig)),
    receipt: null,
    progress: 'intent',
    relocation,
  } satisfies ConsumerConfigurationOperation;

  return record;
}
