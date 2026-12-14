import { sessionHandoffDatabaseRelativePath } from '../config/project-paths.js';
import {
  openAdmittedWorkspaceDatabase,
  closeWorkspaceDatabaseWithAdmission,
} from '../config/storage-read-admission.js';
import { requireSafeRepositoryAccess } from '../config/safe-repository-access.js';
import { deriveWorkspaceId } from '../workspace-identity.js';
import { inspectLocalSessionSnapshot, type LocalSessionInspectionInput } from './mastra-session-ledger.js';

export { inspectLocalSessionSnapshot };

/** Pure persisted-state inspection; it never constructs an execution capability. */
export function inspectLocalSession(input: LocalSessionInspectionInput) {
  requireSafeRepositoryAccess(input.repositoryRoot);
  const workspaceId = deriveWorkspaceId(input.config.repository.repository_id, input.repositoryRoot);

  const db = openAdmittedWorkspaceDatabase(
    input.repositoryRoot,
    sessionHandoffDatabaseRelativePath(input.config),
    workspaceId,
    true,
  );

  try {
    return inspectLocalSessionSnapshot(input, workspaceId, db);
  } finally {
    closeWorkspaceDatabaseWithAdmission(db);
  }
}
