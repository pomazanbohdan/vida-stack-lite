import { runtimeConfigDigest, type AgentRuntimeConfig } from '../config/runtime-config.js';
import { requireSafeRepositoryAccess } from '../config/safe-repository-access.js';
import type { HostStateSnapshot, HostStateStore } from '../host-state.js';
import type { DevelopmentTaskPacket } from './mastra-boundary.js';
import type { SessionBridgeRequest } from './mastra-session-bridge.js';
import type { MastraSessionLedgerSnapshot } from './persistent-session-handoff.js';
import {
  snapshotAdmittedTaskSources,
  snapshotDeclaredSources,
  type ScopedSourceSnapshot,
} from './scoped-source-snapshot.js';
import type { SessionAgentAction } from './session-handoff.js';

interface ObservedActionInput {
  repositoryRoot: string;
  journal: Pick<MastraSessionLedgerSnapshot, 'state'>;
  config: AgentRuntimeConfig;
  packet: DevelopmentTaskPacket;
  host?: HostStateSnapshot;
  sourceStore?: Pick<HostStateStore, 'snapshotCurrentTaskSourceSources'>;
}

export function observedSourceDigest(input: ObservedActionInput, scope: ScopedSourceSnapshot): string {
  const paths = scope.entries.map(({ path }) => path);
  const { sourceStore, host, repositoryRoot, journal } = input;

  if (sourceStore && host) {
    return snapshotAdmittedTaskSources({
      store: sourceStore,
      host,
      canonicalHostRoot: repositoryRoot,
      paths,
      attempt: journal.state.attempt,
    }).digest;
  }

  return snapshotDeclaredSources(requireSafeRepositoryAccess(repositoryRoot), paths).digest;
}

export function matchesObservedAction(
  { packet, journal, config }: ObservedActionInput,
  action: SessionAgentAction,
  request: SessionBridgeRequest,
): boolean {
  return (
    action.stage_id === request.stage_id &&
    action.role === request.role &&
    action.assignment_index === request.assignment_index &&
    request.run_id === journal.state.run_id &&
    request.workflow_id === packet.workflow_id &&
    request.scope_digest === packet.source_revision &&
    request.config_digest === runtimeConfigDigest(config)
  );
}
