/**
 * Leaf owner for the work-session-binding validation cluster: the run-binding
 * identity checks and the corrective-authority binding readers. All definitions
 * moved verbatim from mastra-session-ledger.ts (B-E20bz10 SCC segment 2b,
 * strategy v4 Track 3); the cluster was originally extracted from
 * final-assurance.ts and inspect-local-session.ts to break the ledger ->
 * inspect-local-session -> final-assurance import cycle (B-D2b edge A). Its
 * corrective-authority dependencies (authorization schema, artifact reader and
 * scope verification) come from the corrective-authority leaf (B-E20bz8 SCC
 * segment 2a). This module is a leaf: its only imports are the node buffer
 * primitive, the corrective-execution and corrective-authority contracts, the
 * contracts canonical-json source and type-only sources, none of which import
 * the ledger. The requireAssurance primitive is a leaf-local copy, matching
 * the corrective-authority leaf's identical-copies precedent.
 */
import { Buffer } from 'node:buffer';
import { canonicalJson } from '../contracts/public-ingress.js';
import { correctiveExecutionSchema, type CorrectiveExecution } from './corrective-execution-contract.js';
import {
  correctiveAssignmentAuthorizationSchema,
  readCorrectiveAuthorizationArtifact,
  verifyCorrectiveScope,
  type CorrectiveAuthorization,
} from './corrective-authority.js';
import type { CorrectiveAuthorityLineage } from './historical-corrective-rebind.js';
import type { WorkState } from '../host-state-types.js';

function requireAssurance(value: {} | null | undefined, message: string): asserts value {
  if (!value) throw new Error('GAP-FINAL-ASSURANCE-001: ' + message);
}

type WorkSessionRunBinding = {
  attempt: number;
  run_id: string;
  corrective_execution?: CorrectiveExecution | null;
};

/** Pure base/engine identity check; current authorization bytes are checked separately. */
export function validateWorkSessionRunBinding(work: WorkState, state: WorkSessionRunBinding): void {
  const execution = state.corrective_execution;

  if (!execution) {
    requireAssurance(
      state.run_id === work.execution.run_id && work.lifecycle.assurance.correction_count === 0,
      'base session binding differs',
    );

    return;
  }

  correctiveExecutionSchema.parse(execution);
  requireAssurance(
    state.run_id === execution.engine_run_id &&
      execution.base_run_id === work.execution.run_id &&
      execution.correction_generation === work.lifecycle.assurance.correction_count,
    'corrective session binding differs',
  );
}

/** One current Host binding for the base run and explicitly authorized engine subrun. */
export function validateWorkSessionBindingAndReturnCorrectiveAuthority(
  work: WorkState,
  state: WorkSessionRunBinding,
  root?: string,
  capturedScope?: Buffer,
  lineage?: CorrectiveAuthorityLineage,
): CorrectiveAuthorization | null {
  validateWorkSessionRunBinding(work, state);
  const execution = state.corrective_execution;

  if (!execution) return null;

  return readValidatedCorrectiveAuthority(work, state, execution, root, capturedScope, lineage);
}

type CorrectiveAuthorityContract = Pick<
  ReturnType<typeof correctiveAssignmentAuthorizationSchema.parse>,
  | 'attempt'
  | 'work_id'
  | 'run_id'
  | 'base_run_id'
  | 'engine_run_id'
  | 'correction_generation'
  | 'source_revision'
  | 'scope_id'
  | 'config_digest'
> & {
  readonly ac_ids: readonly string[];
  readonly stage_ids: readonly string[];
};

export function matchingCorrectiveLineage(
  work: WorkState,
  authority: Pick<CorrectiveAuthorization, 'config_digest'>,
  lineage: CorrectiveAuthorityLineage | undefined,
): CorrectiveAuthorityLineage | undefined {
  if (
    lineage !== undefined &&
    authority.config_digest === lineage.priorBinding.config_digest &&
    canonicalJson(work.binding) === canonicalJson(lineage.successorBinding)
  )
    return lineage;

  return undefined;
}

function readValidatedCorrectiveAuthority(
  work: WorkState,
  state: WorkSessionRunBinding,
  execution: CorrectiveExecution,
  root?: string,
  capturedScope?: Buffer,
  lineage?: CorrectiveAuthorityLineage,
): CorrectiveAuthorization {
  requireAssurance(root, 'corrective session binding differs');
  requireAssurance(
    work.lifecycle.references.some(
      (ref) =>
        ref.kind === 'correction_authorization' &&
        ref.decision === 'approved' &&
        ref.artifact_schema === execution.authorization.schema &&
        ref.path === execution.authorization.path &&
        ref.sha256 === execution.authorization.sha256,
    ),
    'consumed Host correction authority missing',
  );
  const authority = readCorrectiveAuthorizationArtifact(root, execution.authorization);

  const authorityBinding: CorrectiveAuthorityContract = {
      attempt: authority.attempt,
      work_id: authority.work_id,
      run_id: authority.run_id,
      base_run_id: authority.base_run_id,
      engine_run_id: authority.engine_run_id,
      correction_generation: authority.correction_generation,
      source_revision: authority.source_revision,
      scope_id: authority.scope_id,
      config_digest: authority.config_digest,
      ac_ids: authority.ac_ids,
      stage_ids: authority.stage_ids,
    },
    expectedBinding: CorrectiveAuthorityContract = {
      attempt: state.attempt,
      work_id: work.binding.lifecycle_work_id,
      run_id: execution.base_run_id,
      base_run_id: execution.base_run_id,
      engine_run_id: execution.engine_run_id,
      correction_generation: execution.correction_generation,
      source_revision: work.binding.work_source_revision,
      scope_id: work.binding.scope_id,
      config_digest: work.binding.config_digest,
      ac_ids: work.binding.ac_ids,
      stage_ids: execution.stage_ids,
    },
    authorityBindingJson = canonicalJson(authorityBinding),
    expectedBindingJson = canonicalJson(expectedBinding);
  // Authority-lineage join (S-D2): the consumed gen-N authority names the
  // retained A binding; it validates against the successor B binding only
  // when A is the retained per-attempt binding joined A→B for this attempt
  // and every other contract field is equal.

  const matched = matchingCorrectiveLineage(work, authority, lineage);

  const lineageJoined =
    matched !== undefined &&
    canonicalJson({ ...authorityBinding, config_digest: matched.successorBinding.config_digest }) ===
      expectedBindingJson;

  requireAssurance(
    Buffer.byteLength(authorityBindingJson, 'utf8') <= 64 * 1024 &&
      Buffer.byteLength(expectedBindingJson, 'utf8') <= 64 * 1024 &&
      (authorityBindingJson === expectedBindingJson || lineageJoined),
    'corrective authority contract differs',
  );
  verifyCorrectiveScope(work, root, authority.allowed_paths, capturedScope);

  return authority;
}
/** One current Host binding for the base run and explicitly authorized engine subrun. */

export function validateWorkSessionBinding(
  work: WorkState,
  state: WorkSessionRunBinding,
  root?: string,
  lineage?: CorrectiveAuthorityLineage,
): void {
  validateWorkSessionBindingAndReturnCorrectiveAuthority(work, state, root, undefined, lineage);
}
