/**
 * Leaf owner for the corrective-authority cluster: the assignment authorization
 * schema, the implementation-path selection and retention rules, corrective
 * scope verification and the authorization-artifact reader. All definitions
 * moved verbatim from mastra-session-ledger.ts (B-E20bz8 SCC segment 2a leaf
 * extraction) so final-assurance and the ledger's binding-validation cluster
 * can import them without the ledger value edge. This module is a leaf: its
 * only imports are zod, the node crypto/buffer primitives and the
 * contracts/config/lifecycle type sources, none of which import the ledger.
 * The text, digest, requireAssurance and sha256 primitives are leaf-local
 * copies, matching the ledger header's identical-copies precedent.
 */
import { createHash } from 'node:crypto';
import type { Buffer } from 'node:buffer';
import { z } from 'zod';
import { requireSafeRepositoryAccess } from '../config/safe-repository-access.js';
import { isPlainRecord } from '../contracts/canonical-json-core.js';
import { canonicalJson } from '../contracts/public-ingress.js';
import type { WorkState } from '../host-state-types.js';
import type { LifecycleArtifactReference } from '../lifecycle/lifecycle-state.js';

const text = z.string().min(1).max(512);
const digest = z.string().regex(/^[a-f0-9]{64}$/);

function requireAssurance(value: {} | null | undefined, message: string): asserts value {
  if (!value) throw new Error('GAP-FINAL-ASSURANCE-001: ' + message);
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export const correctiveAssignmentAuthorizationSchema = z
  .object({
    schema: z.literal('CorrectiveAssignmentAuthorization/v1'),
    work_id: text,
    attempt: z.number().int().positive(),
    run_id: text,
    correction_generation: z.number().int().positive(),
    source_revision: text,
    scope_id: text,
    config_digest: digest,
    implementation_fingerprint: digest,
    ac_ids: z.array(text).min(1),
    allowed_paths: z.array(text).min(1),
    stage_ids: z.array(text).min(1),
    predecessor_attempt_ids: z.array(digest),
    failed_action_ids: z.array(digest).min(1),
    user_instruction_ref: text,
    issued_at: z.string().datetime(),
    work_version: z.object({ revision: z.number().int().positive(), digest }).strict(),
    ledger_version: z.object({ revision: z.number().int().positive(), digest }).strict(),
    journal_version: z.object({ revision: z.number().int().positive(), digest }).strict(),
    engine_run_id: z.string().uuid(),
    base_run_id: text,
  })
  .strict();

export type CorrectiveAuthorization = z.infer<typeof correctiveAssignmentAuthorizationSchema>;

export function selectCorrectiveImplementationPaths(work: WorkState, requested: readonly string[]): readonly string[] {
  const selection = new Set(requested);
  const paths = work.binding.implementation_paths.filter((path) => selection.has(path));
  requireAssurance(
    paths.length > 0 && paths.length === requested.length,
    'corrective implementation paths exceed admitted Source scope or contain duplicates',
  );

  return paths;
}

/** Retain the complete fingerprint scope. The authorization may restrict the writable subset. */
export function correctiveImplementationPaths(work: WorkState, authorized: readonly string[]): readonly string[] {
  const original = work.lifecycle.scope.allowed_paths;

  return original.length === authorized.length && original.every((path, index) => path === authorized[index])
    ? work.binding.implementation_paths
    : selectCorrectiveImplementationPaths(work, authorized);
}

export function verifyCorrectiveScope(
  work: WorkState,
  root: string,
  authorized: readonly string[],
  capturedScope?: Buffer,
): readonly string[] {
  const paths = correctiveImplementationPaths(work, authorized);

  if (paths === work.binding.implementation_paths) return paths;
  const reference = work.contracts.scope;

  const bytes =
    capturedScope ?? requireSafeRepositoryAccess(root).readBytes(reference.path, 'admitted corrective scope');

  requireAssurance(
    sha256(bytes) === reference.sha256 && reference.sha256 === work.binding.scope_contract_digest,
    'corrective authority contract differs',
  );
  const scope: unknown = JSON.parse(bytes.toString('utf8'));
  requireAssurance(
    isPlainRecord(scope) &&
      Array.isArray(scope.allowed_paths) &&
      canonicalJson(scope.allowed_paths) === canonicalJson(work.lifecycle.scope.allowed_paths),
    'corrective authority contract differs',
  );

  return paths;
}

export function readCorrectiveAuthorizationArtifact(
  root: string,
  ref: Pick<LifecycleArtifactReference, 'path' | 'sha256'>,
): CorrectiveAuthorization {
  const bytes = requireSafeRepositoryAccess(root).readBytes(ref.path, 'current corrective binding');
  requireAssurance(bytes.length <= 64 * 1024 && sha256(bytes) === ref.sha256, 'corrective authority bytes differ');

  return correctiveAssignmentAuthorizationSchema.parse(JSON.parse(bytes.toString('utf8')));
}
