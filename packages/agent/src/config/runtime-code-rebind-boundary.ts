import type { ErrorObject, ValidateFunction } from 'ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';
import deliveredPlanSchema from '../../schemas/delivered-work-continuation-plan.v1.schema.json' with { type: 'json' };
import intakeSchema from '../../schemas/runtime-code-rebind-intake.schema.json' with { type: 'json' };
import planSchema from '../../schemas/runtime-code-rebind-plan.v1.schema.json' with { type: 'json' };

/**
 * Typed boundary for the runtime-code rebind plan and protected local intake
 * shapes consumed by bin/runtime-code-rebind.ts. The owning JSON Schemas keep
 * single ownership of acceptance: each parsed payload is validated here by
 * the compiled validators below, and the bin boundary works with the typed
 * mirrors instead of dictionaries.
 *
 * The mirrors intentionally mirror the legacy hand-rolled guard sets field
 * for field, including their leniencies: the intake schema preserves unknown
 * keys and applies no literal gate to its `schema` field, and both plan
 * schemas leave the nested request unconstrained because its shape is owned
 * by the adjacent typed validators (parseRuntimeCodeRebindRequest and
 * validateDeliveredWorkContinuationRequest) and is not re-derived here.
 *
 * Rejection messages reproduce the legacy guard messages exactly, including
 * the intake check order, so the schema migration is behavior-preserving.
 * The mirrors are maintained by hand and pinned by the compile-time contract
 * at the bottom of this file.
 */

/** Field-tier mirror of `runtime-code-rebind-plan.v1.schema.json`. */
interface VidaRuntimeCodeRebindPlanFields {
  readonly schema: 'VidaRuntimeCodeRebindPlan/v1';
  readonly repair_id: string;
  readonly actor: string;
  readonly timestamp: string;
  readonly runtime_code_paths: readonly string[];
  readonly lease_transition: 'resume_paused' | 'already_active';
  readonly request: unknown;
  readonly digest: string;
}

/** Field-tier mirror of `delivered-work-continuation-plan.v1.schema.json`. */
interface VidaDeliveredWorkContinuationPlanFields {
  readonly schema: 'VidaDeliveredWorkContinuationPlan/v1';
  readonly repair_id: string;
  readonly actor: string;
  readonly timestamp: string;
  readonly source_transition_id: string;
  readonly runtime_code_paths: readonly string[];
  readonly request: unknown;
  readonly digest: string;
}

/** Work-item mirror of the protected local intake checked by the rebind boundary. */
export interface RuntimeCodeRebindIntakeWorkItem {
  readonly canonical_kind: string;
  readonly intent: string;
  readonly project_id: string;
  readonly risk_flags: readonly string[];
  readonly labels: readonly string[];
}

/** Lenient shape mirror of `runtime-code-rebind-intake.schema.json`. */
interface RuntimeCodeRebindIntake {
  readonly schema: string;
  readonly native_session_handle: string;
  readonly source_authorization_path: string;
  readonly runtime_code_paths?: readonly string[];
  readonly work_item: RuntimeCodeRebindIntakeWorkItem;
}

interface RebindBoundaryValidators {
  readonly plan: ValidateFunction<VidaRuntimeCodeRebindPlanFields>;
  readonly deliveredPlan: ValidateFunction<VidaDeliveredWorkContinuationPlanFields>;
  readonly intake: ValidateFunction<RuntimeCodeRebindIntake>;
}

let validators: RebindBoundaryValidators | undefined;

function compileValidators(): RebindBoundaryValidators {
  if (validators !== undefined) return validators;
  const ajv = new Ajv2020({ strict: true, allErrors: true, ownProperties: true });
  validators = Object.freeze({
    plan: ajv.compile<VidaRuntimeCodeRebindPlanFields>(planSchema),
    deliveredPlan: ajv.compile<VidaDeliveredWorkContinuationPlanFields>(deliveredPlanSchema),
    intake: ajv.compile<RuntimeCodeRebindIntake>(intakeSchema),
  });

  return validators;
}

export function assertRuntimeCodeRebindPlanFields(value: unknown): asserts value is VidaRuntimeCodeRebindPlanFields {
  const { plan } = compileValidators();

  if (!plan(value)) throw new Error('vida runtime-code rebind: frozen plan fields are invalid');
}

export function assertDeliveredContinuationPlanFields(
  value: unknown,
): asserts value is VidaDeliveredWorkContinuationPlanFields {
  const { deliveredPlan } = compileValidators();

  if (!deliveredPlan(value))
    throw new Error('vida runtime-code rebind: delivered continuation plan fields are invalid');
}

function matchesMissingProperty(error: ErrorObject, property: string): boolean {
  return error.keyword === 'required' && error.params.missingProperty === property;
}

interface IntakeRejectionCheck {
  readonly message: string;
  readonly matches: (error: ErrorObject) => boolean;
}

/**
 * The legacy intake guard chain checked its fields in this order and threw a
 * fixed message per field; the mapping below reproduces that order exactly
 * over the compiled validator's error list, so rejection is observable-identical.
 */
const INTAKE_REJECTION_CHECKS: readonly IntakeRejectionCheck[] = Object.freeze([
  {
    message: 'protected local intake schema is invalid',
    matches: (error) =>
      error.instancePath === '/schema' || (error.instancePath === '' && matchesMissingProperty(error, 'schema')),
  },
  {
    message: 'protected local intake owner is invalid',
    matches: (error) =>
      error.instancePath === '/native_session_handle' ||
      (error.instancePath === '' && matchesMissingProperty(error, 'native_session_handle')),
  },
  {
    message: 'protected local intake authority path is invalid',
    matches: (error) =>
      error.instancePath === '/source_authorization_path' ||
      (error.instancePath === '' && matchesMissingProperty(error, 'source_authorization_path')),
  },
  {
    message: 'protected local intake work item missing',
    matches: (error) =>
      (error.instancePath === '' && matchesMissingProperty(error, 'work_item')) ||
      (error.instancePath === '/work_item' && error.keyword === 'type'),
  },
  {
    message: 'protected local intake kind is invalid',
    matches: (error) =>
      (error.instancePath === '/work_item' && matchesMissingProperty(error, 'canonical_kind')) ||
      error.instancePath === '/work_item/canonical_kind',
  },
  {
    message: 'protected local intake intent is invalid',
    matches: (error) =>
      (error.instancePath === '/work_item' && matchesMissingProperty(error, 'intent')) ||
      error.instancePath === '/work_item/intent',
  },
  {
    message: 'protected local intake project is invalid',
    matches: (error) =>
      (error.instancePath === '/work_item' && matchesMissingProperty(error, 'project_id')) ||
      error.instancePath === '/work_item/project_id',
  },
  {
    message: 'protected local intake risk flags',
    matches: (error) =>
      (error.instancePath === '/work_item' && matchesMissingProperty(error, 'risk_flags')) ||
      error.instancePath === '/work_item/risk_flags' ||
      error.instancePath.startsWith('/work_item/risk_flags/'),
  },
  {
    message: 'protected local intake labels',
    matches: (error) =>
      (error.instancePath === '/work_item' && matchesMissingProperty(error, 'labels')) ||
      error.instancePath === '/work_item/labels' ||
      error.instancePath.startsWith('/work_item/labels/'),
  },
  {
    message: 'protected local intake runtime paths',
    matches: (error) =>
      error.instancePath === '/runtime_code_paths' || error.instancePath.startsWith('/runtime_code_paths/'),
  },
]);

function intakeRejectionMessage(errors: readonly ErrorObject[]): string {
  for (const check of INTAKE_REJECTION_CHECKS)
    if (errors.some(check.matches)) return 'vida runtime-code rebind: ' + check.message;

  // Unreachable while the schema mirrors the guard set field for field; kept
  // fail-closed so a future schema divergence still rejects with structured detail.
  return (
    'vida runtime-code rebind: protected local intake does not match its strict schema: ' +
    errors.map((error) => error.instancePath + ' ' + (error.message ?? '')).join('; ')
  );
}

export function assertRuntimeCodeRebindIntake(value: unknown): asserts value is RuntimeCodeRebindIntake {
  const { intake } = compileValidators();

  if (!intake(value)) throw new Error(intakeRejectionMessage(intake.errors ?? []));
}

/**
 * Compile-time mirror contract. Each fixture is a representative shape the
 * owning schema accepts, written independently of the mirrors above; it must
 * satisfy the corresponding mirror. A mirror that diverges from its schema
 * fails to compile here. Runtime acceptance stays with the compiled
 * validators above. Exact-key strictness is schema-owned runtime behavior
 * (additionalProperties: false); TypeScript cannot express it in a mirror.
 */
type MirrorContract<Accepted extends Mirror, Mirror> = Accepted;

interface SchemaAcceptedRuntimeCodeRebindPlan {
  readonly schema: 'VidaRuntimeCodeRebindPlan/v1';
  readonly repair_id: string;
  readonly actor: string;
  readonly timestamp: string;
  readonly runtime_code_paths: readonly string[];
  readonly lease_transition: 'resume_paused' | 'already_active';
  readonly request: unknown;
  readonly digest: string;
}

interface SchemaAcceptedDeliveredWorkContinuationPlan {
  readonly schema: 'VidaDeliveredWorkContinuationPlan/v1';
  readonly repair_id: string;
  readonly actor: string;
  readonly timestamp: string;
  readonly source_transition_id: string;
  readonly runtime_code_paths: readonly string[];
  readonly request: unknown;
  readonly digest: string;
}

interface SchemaAcceptedIntakeWorkItem {
  readonly canonical_kind: string;
  readonly intent: string;
  readonly project_id: string;
  readonly risk_flags: readonly string[];
  readonly labels: readonly string[];
}

interface SchemaAcceptedIntake {
  readonly schema: string;
  readonly native_session_handle: string;
  readonly source_authorization_path: string;
  readonly runtime_code_paths?: readonly string[];
  readonly work_item: SchemaAcceptedIntakeWorkItem;
}

// oxlint-disable-next-line eslint/no-unused-vars -- mirror contract root; consumed by the type system only.
type RuntimeCodeRebindMirrorContract = MirrorContract<
  SchemaAcceptedRuntimeCodeRebindPlan,
  VidaRuntimeCodeRebindPlanFields
> &
  MirrorContract<SchemaAcceptedDeliveredWorkContinuationPlan, VidaDeliveredWorkContinuationPlanFields> &
  MirrorContract<SchemaAcceptedIntake, RuntimeCodeRebindIntake>;

// Negative probe: the schema accepts only the two declared lease transitions,
// so this otherwise valid plan shape must NOT satisfy the mirror; the
// unused-directive error fires if a mirror divergence ever makes it acceptable.
interface SchemaRejectedLeaseTransition {
  readonly schema: 'VidaRuntimeCodeRebindPlan/v1';
  readonly repair_id: string;
  readonly actor: string;
  readonly timestamp: string;
  readonly runtime_code_paths: readonly string[];
  readonly lease_transition: 'resume';
  readonly request: unknown;
  readonly digest: string;
}

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected plan contract root; consumed by the type system only.
type RuntimeCodeRebindRejectedLeaseContract = MirrorContract<
  // @ts-expect-error -- schema-rejected lease transition must not satisfy the mirror
  SchemaRejectedLeaseTransition,
  VidaRuntimeCodeRebindPlanFields
>;

// Negative probe: the schema requires work-item risk flags, so this otherwise
// valid work-item shape must NOT satisfy the mirror.
interface SchemaRejectedIntakeWorkItem {
  readonly canonical_kind: string;
  readonly intent: string;
  readonly project_id: string;
  readonly labels: readonly string[];
}

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected intake contract root; consumed by the type system only.
type RuntimeCodeRebindRejectedIntakeContract = MirrorContract<
  // @ts-expect-error -- schema-required risk flags must not be omittable in the mirror
  SchemaRejectedIntakeWorkItem,
  RuntimeCodeRebindIntakeWorkItem
>;
