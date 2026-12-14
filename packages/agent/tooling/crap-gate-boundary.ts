import type { ValidateFunction } from 'ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';
import path from 'node:path';
import type { CanonicalJsonValue } from '../src/contracts/canonical-json-core.ts';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import crossRoleSchema from '../schemas/scoped-crap-cross-role-identity-reuse.v1.schema.json' with { type: 'json' };
import identityReuseRecordSchema from '../schemas/scoped-crap-identity-reuse-record.v1.schema.json' with { type: 'json' };
import frozenRowSchema from '../schemas/scoped-crap-frozen-lineage-row.v1.schema.json' with { type: 'json' };
import lineageSchema from '../schemas/scoped-crap-lineage-budget-plan.v1.schema.json' with { type: 'json' };
import planSchema from '../schemas/scoped-crap-budget-plan.v1.schema.json' with { type: 'json' };
import receiptSchema from '../schemas/scoped-crap-applicability-receipt.v1.schema.json' with { type: 'json' };
import sourcePathSchema from '../schemas/reviewed-crap-source-path-array.v1.schema.json' with { type: 'json' };
import bindingsSchema from '../schemas/scoped-crap-current-source-bindings.v1.schema.json' with { type: 'json' };
import responsibilitySchema from '../schemas/scoped-crap-responsibility-review.v1.schema.json' with { type: 'json' };
import sourceMappingRecordSchema from '../schemas/reviewed-crap-source-mapping-record.v1.schema.json' with { type: 'json' };
import planRecordSchema from '../schemas/scoped-crap-lineage-plan-record.v1.schema.json' with { type: 'json' };
import baselineEvidenceSchema from '../schemas/baseline-function-evidence.v1.schema.json' with { type: 'json' };
import runtimeReferenceSchema from '../schemas/scoped-crap-runtime-reference.v1.schema.json' with { type: 'json' };
import baselineBudgetSchema from '../schemas/scoped-crap-baseline-function-budget.v1.schema.json' with { type: 'json' };
import newFunctionBudgetSchema from '../schemas/scoped-crap-new-function-budget.v1.schema.json' with { type: 'json' };
import removalDispositionSchema from '../schemas/scoped-crap-removal-disposition.v1.schema.json' with { type: 'json' };
import sourceDispositionSchema from '../schemas/scoped-crap-source-disposition.v1.schema.json' with { type: 'json' };
import maintainedMutationSourcesSchema from '../schemas/maintained-source-inventory-mutation-sources.v1.schema.json' with { type: 'json' };
import retainedRowSchema from '../schemas/reviewed-crap-retained-function-row.v1.schema.json' with { type: 'json' };
import originalSourceInventorySchema from '../schemas/reviewed-crap-original-source-inventory.v1.schema.json' with { type: 'json' };

/**
 * Typed boundary for the CRAP gate artifacts consumed by tooling/crap-gate.ts:
 * the pinned local-only non-applicability receipt, the frozen CRAP budget plan
 * including its row tiers (frozen baseline function budgets, new function
 * budgets, removal dispositions and reviewed source dispositions), the
 * reviewed function lineage budget document, the reviewed row shapes
 * validated inside the scoped proof routes, and the maintained source
 * inventory mutation-source tier consumed by the main gate route. The owning
 * JSON Schemas keep single ownership of acceptance: each parsed payload is
 * validated here by the compiled validators below, and the gate works with
 * the typed mirrors instead of dictionaries.
 *
 * The mirrors intentionally mirror the legacy hand-rolled guard sets field
 * for field, including their leniencies: the frozen-row and lineage schemas
 * leave their row/ceiling tiers unconstrained because the legacy gate
 * validated those downstream with their own fixed messages, and the receipt
 * schema duplicates the frozen fsSafeApplicabilityReview pins that live in
 * tooling/crap-gate.ts (those pins change only through explicit review
 * updates, which must update the schema in the same change).
 *
 * Checks JSON Schema cannot express remain code checks in the gate with the
 * same fixed messages: order-sensitive equality of receipt sources and
 * original aliases, run-id equality, absolute coverage paths, code-unit
 * lengths, disposition-sum emptiness, evidence-reference trim length,
 * repository containment, duplicate paths across the current Source
 * selections and binding records, exact selection-and-byte correspondence,
 * responsibility owner-path equality and UTF-16 finding length, the reviewed
 * lineage plan record guard, the identity-reuse trim/successor-binding and
 * source-mapping trim code tiers, and the cross-role evidence trim and
 * owner-binding/inventory tiers, the baseline evidence safe-integer bound, the
 * CRAP formula check and the historical runtime reference trim/absolute/
 * containment tiers, the frozen baseline budget safe-integer ceilings and
 * cross-field ceilings comparison and rationale trim, the new-function-budget
 * and removal-disposition rationale trims, the source-disposition
 * duplicate-path and rationale trim tiers, the frozen budget plan row
 * collection array tiers, the reviewed v2 retained row rationale trim and
 * safe-integer ceiling mirrors, and the published package source inventory
 * pattern filter (a schema rejects the whole array instead of filtering
 * non-matching entries out of it), and the two runtime selection predicates
 * (identity prefix membership against a runtime source selection and
 * frozen-row selected-source membership), which JSON Schema cannot express
 * because both collections arrive at runtime. Rejection messages reproduce
 * the legacy guard messages exactly, including the plan prerequisite and the
 * current Source bindings check order, so the schema migration is
 * behavior-preserving. The mirrors are maintained by hand and pinned by the
 * compile-time contract at the bottom of this file.
 */

/** Field-tier mirror of `scoped-crap-applicability-receipt.v1.schema.json`. */
export interface FsSafeApplicabilityReceipt {
  readonly schema: 'VidaScopedCrapApplicabilityNA/v1';
  readonly status: 'reviewed-not-applicable';
  readonly contour: 'bun-fs-safe-attestation';
  readonly qualification_scope: 'reviewed-data-only-crap-applicability';
  readonly full_qualification: false;
  readonly baseline_ref: 'b549951';
  readonly baseline_commit: 'b5499511e64b2165a8c97ae3d2b455b25b1ac5b6';
  readonly budget_commit: '93628e28772dbffcbb503fbb27e5a4977a86f814';
  readonly budget_review_key: 'scope_review_fs_safe_attestation_na_20261018';
  readonly budget_file: '.agent/work/core-runtime-reactivation/crap-budgets.reviewed-partial.v1.json';
  readonly budget_sha256: '45eab77d8dc4908ea0df08f7470c149c387e20fe751536600f7c8e05e4c90e4b';
  readonly run_id: string;
  readonly coverage_run_id: string;
  readonly coverage_report: string;
  readonly coverage_report_sha256: string;
  readonly manifest_sha256: string;
  readonly sources: readonly { readonly path: string; readonly sha256: string }[];
  readonly test_inputs: unknown;
  readonly tool_inputs: unknown;
  readonly module_inputs: unknown;
  readonly test_selection: unknown;
  readonly current_callable_count: 0;
  readonly original_callable_count: 0;
  readonly original_aliases: readonly { readonly path: string; readonly status: 'absent' }[];
  readonly maximum_complexity: null;
  readonly maximum_crap: null;
  readonly limits: string;
}

/** Field-tier mirror of the staged `VidaCrapBudgetPlan/v1` guard tiers. */
export interface CrapBudgetPlan {
  readonly schema: 'VidaCrapBudgetPlan/v1';
  readonly baseline_ref: 'b549951';
  readonly baseline_functions: readonly unknown[];
  readonly new_functions: readonly unknown[];
  readonly removed_functions: readonly unknown[];
  readonly new_sources: readonly unknown[];
  readonly removed_sources: readonly unknown[];
  readonly baseline_coverage_report_ref: string;
  readonly baseline_coverage_report_sha256: string;
  readonly baseline_runtime_executable_ref?: unknown;
}

/** Draft-tier mirror of `scoped-crap-frozen-lineage-row.v1.schema.json`. */
type FrozenLineageRowDraft = {
  readonly identity: string;
  readonly current_identity: string;
  readonly rationale: string;
  readonly baseline_complexity?: unknown;
  readonly max_complexity?: unknown;
  readonly max_crap?: unknown;
};

/** Field-tier mirror of `scoped-crap-cross-role-identity-reuse.v1.schema.json`. */
export type ScopedCrossRoleIdentityReuse = {
  readonly identity: string;
  readonly current_owner_original_identity: string;
  readonly rationale: string;
};

/** Field-tier mirror of `scoped-crap-identity-reuse-record.v1.schema.json`. */
interface ScopedCrapIdentityReuseRecord {
  readonly original_identity: string;
  readonly successor_identity: string;
  readonly rationale: string;
}

/** Field-tier mirror of `reviewed-crap-source-mapping-record.v1.schema.json`. */
interface ReviewedSourceMappingRecord {
  readonly original_path: string;
  readonly current_path: string;
  readonly rationale: string;
}

/** Field-tier mirror of the binding record tier of `scoped-crap-current-source-bindings.v1.schema.json`. */
interface ScopedCrapCurrentSourceBinding {
  readonly file: string;
  readonly sha256: string;
}

/**
 * Partial-tier mirror of the review tier of
 * `scoped-crap-current-source-bindings.v1.schema.json`. The review payload
 * carries further keys the guard never reads, so the mirror enumerates only
 * the guarded binding array.
 */
interface ScopedCrapCurrentSourceBindingsReview {
  readonly current_source_bindings: readonly ScopedCrapCurrentSourceBinding[];
}

/** Field-tier mirror of `scoped-crap-responsibility-review.v1.schema.json`. */
interface ScopedCrapResponsibilityReview {
  readonly original_owner_path: 'packages/agent/src/config/safe-repository-access.ts';
  readonly current_owner_path: string;
  readonly finding: string;
}

/**
 * Record-tier mirror of the reviewed lineage plan document read by
 * latestScopedCrapBudgetRef: its guard is record-ness only, and the index
 * signature exposes the review keys the selection loop reads. The document
 * tier stays owned by the separate lineage budget schema.
 */
type ReviewedLineagePlanRecord = {
  readonly [key: string]: CanonicalJsonValue | undefined;
};

/**
 * Field-tier mirror of the row tier of `baseline-function-evidence.v1.schema.json`:
 * the guarded fields of a baseline coverage evidence row. The legacy guard
 * never counted own keys and preserved additional properties by spread, so the
 * mirror enumerates only the guarded fields. The safe-integer upper bound on
 * complexity stays a code mirror in the boundary because JSON Schema admits
 * integers beyond 2^53-1.
 */
interface BaselineEvidenceRowMirror {
  readonly identity: string;
  readonly complexity: number;
  readonly coverage: number;
  readonly crap: number;
}

/**
 * Document-tier mirror of `scoped-crap-lineage-budget-plan.v1.schema.json`.
 * The document is JSON.parse output, so its review-tier entries and row items
 * are structural JSON values; the schema leaves the row tier unconstrained
 * because rows are validated downstream (scopedCrapFunctionProof) with their
 * own messages. The index signature exposes the review keys the typed fields
 * do not enumerate; the scopedBudgetReviews pins select which one the route
 * reads.
 */
type ReviewedCrapLineagePlanBudget = {
  readonly schema: 'VidaReviewedFunctionLineagePartial/v1';
  readonly baseline_ref: 'b549951';
  readonly baseline_functions: CanonicalJsonValue[];
  readonly new_functions?: CanonicalJsonValue;
  readonly removed_functions?: CanonicalJsonValue;
  readonly [key: string]: CanonicalJsonValue | undefined;
};

/**
 * Field-tier mirror of the staged frozen baseline function budget guard
 * tiers: the guarded fields of a baseline_functions row. Additional
 * properties stay allowed because the legacy guard never counted own keys and
 * preserved them by spread.
 */
interface BaselineFunctionBudgetRow {
  readonly identity: string;
  readonly current_identity: string;
  readonly baseline_complexity: number;
  readonly baseline_coverage: number;
  readonly baseline_crap: number;
  readonly max_complexity: number;
  readonly max_crap: number;
  readonly rationale: string;
}

/** Field-tier mirror of the staged new function budget guard tiers. */
interface NewFunctionBudgetRow {
  readonly identity: string;
  readonly max_complexity: number;
  readonly max_crap: number;
  readonly rationale: string;
}

/** Field-tier mirror of the removed function disposition guard tier. */
interface RemovalDispositionRow {
  readonly identity: string;
  readonly rationale: string;
}

/** Field-tier mirror of the reviewed source disposition guard tier. */
interface SourceDispositionRow {
  readonly path: string;
  readonly rationale: string;
}

/**
 * Field-tier mirror of `reviewed-crap-retained-function-row.v1.schema.json`.
 * The mapping and ceilings tiers own the guarded fields; baseline_complexity
 * is read by the gate's cross-field comparison without a type check, so the
 * mirror carries it as the payload-tier canonical JSON value it may be.
 */
interface ReviewedRetainedFunctionRow {
  readonly identity: string;
  readonly current_identity: string;
  readonly rationale: string;
  readonly max_complexity: number;
  readonly max_crap: number;
  readonly baseline_complexity?: CanonicalJsonValue;
}

/**
 * Partial-tier mirror of the mutation-source tier of the maintained source
 * inventory consumed by the gate: the guarded tier of the inventory
 * dictionary the gate reads. The inventory carries further maintained-source
 * collections the guard never reads, so the mirror enumerates only the
 * guarded tier; additional properties stay allowed because the legacy guard
 * never counted own keys.
 */
interface MaintainedSourceMutationTier {
  readonly mutationSources: readonly string[];
}

interface CrapGateBoundaryValidators {
  readonly receipt: ValidateFunction<FsSafeApplicabilityReceipt>;
  readonly planIdentity: ValidateFunction<CrapBudgetPlan>;
  readonly planStatus: ValidateFunction<CrapBudgetPlan>;
  readonly planDispositionArrays: ValidateFunction<CrapBudgetPlan>;
  readonly planEvidenceFields: ValidateFunction<CrapBudgetPlan>;
  readonly frozenLineageRow: ValidateFunction<FrozenLineageRowDraft>;
  readonly crossRoleIdentityReuse: ValidateFunction<ScopedCrossRoleIdentityReuse>;
  readonly identityReuseRecord: ValidateFunction<ScopedCrapIdentityReuseRecord>;
  readonly sourceMappingRecord: ValidateFunction<ReviewedSourceMappingRecord>;
  readonly sourcePathArray: ValidateFunction<string[]>;
  readonly lineageBudget: ValidateFunction<ReviewedCrapLineagePlanBudget>;
  readonly bindingsReview: ValidateFunction<ScopedCrapCurrentSourceBindingsReview>;
  readonly bindingRecord: ValidateFunction<ScopedCrapCurrentSourceBinding>;
  readonly responsibilityReview: ValidateFunction<ScopedCrapResponsibilityReview>;
  readonly lineagePlanRecord: ValidateFunction<ReviewedLineagePlanRecord>;
  readonly evidenceFunctions: ValidateFunction<readonly unknown[]>;
  readonly evidenceRow: ValidateFunction<BaselineEvidenceRowMirror>;
  readonly runtimeReference: ValidateFunction<string>;
  readonly baselineBudgetRows: ValidateFunction<readonly unknown[]>;
  readonly baselineBudgetCorrespondence: ValidateFunction<BaselineFunctionBudgetRow>;
  readonly baselineBudgetMeasurements: ValidateFunction<BaselineFunctionBudgetRow>;
  readonly baselineBudgetCeilings: ValidateFunction<BaselineFunctionBudgetRow>;
  readonly baselineBudgetRationale: ValidateFunction<BaselineFunctionBudgetRow>;
  readonly newBudgetRows: ValidateFunction<readonly unknown[]>;
  readonly newBudgetIdentity: ValidateFunction<NewFunctionBudgetRow>;
  readonly newBudgetCeilings: ValidateFunction<NewFunctionBudgetRow>;
  readonly newBudgetRationale: ValidateFunction<NewFunctionBudgetRow>;
  readonly removalDispositionRows: ValidateFunction<readonly unknown[]>;
  readonly removalDispositionRecord: ValidateFunction<RemovalDispositionRow>;
  readonly sourceDispositionRecord: ValidateFunction<SourceDispositionRow>;
  readonly maintainedMutationSources: ValidateFunction<MaintainedSourceMutationTier>;
  readonly retainedRowMapping: ValidateFunction<ReviewedRetainedFunctionRow>;
  readonly retainedRowCeilings: ValidateFunction<ReviewedRetainedFunctionRow>;
  readonly originalSourceInventory: ValidateFunction<string[]>;
}

let validators: CrapGateBoundaryValidators | undefined;

function compileValidators(): CrapGateBoundaryValidators {
  if (validators !== undefined) return validators;
  const ajv = new Ajv2020({ strict: true, allErrors: true, ownProperties: true });
  validators = Object.freeze({
    receipt: ajv.compile<FsSafeApplicabilityReceipt>(receiptSchema),
    planIdentity: ajv.compile<CrapBudgetPlan>(planSchema.$defs.identity),
    planStatus: ajv.compile<CrapBudgetPlan>(planSchema.$defs.status),
    planDispositionArrays: ajv.compile<CrapBudgetPlan>(planSchema.$defs.dispositions),
    planEvidenceFields: ajv.compile<CrapBudgetPlan>(planSchema.$defs.evidence),
    frozenLineageRow: ajv.compile<FrozenLineageRowDraft>(frozenRowSchema),
    crossRoleIdentityReuse: ajv.compile<ScopedCrossRoleIdentityReuse>(crossRoleSchema),
    identityReuseRecord: ajv.compile<ScopedCrapIdentityReuseRecord>(identityReuseRecordSchema),
    sourceMappingRecord: ajv.compile<ReviewedSourceMappingRecord>(sourceMappingRecordSchema),
    sourcePathArray: ajv.compile<string[]>(sourcePathSchema),
    lineageBudget: ajv.compile<ReviewedCrapLineagePlanBudget>(lineageSchema),
    bindingsReview: ajv.compile<ScopedCrapCurrentSourceBindingsReview>(bindingsSchema),
    bindingRecord: ajv.compile<ScopedCrapCurrentSourceBinding>(bindingsSchema.$defs.binding),
    responsibilityReview: ajv.compile<ScopedCrapResponsibilityReview>(responsibilitySchema),
    lineagePlanRecord: ajv.compile<ReviewedLineagePlanRecord>(planRecordSchema),
    evidenceFunctions: ajv.compile<readonly unknown[]>(baselineEvidenceSchema.$defs.functions),
    evidenceRow: ajv.compile<BaselineEvidenceRowMirror>(baselineEvidenceSchema.$defs.row),
    runtimeReference: ajv.compile<string>(runtimeReferenceSchema),
    baselineBudgetRows: ajv.compile<readonly unknown[]>(baselineBudgetSchema.$defs.rows),
    baselineBudgetCorrespondence: ajv.compile<BaselineFunctionBudgetRow>(baselineBudgetSchema.$defs.correspondence),
    baselineBudgetMeasurements: ajv.compile<BaselineFunctionBudgetRow>(baselineBudgetSchema.$defs.measurements),
    baselineBudgetCeilings: ajv.compile<BaselineFunctionBudgetRow>(baselineBudgetSchema.$defs.ceilings),
    baselineBudgetRationale: ajv.compile<BaselineFunctionBudgetRow>(baselineBudgetSchema.$defs.rationale),
    newBudgetRows: ajv.compile<readonly unknown[]>(newFunctionBudgetSchema.$defs.rows),
    newBudgetIdentity: ajv.compile<NewFunctionBudgetRow>(newFunctionBudgetSchema.$defs.identity),
    newBudgetCeilings: ajv.compile<NewFunctionBudgetRow>(newFunctionBudgetSchema.$defs.ceilings),
    newBudgetRationale: ajv.compile<NewFunctionBudgetRow>(newFunctionBudgetSchema.$defs.rationale),
    removalDispositionRows: ajv.compile<readonly unknown[]>(removalDispositionSchema.$defs.rows),
    removalDispositionRecord: ajv.compile<RemovalDispositionRow>(removalDispositionSchema.$defs.record),
    sourceDispositionRecord: ajv.compile<SourceDispositionRow>(sourceDispositionSchema.$defs.record),
    maintainedMutationSources: ajv.compile<MaintainedSourceMutationTier>(maintainedMutationSourcesSchema),
    retainedRowMapping: ajv.compile<ReviewedRetainedFunctionRow>(retainedRowSchema.$defs.mapping),
    retainedRowCeilings: ajv.compile<ReviewedRetainedFunctionRow>(retainedRowSchema.$defs.ceilings),
    originalSourceInventory: ajv.compile<string[]>(originalSourceInventorySchema),
  });

  return validators;
}

/** Schema-only receipt field tier; the gate adds its non-expressible code mirrors after this call. */
export function assertFsSafeScopedCrapApplicabilityReceipt(
  value: unknown,
): asserts value is FsSafeApplicabilityReceipt {
  const { receipt } = compileValidators();

  if (!receipt(value)) throw new Error('Invalid pinned local-only CRAP non-applicability receipt.');
}

function assertCrapPlanIdentityFields(value: unknown): asserts value is CrapBudgetPlan {
  const { planIdentity } = compileValidators();

  if (!planIdentity(value)) throw new Error('CRAP budget plan schema or published baseline ref is invalid.');
}

function assertCrapPlanPlanStatus(value: unknown): asserts value is CrapBudgetPlan {
  const { planStatus } = compileValidators();

  if (!planStatus(value)) throw new Error('CRAP budget plan is explicitly non-executable or non-exhaustive.');
}

function assertCrapPlanDispositionArrays(value: unknown): asserts value is CrapBudgetPlan {
  const { planDispositionArrays } = compileValidators();

  if (!planDispositionArrays(value))
    throw new Error('CRAP budget plan requires reviewed baseline and exact source/function addition/removal arrays.');
}

function assertCrapPlanEvidenceFields(value: unknown): asserts value is CrapBudgetPlan {
  const { planEvidenceFields } = compileValidators();

  if (!planEvidenceFields(value)) throw new Error('CRAP budget plan has no bound baseline coverage evidence.');
}

/**
 * Checks only frozen-plan prerequisites in the legacy guard order: identity,
 * status, disposition arrays, disposition-sum emptiness, evidence fields,
 * evidence-reference trim, then repository containment. Each stage keeps the
 * legacy fixed message; the semantic stages (emptiness, trim, containment)
 * are code checks the schema cannot express. Exact baseline/current
 * correspondence remains checkedPlan's job.
 */
export function assertCrapPlanPrerequisites(value: unknown, repoRoot: string): asserts value is CrapBudgetPlan {
  assertCrapPlanIdentityFields(value);
  assertCrapPlanPlanStatus(value);
  assertCrapPlanDispositionArrays(value);

  if (value.baseline_functions.length + value.removed_functions.length === 0)
    throw new Error('CRAP budget plan must include published baseline function dispositions.');

  assertCrapPlanEvidenceFields(value);

  if (value.baseline_coverage_report_ref.trim().length < 8)
    throw new Error('CRAP budget plan has no bound baseline coverage evidence.');

  const evidencePath = path.resolve(repoRoot, value.baseline_coverage_report_ref);
  const relativePath = path.relative(repoRoot, evidencePath).replaceAll('\\', '/');

  if (!relativePath || relativePath === '..' || relativePath.startsWith('../') || path.isAbsolute(relativePath))
    throw new Error('Baseline coverage evidence must remain inside the Source repository.');
}

/** Draft string tier of a frozen lineage row; the gate keeps its trim and ceiling checks. */
export function assertFrozenLineageRowDraft(value: unknown): asserts value is FrozenLineageRowDraft {
  const { frozenLineageRow } = compileValidators();

  if (!frozenLineageRow(value)) throw new Error('Scoped CRAP frozen correspondence is malformed.');
}

/** Exact three-key reviewed v4 record; the gate keeps its rationale trim check. */
export function assertCrossRoleIdentityReuseRecord(value: unknown): asserts value is ScopedCrossRoleIdentityReuse {
  const { crossRoleIdentityReuse } = compileValidators();

  if (!crossRoleIdentityReuse(value)) throw new Error('Scoped CRAP v4 cross-role identity reuse record is malformed.');
}

/**
 * Schema-owned record tier of a scoped CRAP v3 identity reuse record at the
 * pure correspondence proof site, keeping the legacy fixed message that also
 * covers the semantic tiers. The gate keeps the rationale trim length (>= 8
 * UTF-16 code units), successor distinctness, duplicate-original rejection,
 * inventory membership and retained-successor binding as code checks with the
 * same fixed message, because JSON Schema cannot express them.
 */
export function assertScopedCrapIdentityReuseBindingRecord(
  value: unknown,
): asserts value is ScopedCrapIdentityReuseRecord {
  const { identityReuseRecord } = compileValidators();

  if (!identityReuseRecord(value))
    throw new Error(
      'Scoped CRAP v3 identity reuse does not bind a retained successor and independently capped adapter.',
    );
}

/** Schema-owned record tier of a reviewed v3 identity reuse record on the correspondence route. */
export function assertReviewedIdentityReuseRecord(value: unknown): asserts value is ScopedCrapIdentityReuseRecord {
  const { identityReuseRecord } = compileValidators();

  if (!identityReuseRecord(value)) throw new Error('Reviewed v3 identity reuse record is malformed.');
}

/**
 * Schema-owned record tier of a reviewed v2 source mapping. The rationale
 * trim length (>= 8 UTF-16 code units) remains a code check in the gate with
 * the same fixed message because JSON Schema cannot express trim semantics.
 * Additional properties stay allowed because the legacy guard never counted
 * own keys.
 */
export function assertReviewedSourceMappingRecord(value: unknown): asserts value is ReviewedSourceMappingRecord {
  const { sourceMappingRecord } = compileValidators();

  if (!sourceMappingRecord(value)) throw new Error('Reviewed v2 source mapping is malformed or lacks rationale.');
}

/**
 * Schema-owned record tier of the reviewed v4 cross-role identity reuse
 * evidence on the correspondence route: the explicit array tier stays at the
 * route root with its fixed legacy message, and this boundary owns the exact
 * three-key record tier inside the loop. The rationale trim length (>= 8
 * UTF-16 code units) stays a code mirror with the same fixed message because
 * JSON Schema cannot express trim semantics. The pure correspondence proof
 * keeps its own interleaved owner-binding and inventory-completeness tiers in
 * the gate.
 */
export function reviewedCrossRoleIdentityReuseRecords(value: readonly unknown[]): ScopedCrossRoleIdentityReuse[] {
  const { crossRoleIdentityReuse } = compileValidators();
  const rows: ScopedCrossRoleIdentityReuse[] = [];

  for (const row of value) {
    if (!crossRoleIdentityReuse(row)) throw new Error('Scoped CRAP v4 cross-role identity reuse record is malformed.');

    if (row.rationale.trim().length < 8)
      throw new Error('Scoped CRAP v4 cross-role identity reuse record is malformed.');

    rows.push(row);
  }

  return rows;
}

/** Explicit reviewed path array; the legacy guard threw one fixed message. */
export function assertReviewedSourcePathArray(value: unknown): asserts value is string[] {
  const { sourcePathArray } = compileValidators();

  if (!sourcePathArray(value))
    throw new Error('Reviewed v3 Source additions and removals must be explicit path arrays.');
}

/** Reviewed lineage budget document tier read by the scoped CRAP route. */
export function assertReviewedCrapLineagePlanBudget(value: unknown): asserts value is ReviewedCrapLineagePlanBudget {
  const { lineageBudget } = compileValidators();

  if (!lineageBudget(value)) throw new Error('Scoped CRAP proof has no immutable reviewed function lineage.');
}

/**
 * Schema-owned tiers of the scoped CRAP current Source bindings guard, in
 * the legacy guard order: the review tier (a record carrying an explicit
 * bindings array) first, then the duplicate-path code mirrors, then the
 * binding-record tier inside the loop, then the exact-selection code mirror.
 * Each stage keeps the legacy fixed message. The selection arguments are
 * trusted internal inputs; the review payload is the boundary input, and the
 * review tier mirrors the legacy isRecord/Array.isArray pair for plain
 * parsed records. On normal return the review satisfies the guarded binding
 * tier, so the signature asserts it.
 */
export function assertReviewedCurrentSourceBindings(
  review: unknown,
  selectedSources: readonly string[],
  currentSources: readonly { path: string; sha256: string }[],
): asserts review is ScopedCrapCurrentSourceBindingsReview {
  const { bindingsReview, bindingRecord } = compileValidators();

  if (!bindingsReview(review)) throw new Error('Scoped CRAP review requires explicit current Source bindings.');

  if (
    new Set(selectedSources).size !== selectedSources.length ||
    new Set(currentSources.map(({ path }) => path)).size !== currentSources.length
  )
    throw new Error('Scoped CRAP current Source bindings contain duplicate paths.');
  const byPath = new Map<string, string>();

  for (const raw of review.current_source_bindings) {
    if (!bindingRecord(raw)) throw new Error('Scoped CRAP current Source binding is malformed.');

    if (byPath.has(raw.file)) throw new Error('Scoped CRAP current Source bindings contain duplicate paths.');
    byPath.set(raw.file, raw.sha256);
  }

  const actual = new Map(currentSources.map(({ path, sha256 }) => [path, sha256]));

  if (
    byPath.size !== selectedSources.length ||
    actual.size !== selectedSources.length ||
    selectedSources.some((file) => {
      const reviewed = byPath.get(file);
      const current = actual.get(file);

      return (
        reviewed === undefined || current === undefined || !/^[0-9a-f]{64}$/u.test(current) || reviewed !== current
      );
    })
  )
    throw new Error('Scoped CRAP review is not bound to the exact current Source selection and bytes.');
}

/**
 * Schema-owned field tier of the scoped CRAP responsibility review. The
 * boundary keeps the cross-field owner equality and the finding-length
 * checks in code with the same fixed message, because JSON Schema cannot
 * express cross-field equality and counts code points rather than UTF-16
 * code units for length (B-E4b precedent).
 */
export function assertScopedCrapResponsibilityReview(value: unknown): asserts value is ScopedCrapResponsibilityReview {
  const { responsibilityReview } = compileValidators();

  if (!responsibilityReview(value)) throw new Error('CRAP applicability cannot transfer executable responsibility.');

  if (value.current_owner_path !== value.original_owner_path || value.finding.length < 16)
    throw new Error('CRAP applicability cannot transfer executable responsibility.');
}

/**
 * Record-tier guard of the reviewed lineage plan document read by
 * latestScopedCrapBudgetRef; the review-key selection itself stays in the
 * gate because it reads the pins the gate owns.
 */
export function assertReviewedLineagePlanRecord(value: unknown): asserts value is ReviewedLineagePlanRecord {
  const { lineagePlanRecord } = compileValidators();

  if (!lineagePlanRecord(value)) throw new Error('Expected reviewed lineage plan.');
}

/**
 * Reads one review-tier entry from a validated lineage budget. The document
 * tier allows review keys beyond the typed fields (the legacy guard accepted
 * them and the scopedBudgetReviews pins select the key), so the typed mirror
 * carries an index signature and this accessor is the only review entry point.
 */
export function lineageReviewEntry(budget: ReviewedCrapLineagePlanBudget, key: string): CanonicalJsonValue | undefined {
  return budget[key];
}

/** Explicit baseline evidence functions array tier; the legacy guard threw one fixed message. */
export function assertBaselineEvidenceFunctions(value: unknown): asserts value is readonly unknown[] {
  const { evidenceFunctions } = compileValidators();

  if (!evidenceFunctions(value)) throw new Error('Baseline coverage evidence functions are missing.');
}

/**
 * Schema-owned field tier of a baseline function evidence row: record-ness plus
 * the identity string, positive complexity integer, coverage fraction and finite
 * CRAP metric, with the legacy fixed message. The safe-integer upper bound on
 * complexity stays a code mirror here with the same fixed message because JSON
 * Schema admits integers beyond 2^53-1; the CRAP formula check stays in the
 * gate with its own fixed message.
 */
export function assertBaselineEvidenceRow(value: unknown): asserts value is BaselineEvidenceRowMirror {
  const { evidenceRow } = compileValidators();

  if (!evidenceRow(value)) throw new Error('Baseline function evidence is malformed.');

  if (!Number.isSafeInteger(value.complexity)) throw new Error('Baseline function evidence is malformed.');
}

/**
 * String tier of the budget plan's optional historical runtime reference. An
 * absent reference returns undefined before validation, matching the legacy
 * early return; a present non-string throws the legacy fixed message. The UTF-16
 * trim length (>= 8), absolute-path, repository containment and symlink
 * checks remain code mirrors in the gate with the same fixed messages.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the reference arrives from the parsed budget plan mirror as unvalidated data; the owner schema tier validates inside this parser before the typed value leaves it.
export function parseHistoricalRuntimeReference(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const { runtimeReference } = compileValidators();

  if (!runtimeReference(value)) throw new Error('Historical baseline runtime reference is invalid.');

  return value;
}

/** Frozen baseline functions collection tier; the legacy guard threw one fixed message. */
export function assertFrozenBaselineFunctions(value: unknown): asserts value is readonly unknown[] {
  const { baselineBudgetRows } = compileValidators();

  if (!baselineBudgetRows(value)) throw new Error('Frozen baseline functions are missing.');
}

/**
 * Staged schema-owned tiers of a frozen baseline function budget row in the
 * legacy guard order: correspondence, measurements, ceilings, rationale.
 * Each stage keeps the legacy fixed message. Code mirrors with the same
 * messages: the safe-integer ceiling on baseline_complexity (measurements
 * stage), the safe-integer ceilings on max_complexity/max_crap and the
 * cross-field ceilings <= measurements comparison (ceilings stage), and the
 * rationale trim length (>= 8 UTF-16 code units, rationale stage). Finiteness
 * relies on the JSON.parse payload tier as documented in the schema. The CRAP
 * formula check remains a code mirror in the gate with its own fixed message.
 */
export function assertBaselineFunctionBudgetRow(value: unknown): asserts value is BaselineFunctionBudgetRow {
  const { baselineBudgetCorrespondence, baselineBudgetMeasurements, baselineBudgetCeilings, baselineBudgetRationale } =
    compileValidators();

  if (!baselineBudgetCorrespondence(value)) throw new Error('Baseline-to-current function correspondence is missing.');

  if (!baselineBudgetMeasurements(value)) throw new Error('Baseline function evidence is malformed.');

  if (!Number.isSafeInteger(value.baseline_complexity)) throw new Error('Baseline function evidence is malformed.');

  if (!baselineBudgetCeilings(value)) throw new Error('Baseline function ceilings exceed frozen evidence.');

  if (!Number.isSafeInteger(value.max_complexity) || !Number.isSafeInteger(value.max_crap))
    throw new Error('Baseline function ceilings exceed frozen evidence.');

  if (value.max_complexity > value.baseline_complexity || value.max_crap > value.baseline_crap)
    throw new Error('Baseline function ceilings exceed frozen evidence.');

  if (!baselineBudgetRationale(value)) throw new Error('Baseline function rationale is missing.');

  if (value.rationale.trim().length < 8) throw new Error('Baseline function rationale is missing.');
}

/** New function budgets collection tier; the legacy guard threw one fixed message. */
export function assertNewFunctionBudgets(value: unknown): asserts value is readonly unknown[] {
  const { newBudgetRows } = compileValidators();

  if (!newBudgetRows(value)) throw new Error('New function budgets are missing.');
}

/**
 * Staged schema-owned tiers of a new function budget row in the legacy guard
 * order: identity, ceilings, rationale. Each stage keeps the legacy fixed
 * message. The ceilings tier is fully schema-expressible (an integer within
 * [1, 10] is always a positive safe integer), so no code mirror is needed
 * there; the rationale trim length (>= 8 UTF-16 code units) remains a code
 * mirror with the same fixed message.
 */
export function assertNewFunctionBudgetRow(value: unknown): asserts value is NewFunctionBudgetRow {
  const { newBudgetIdentity, newBudgetCeilings, newBudgetRationale } = compileValidators();

  if (!newBudgetIdentity(value)) throw new Error('New function budget identity is malformed.');

  if (!newBudgetCeilings(value))
    throw new Error('New function budget is missing or exceeds the authorized ceiling of 10.');

  if (!newBudgetRationale(value)) throw new Error('New function budget rationale is missing.');

  if (value.rationale.trim().length < 8) throw new Error('New function budget rationale is missing.');
}

/** Removed function dispositions collection tier; the legacy guard threw one fixed message. */
export function assertRemovedFunctionDispositions(value: unknown): asserts value is readonly unknown[] {
  const { removalDispositionRows } = compileValidators();

  if (!removalDispositionRows(value)) throw new Error('Removed function dispositions are missing.');
}

/**
 * Schema-owned record tier of a removed function disposition: record-ness
 * plus identity and rationale strings, with the legacy fixed message. The
 * rationale trim length (>= 8 UTF-16 code units) remains a code mirror with
 * the same fixed message because JSON Schema counts code points, not UTF-16
 * code units.
 */
export function assertRemovalDispositionRow(value: unknown): asserts value is RemovalDispositionRow {
  const { removalDispositionRecord } = compileValidators();

  if (!removalDispositionRecord(value)) throw new Error('Removed function disposition is missing or lacks rationale.');

  if (value.rationale.trim().length < 8) throw new Error('Removed function disposition is missing or lacks rationale.');
}

/**
 * Schema-owned record tier of a reviewed source disposition row. The legacy
 * guard threw one label-interpolated fixed message
 * ('Invalid <label> source disposition.') for record-ness plus path and
 * rationale strings, so the boundary builds the label into the rejection. The
 * duplicate-path check, the rationale trim length (>= 8 UTF-16 code units) and
 * the array tier message stay code checks in the gate with the same label
 * message.
 */
export function assertScopedCrapSourceDispositionRow(
  value: unknown,
  label: string,
): asserts value is SourceDispositionRow {
  const { sourceDispositionRecord } = compileValidators();

  if (!sourceDispositionRecord(value)) throw new Error(`Invalid ${label} source disposition.`);
}

/**
 * Schema-owned mutation-source tier of the maintained source inventory the
 * main gate route consumes: record-ness plus the mutationSources
 * string-array tier, with the legacy fixed message. The inventory is
 * produced by maintainedSourceInventory in tooling/maintained-source-
 * inventory.ts; the boundary keeps the runtime acceptance the legacy inline
 * guard performed at the consumption point.
 */
export function assertMaintainedSourceInventoryMutationSources(
  value: unknown,
): asserts value is MaintainedSourceMutationTier {
  const { maintainedMutationSources } = compileValidators();

  if (!maintainedMutationSources(value)) throw new Error('Maintained source inventory is invalid.');
}

/**
 * Schema-owned tier of the reviewed v2 original Source inventory: an explicit
 * array whose every entry is a string, with the legacy fixed message. The
 * path deduplication, sorting and immutable-inventory membership tiers stay
 * code checks in the gate with their own fixed messages.
 */
export function assertReviewedV2OriginalSourceInventory(value: unknown): asserts value is string[] {
  const { originalSourceInventory } = compileValidators();

  if (!originalSourceInventory(value)) throw new Error('Reviewed v2 original Source inventory is malformed.');
}

/**
 * Staged schema-owned tiers of a reviewed v2 retained baseline row in the
 * legacy guard order: the mapping tier (record plus identity, current_identity
 * and rationale strings) with the fixed mapping message, then the rationale
 * trim length (>= 8 UTF-16 code units) code mirror with the same message,
 * then the ceilings tier (positive max_complexity and max_crap integers) with
 * the fixed ceilings message and its safe-integer code mirror with the same
 * message, because JSON Schema admits integers beyond 2^53-1. The
 * original-inventory lookup and the cross-field ceilings comparisons stay
 * code checks in the gate with the same fixed ceilings message; every
 * ceilings-tier failure maps to that one message, so the internal order is
 * behavior-preserving.
 */
export function assertReviewedRetainedFunctionRow(value: unknown): asserts value is ReviewedRetainedFunctionRow {
  const { retainedRowMapping, retainedRowCeilings } = compileValidators();

  if (!retainedRowMapping(value))
    throw new Error('Reviewed v2 retained function mapping is malformed or lacks rationale.');

  if (value.rationale.trim().length < 8)
    throw new Error('Reviewed v2 retained function mapping is malformed or lacks rationale.');

  if (!retainedRowCeilings(value))
    throw new Error('Reviewed v2 retained caps do not preserve exact original Source CC ceilings.');

  if (!Number.isSafeInteger(value.max_complexity) || !Number.isSafeInteger(value.max_crap))
    throw new Error('Reviewed v2 retained caps do not preserve exact original Source CC ceilings.');
}

/**
 * Code mirror of the legacy identityIn selection predicate: an identity
 * belongs to a source selection when it is a string starting with one of the
 * selected file paths followed by '#'. The source selection arrives at
 * runtime, so JSON Schema cannot express the prefix membership; the gate's
 * retained/new/removed row filters keep this exact boolean semantics.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- selection predicate entry: the identity arrives as unvalidated budget-plan row data; the boolean membership result never carries a typed value onward.
export function identityInSources(identity: unknown, sources: readonly string[]): boolean {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- selection predicate: the membership semantics are the representation check itself; the boolean result carries no typed value onward.
  return typeof identity === 'string' && sources.some((file) => identity.startsWith(file + '#'));
}

/**
 * Code mirror of the legacy frozen-row selection predicate: a frozen budget
 * row selects onto the partition's source selection when it is a record
 * whose identity or current_identity is a string whose file part (before the
 * first '#') is in the selected set. The selected set arrives at runtime, so
 * JSON Schema cannot express the membership; the gate keeps this exact
 * boolean semantics when selecting frozen baseline rows.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- selection predicate entry: the row arrives as unvalidated budget-plan row data; the boolean membership result never carries a typed value onward.
export function frozenRowNamesSelectedSource(row: unknown, selected: ReadonlySet<string>): boolean {
  return (
    isRecord(row) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- selection predicate: the membership semantics are the representation check itself; the boolean result carries no typed value onward.
    [row.identity, row.current_identity].some((id) => typeof id === 'string' && selected.has(id.split('#')[0]!))
  );
}

/**
 * Code mirror of the legacy published package source inventory filter: the
 * baseline package manifest's files tier keeps string entries matching the
 * src/bin pattern and filters every other entry out, so JSON Schema cannot
 * express the item tier (a schema rejects the whole array instead of
 * filtering entries). The manifest guard tier (record plus files array) stays
 * in the gate with its fixed message.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- selection predicate entry: the manifest entry arrives as unvalidated parsed inventory data; the boolean membership result never carries a typed value onward.
export function publishedSourceInventoryPattern(entry: unknown): boolean {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- selection predicate: the membership semantics are the representation check itself; the boolean result carries no typed value onward.
  return typeof entry === 'string' && /^(?:!?)(?:src|bin)\//u.test(entry);
}

type MirrorContract<Accepted extends Mirror, Mirror> = Accepted;

interface SchemaAcceptedFsSafeApplicabilityReceipt {
  readonly schema: 'VidaScopedCrapApplicabilityNA/v1';
  readonly status: 'reviewed-not-applicable';
  readonly contour: 'bun-fs-safe-attestation';
  readonly qualification_scope: 'reviewed-data-only-crap-applicability';
  readonly full_qualification: false;
  readonly baseline_ref: 'b549951';
  readonly baseline_commit: 'b5499511e64b2165a8c97ae3d2b455b25b1ac5b6';
  readonly budget_commit: '93628e28772dbffcbb503fbb27e5a4977a86f814';
  readonly budget_review_key: 'scope_review_fs_safe_attestation_na_20261018';
  readonly budget_file: '.agent/work/core-runtime-reactivation/crap-budgets.reviewed-partial.v1.json';
  readonly budget_sha256: '45eab77d8dc4908ea0df08f7470c149c387e20fe751536600f7c8e05e4c90e4b';
  readonly run_id: string;
  readonly coverage_run_id: string;
  readonly coverage_report: string;
  readonly coverage_report_sha256: string;
  readonly manifest_sha256: string;
  readonly sources: readonly { readonly path: string; readonly sha256: string }[];
  readonly test_inputs: unknown;
  readonly tool_inputs: unknown;
  readonly module_inputs: unknown;
  readonly test_selection: unknown;
  readonly current_callable_count: 0;
  readonly original_callable_count: 0;
  readonly original_aliases: readonly { readonly path: string; readonly status: 'absent' }[];
  readonly maximum_complexity: null;
  readonly maximum_crap: null;
  readonly limits: string;
}

interface SchemaAcceptedCrapBudgetPlan {
  readonly schema: 'VidaCrapBudgetPlan/v1';
  readonly baseline_ref: 'b549951';
  readonly baseline_functions: readonly unknown[];
  readonly new_functions: readonly unknown[];
  readonly removed_functions: readonly unknown[];
  readonly new_sources: readonly unknown[];
  readonly removed_sources: readonly unknown[];
  readonly baseline_coverage_report_ref: string;
  readonly baseline_coverage_report_sha256: string;
}

interface SchemaAcceptedFrozenLineageRow {
  readonly identity: string;
  readonly current_identity: string;
  readonly rationale: string;
}

interface SchemaAcceptedCrossRoleIdentityReuse {
  readonly identity: string;
  readonly current_owner_original_identity: string;
  readonly rationale: string;
}

type SchemaAcceptedSourcePathArray = string[];

type SchemaAcceptedLineageBudget = {
  readonly schema: 'VidaReviewedFunctionLineagePartial/v1';
  readonly baseline_ref: 'b549951';
  readonly baseline_functions: CanonicalJsonValue[];
  readonly new_functions?: CanonicalJsonValue;
  readonly removed_functions?: CanonicalJsonValue;
};

// oxlint-disable-next-line eslint/no-unused-vars -- mirror contract root; consumed by the type system only.
type CrapGateMirrorContract = MirrorContract<SchemaAcceptedFsSafeApplicabilityReceipt, FsSafeApplicabilityReceipt> &
  MirrorContract<SchemaAcceptedCrapBudgetPlan, CrapBudgetPlan> &
  MirrorContract<SchemaAcceptedFrozenLineageRow, FrozenLineageRowDraft> &
  MirrorContract<SchemaAcceptedCrossRoleIdentityReuse, ScopedCrossRoleIdentityReuse> &
  MirrorContract<SchemaAcceptedSourcePathArray, string[]> &
  MirrorContract<SchemaAcceptedLineageBudget, ReviewedCrapLineagePlanBudget>;

interface SchemaRejectedReceipt {
  readonly schema: 'VidaScopedCrapApplicabilityNA/v1';
  readonly status: 'reviewed-not-applicable';
  readonly contour: 'bun-fs-safe-attestation';
  readonly qualification_scope: 'reviewed-data-only-crap-applicability';
  readonly full_qualification: true;
  readonly baseline_ref: 'b549951';
  readonly baseline_commit: 'b5499511e64b2165a8c97ae3d2b455b25b1ac5b6';
  readonly budget_commit: '93628e28772dbffcbb503fbb27e5a4977a86f814';
  readonly budget_review_key: 'scope_review_fs_safe_attestation_na_20261018';
  readonly budget_file: '.agent/work/core-runtime-reactivation/crap-budgets.reviewed-partial.v1.json';
  readonly budget_sha256: '45eab77d8dc4908ea0df08f7470c149c387e20fe751536600f7c8e05e4c90e4b';
  readonly run_id: string;
  readonly coverage_run_id: string;
  readonly coverage_report: string;
  readonly coverage_report_sha256: string;
  readonly manifest_sha256: string;
  readonly sources: readonly { readonly path: string; readonly sha256: string }[];
  readonly test_inputs: unknown;
  readonly tool_inputs: unknown;
  readonly module_inputs: unknown;
  readonly test_selection: unknown;
  readonly current_callable_count: 0;
  readonly original_callable_count: 0;
  readonly original_aliases: readonly { readonly path: string; readonly status: 'absent' }[];
  readonly maximum_complexity: null;
  readonly maximum_crap: null;
  readonly limits: string;
}

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected receipt contract root; consumed by the type system only.
type CrapGateRejectedReceiptContract = MirrorContract<
  // @ts-expect-error -- schema-pinned full_qualification false must not admit true in the mirror
  SchemaRejectedReceipt,
  FsSafeApplicabilityReceipt
>;

interface SchemaRejectedCrapBudgetPlan {
  readonly schema: 'VidaCrapBudgetPlan/v1';
  readonly baseline_ref: 'other';
  readonly baseline_functions: readonly unknown[];
  readonly new_functions: readonly unknown[];
  readonly removed_functions: readonly unknown[];
  readonly new_sources: readonly unknown[];
  readonly removed_sources: readonly unknown[];
  readonly baseline_coverage_report_ref: string;
  readonly baseline_coverage_report_sha256: string;
}

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected plan contract root; consumed by the type system only.
type CrapGateRejectedPlanContract = MirrorContract<
  // @ts-expect-error -- schema-pinned baseline_ref b549951 must not admit another ref in the mirror
  SchemaRejectedCrapBudgetPlan,
  CrapBudgetPlan
>;

interface SchemaRejectedFrozenLineageRow {
  readonly identity: string;
  readonly current_identity: string;
  readonly rationale: number;
}

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected frozen row contract root; consumed by the type system only.
type CrapGateRejectedFrozenRowContract = MirrorContract<
  // @ts-expect-error -- schema-required string rationale must not admit a number in the mirror
  SchemaRejectedFrozenLineageRow,
  FrozenLineageRowDraft
>;

interface SchemaRejectedCrossRoleIdentityReuse {
  readonly identity: string;
  readonly rationale: string;
}

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected cross-role contract root; consumed by the type system only.
type CrapGateRejectedCrossRoleContract = MirrorContract<
  // @ts-expect-error -- schema-required current_owner_original_identity must not be omittable in the mirror
  SchemaRejectedCrossRoleIdentityReuse,
  ScopedCrossRoleIdentityReuse
>;

interface SchemaAcceptedScopedCrapIdentityReuseRecord {
  readonly original_identity: string;
  readonly successor_identity: string;
  readonly rationale: string;
}

// oxlint-disable-next-line eslint/no-unused-vars -- mirror contract root; consumed by the type system only.
type CrapGateIdentityReuseMirrorContract = MirrorContract<
  SchemaAcceptedScopedCrapIdentityReuseRecord,
  ScopedCrapIdentityReuseRecord
>;

interface SchemaRejectedScopedCrapIdentityReuseRecord {
  readonly original_identity: string;
  readonly successor_identity: number;
  readonly rationale: string;
}

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected identity reuse contract root; consumed by the type system only.
type CrapGateRejectedIdentityReuseContract = MirrorContract<
  // @ts-expect-error -- schema-required string successor_identity must not admit a number in the mirror
  SchemaRejectedScopedCrapIdentityReuseRecord,
  ScopedCrapIdentityReuseRecord
>;

interface SchemaAcceptedReviewedSourceMappingRecord {
  readonly original_path: string;
  readonly current_path: string;
  readonly rationale: string;
}

// oxlint-disable-next-line eslint/no-unused-vars -- mirror contract root; consumed by the type system only.
type CrapGateSourceMappingMirrorContract = MirrorContract<
  SchemaAcceptedReviewedSourceMappingRecord,
  ReviewedSourceMappingRecord
>;

interface SchemaRejectedReviewedSourceMappingRecord {
  readonly original_path: string;
  readonly rationale: string;
}

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected source mapping contract root; consumed by the type system only.
type CrapGateRejectedSourceMappingContract = MirrorContract<
  // @ts-expect-error -- schema-required current_path must not be omittable in the mirror
  SchemaRejectedReviewedSourceMappingRecord,
  ReviewedSourceMappingRecord
>;

type SchemaRejectedSourcePathArray = (string | number)[];

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected source path contract root; consumed by the type system only.
type CrapGateRejectedSourcePathContract = MirrorContract<
  // @ts-expect-error -- schema-required string entries must not admit numbers in the mirror
  SchemaRejectedSourcePathArray,
  string[]
>;

interface SchemaRejectedLineageBudget {
  readonly schema: 'VidaReviewedFunctionLineagePartial/v1';
  readonly baseline_ref: 'b549951';
  readonly baseline_functions: string;
}

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected lineage contract root; consumed by the type system only.
type CrapGateRejectedLineageContract = MirrorContract<
  // @ts-expect-error -- schema-required array baseline_functions must not admit a string in the mirror
  SchemaRejectedLineageBudget,
  ReviewedCrapLineagePlanBudget
>;

interface SchemaAcceptedScopedCrapCurrentSourceBinding {
  readonly file: string;
  readonly sha256: string;
}

interface SchemaAcceptedScopedCrapCurrentSourceBindingsReview {
  readonly current_source_bindings: readonly SchemaAcceptedScopedCrapCurrentSourceBinding[];
}

// oxlint-disable-next-line eslint/no-unused-vars -- mirror contract root; consumed by the type system only.
type CrapGateBindingsMirrorContract = MirrorContract<
  SchemaAcceptedScopedCrapCurrentSourceBindingsReview,
  ScopedCrapCurrentSourceBindingsReview
>;

interface SchemaRejectedScopedCrapCurrentSourceBinding {
  readonly file: string;
  readonly sha256: number;
}

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected binding contract root; consumed by the type system only.
type CrapGateRejectedBindingContract = MirrorContract<
  // @ts-expect-error -- schema-required string sha256 must not admit a number in the mirror
  SchemaRejectedScopedCrapCurrentSourceBinding,
  ScopedCrapCurrentSourceBinding
>;

interface SchemaAcceptedScopedCrapResponsibilityReview {
  readonly original_owner_path: 'packages/agent/src/config/safe-repository-access.ts';
  readonly current_owner_path: string;
  readonly finding: string;
}

// oxlint-disable-next-line eslint/no-unused-vars -- mirror contract root; consumed by the type system only.
type CrapGateResponsibilityMirrorContract = MirrorContract<
  SchemaAcceptedScopedCrapResponsibilityReview,
  ScopedCrapResponsibilityReview
>;

interface SchemaRejectedScopedCrapResponsibilityReview {
  readonly original_owner_path: 'other';
  readonly current_owner_path: string;
  readonly finding: string;
}

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected responsibility contract root; consumed by the type system only.
type CrapGateRejectedResponsibilityContract = MirrorContract<
  // @ts-expect-error -- schema-pinned original owner path literal must not admit another path in the mirror
  SchemaRejectedScopedCrapResponsibilityReview,
  ScopedCrapResponsibilityReview
>;

type SchemaAcceptedLineagePlanRecord = {
  readonly [key: string]: CanonicalJsonValue | undefined;
};

// oxlint-disable-next-line eslint/no-unused-vars -- mirror contract root; consumed by the type system only.
type CrapGateLineagePlanRecordMirrorContract = MirrorContract<
  SchemaAcceptedLineagePlanRecord,
  ReviewedLineagePlanRecord
>;

type SchemaRejectedLineagePlanRecord = string;

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected plan record contract root; consumed by the type system only.
type CrapGateRejectedPlanRecordContract = MirrorContract<
  // @ts-expect-error -- schema-required object tier must not admit a string in the mirror
  SchemaRejectedLineagePlanRecord,
  ReviewedLineagePlanRecord
>;

type SchemaAcceptedBaselineEvidenceFunctions = readonly unknown[];

// oxlint-disable-next-line eslint/no-unused-vars -- mirror contract root; consumed by the type system only.
type CrapGateEvidenceFunctionsMirrorContract = MirrorContract<
  SchemaAcceptedBaselineEvidenceFunctions,
  readonly unknown[]
>;

type SchemaRejectedBaselineEvidenceFunctions = string;

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected evidence functions contract root; consumed by the type system only.
type CrapGateRejectedEvidenceFunctionsContract = MirrorContract<
  // @ts-expect-error -- schema-required array tier must not admit a string in the mirror
  SchemaRejectedBaselineEvidenceFunctions,
  readonly unknown[]
>;

interface SchemaAcceptedBaselineEvidenceRow {
  readonly identity: string;
  readonly complexity: number;
  readonly coverage: number;
  readonly crap: number;
}

// oxlint-disable-next-line eslint/no-unused-vars -- mirror contract root; consumed by the type system only.
type CrapGateEvidenceRowMirrorContract = MirrorContract<SchemaAcceptedBaselineEvidenceRow, BaselineEvidenceRowMirror>;

interface SchemaRejectedBaselineEvidenceRow {
  readonly identity: string;
  readonly complexity: number;
  readonly coverage: string;
  readonly crap: number;
}

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected evidence row contract root; consumed by the type system only.
type CrapGateRejectedEvidenceRowContract = MirrorContract<
  // @ts-expect-error -- schema-required number coverage tier must not admit a string in the mirror
  SchemaRejectedBaselineEvidenceRow,
  BaselineEvidenceRowMirror
>;

// oxlint-disable-next-line eslint/no-unused-vars -- mirror contract root; consumed by the type system only.
type CrapGateRuntimeReferenceMirrorContract = MirrorContract<string, string>;

type SchemaRejectedRuntimeReference = number;

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected runtime reference contract root; consumed by the type system only.
type CrapGateRejectedRuntimeReferenceContract = MirrorContract<
  // @ts-expect-error -- schema-required string tier must not admit a number in the mirror
  SchemaRejectedRuntimeReference,
  string
>;

interface SchemaAcceptedBaselineFunctionBudgetRow {
  readonly identity: string;
  readonly current_identity: string;
  readonly baseline_complexity: number;
  readonly baseline_coverage: number;
  readonly baseline_crap: number;
  readonly max_complexity: number;
  readonly max_crap: number;
  readonly rationale: string;
}

// oxlint-disable-next-line eslint/no-unused-vars -- mirror contract root; consumed by the type system only.
type CrapGateBaselineBudgetMirrorContract = MirrorContract<
  SchemaAcceptedBaselineFunctionBudgetRow,
  BaselineFunctionBudgetRow
>;

interface SchemaRejectedBaselineBudgetCorrespondence {
  readonly identity: number;
  readonly current_identity: string;
  readonly baseline_complexity: number;
  readonly baseline_coverage: number;
  readonly baseline_crap: number;
  readonly max_complexity: number;
  readonly max_crap: number;
  readonly rationale: string;
}

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected baseline budget correspondence contract root; consumed by the type system only.
type CrapGateRejectedBaselineBudgetCorrespondenceContract = MirrorContract<
  // @ts-expect-error -- schema-required string identity must not admit a number in the mirror
  SchemaRejectedBaselineBudgetCorrespondence,
  BaselineFunctionBudgetRow
>;

interface SchemaRejectedBaselineBudgetMeasurements {
  readonly identity: string;
  readonly current_identity: string;
  readonly baseline_complexity: number;
  readonly baseline_coverage: string;
  readonly baseline_crap: number;
  readonly max_complexity: number;
  readonly max_crap: number;
  readonly rationale: string;
}

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected baseline budget measurements contract root; consumed by the type system only.
type CrapGateRejectedBaselineBudgetMeasurementsContract = MirrorContract<
  // @ts-expect-error -- schema-required number coverage fraction must not admit a string in the mirror
  SchemaRejectedBaselineBudgetMeasurements,
  BaselineFunctionBudgetRow
>;

interface SchemaAcceptedNewFunctionBudgetRow {
  readonly identity: string;
  readonly max_complexity: number;
  readonly max_crap: number;
  readonly rationale: string;
}

// oxlint-disable-next-line eslint/no-unused-vars -- mirror contract root; consumed by the type system only.
type CrapGateNewBudgetMirrorContract = MirrorContract<SchemaAcceptedNewFunctionBudgetRow, NewFunctionBudgetRow>;

interface SchemaRejectedNewBudgetCeilings {
  readonly identity: string;
  readonly max_complexity: number;
  readonly max_crap: string;
  readonly rationale: string;
}

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected new budget ceilings contract root; consumed by the type system only.
type CrapGateRejectedNewBudgetCeilingsContract = MirrorContract<
  // @ts-expect-error -- schema-required string max_crap tier must not admit a number-string swap in the mirror
  SchemaRejectedNewBudgetCeilings,
  NewFunctionBudgetRow
>;

interface SchemaAcceptedRemovalDispositionRow {
  readonly identity: string;
  readonly rationale: string;
}

// oxlint-disable-next-line eslint/no-unused-vars -- mirror contract root; consumed by the type system only.
type CrapGateRemovalDispositionMirrorContract = MirrorContract<
  SchemaAcceptedRemovalDispositionRow,
  RemovalDispositionRow
>;

interface SchemaRejectedRemovalDispositionRecord {
  readonly identity: string;
  readonly rationale: number;
}

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected removal disposition contract root; consumed by the type system only.
type CrapGateRejectedRemovalDispositionContract = MirrorContract<
  // @ts-expect-error -- schema-required string rationale must not admit a number in the mirror
  SchemaRejectedRemovalDispositionRecord,
  RemovalDispositionRow
>;

interface SchemaAcceptedSourceDispositionRow {
  readonly path: string;
  readonly rationale: string;
}

// oxlint-disable-next-line eslint/no-unused-vars -- mirror contract root; consumed by the type system only.
type CrapGateSourceDispositionMirrorContract = MirrorContract<SchemaAcceptedSourceDispositionRow, SourceDispositionRow>;

interface SchemaRejectedSourceDispositionRecord {
  readonly path: number;
  readonly rationale: string;
}

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected source disposition contract root; consumed by the type system only.
type CrapGateRejectedSourceDispositionContract = MirrorContract<
  // @ts-expect-error -- schema-required string path must not admit a number in the mirror
  SchemaRejectedSourceDispositionRecord,
  SourceDispositionRow
>;

type SchemaAcceptedFrozenBaselineFunctions = readonly unknown[];

// oxlint-disable-next-line eslint/no-unused-vars -- mirror contract root; consumed by the type system only.
type CrapGateFrozenBaselineFunctionsMirrorContract = MirrorContract<
  SchemaAcceptedFrozenBaselineFunctions,
  readonly unknown[]
>;

type SchemaRejectedFrozenBaselineFunctions = string;

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected frozen baseline functions contract root; consumed by the type system only.
type CrapGateRejectedFrozenBaselineFunctionsContract = MirrorContract<
  // @ts-expect-error -- schema-required array tier must not admit a string in the mirror
  SchemaRejectedFrozenBaselineFunctions,
  readonly unknown[]
>;

type SchemaAcceptedNewFunctionBudgets = readonly unknown[];

// oxlint-disable-next-line eslint/no-unused-vars -- mirror contract root; consumed by the type system only.
type CrapGateNewFunctionBudgetsMirrorContract = MirrorContract<SchemaAcceptedNewFunctionBudgets, readonly unknown[]>;

type SchemaRejectedNewFunctionBudgets = string;

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected new function budgets contract root; consumed by the type system only.
type CrapGateRejectedNewFunctionBudgetsContract = MirrorContract<
  // @ts-expect-error -- schema-required array tier must not admit a string in the mirror
  SchemaRejectedNewFunctionBudgets,
  readonly unknown[]
>;

type SchemaAcceptedRemovedFunctionDispositions = readonly unknown[];

// oxlint-disable-next-line eslint/no-unused-vars -- mirror contract root; consumed by the type system only.
type CrapGateRemovedFunctionDispositionsMirrorContract = MirrorContract<
  SchemaAcceptedRemovedFunctionDispositions,
  readonly unknown[]
>;

type SchemaRejectedRemovedFunctionDispositions = string;

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected removed function dispositions contract root; consumed by the type system only.
type CrapGateRejectedRemovedFunctionDispositionsContract = MirrorContract<
  // @ts-expect-error -- schema-required array tier must not admit a string in the mirror
  SchemaRejectedRemovedFunctionDispositions,
  readonly unknown[]
>;

interface SchemaAcceptedMaintainedSourceMutationTier {
  readonly mutationSources: readonly string[];
}

// oxlint-disable-next-line eslint/no-unused-vars -- mirror contract root; consumed by the type system only.
type CrapGateMaintainedMutationSourcesMirrorContract = MirrorContract<
  SchemaAcceptedMaintainedSourceMutationTier,
  MaintainedSourceMutationTier
>;

interface SchemaRejectedMaintainedSourceMutationTier {
  readonly mutationSources: string;
}

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected mutation tier contract root; consumed by the type system only.
type CrapGateRejectedMaintainedMutationSourcesContract = MirrorContract<
  // @ts-expect-error -- schema-required mutationSources array tier must not admit a string in the mirror
  SchemaRejectedMaintainedSourceMutationTier,
  MaintainedSourceMutationTier
>;

interface SchemaAcceptedRetainedFunctionRow {
  readonly identity: string;
  readonly current_identity: string;
  readonly rationale: string;
  readonly max_complexity: number;
  readonly max_crap: number;
  readonly baseline_complexity?: CanonicalJsonValue;
}

// oxlint-disable-next-line eslint/no-unused-vars -- mirror contract root; consumed by the type system only.
type CrapGateRetainedFunctionRowMirrorContract = MirrorContract<
  SchemaAcceptedRetainedFunctionRow,
  ReviewedRetainedFunctionRow
>;

interface SchemaRejectedRetainedRowMapping {
  readonly identity: number;
  readonly current_identity: string;
  readonly rationale: string;
  readonly max_complexity: number;
  readonly max_crap: number;
}

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected retained row mapping contract root; consumed by the type system only.
type CrapGateRejectedRetainedRowMappingContract = MirrorContract<
  // @ts-expect-error -- schema-required string identity must not admit a number in the mirror
  SchemaRejectedRetainedRowMapping,
  ReviewedRetainedFunctionRow
>;

interface SchemaRejectedRetainedRowCeilings {
  readonly identity: string;
  readonly current_identity: string;
  readonly rationale: string;
  readonly max_complexity: string;
  readonly max_crap: number;
}

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected retained row ceilings contract root; consumed by the type system only.
type CrapGateRejectedRetainedRowCeilingsContract = MirrorContract<
  // @ts-expect-error -- schema-required integer max_complexity must not admit a string in the mirror
  SchemaRejectedRetainedRowCeilings,
  ReviewedRetainedFunctionRow
>;

type SchemaAcceptedOriginalSourceInventory = string[];

// oxlint-disable-next-line eslint/no-unused-vars -- mirror contract root; consumed by the type system only.
type CrapGateOriginalSourceInventoryMirrorContract = MirrorContract<SchemaAcceptedOriginalSourceInventory, string[]>;

type SchemaRejectedOriginalSourceInventory = readonly unknown[];

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected original Source inventory contract root; consumed by the type system only.
type CrapGateRejectedOriginalSourceInventoryContract = MirrorContract<
  // @ts-expect-error -- schema-required string entries must not admit unknown entries in the mirror
  SchemaRejectedOriginalSourceInventory,
  string[]
>;
