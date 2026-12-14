import type { ErrorObject, ValidateFunction } from 'ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';
import assuranceSchema from '../../schemas/local-release-assurance.v1.schema.json' with { type: 'json' };
import sealSchema from '../../schemas/local-release-source-seal.v1.schema.json' with { type: 'json' };
import testsSchema from '../../schemas/local-release-tests.v1.schema.json' with { type: 'json' };
import beforeimageSchema from '../../schemas/native-delivery-evidence-beforeimage.v1.schema.json' with { type: 'json' };
import closureReferenceSchema from '../../schemas/native-delivery-evidence-reference.v1.schema.json' with { type: 'json' };
import custodySchema from '../../schemas/native-delivery-evidence-repair-custody.v1.schema.json' with { type: 'json' };
import planSchema from '../../schemas/native-delivery-evidence-repair-plan.v1.schema.json' with { type: 'json' };
import stateSchema from '../../schemas/native-delivery-evidence-repair-state.v1.schema.json' with { type: 'json' };
import observationSchema from '../../schemas/native-delivery-evidence-observation.v1.schema.json' with { type: 'json' };
import releaseBeforeimageSchema from '../../schemas/native-delivery-evidence-release-beforeimage.v1.schema.json' with { type: 'json' };

/**
 * Typed boundary for the native-delivery-evidence repair payloads and the
 * closure-reference gates consumed by bin/repair-native-delivery-evidence.ts.
 * The owning JSON Schemas keep single ownership of acceptance: each parsed
 * payload is validated here by the compiled validators below, and the bin
 * boundary works with typed mirrors and the runtime owners it already owns
 * (releaseRelative, parseReleaseFileIdentity, digest recomputation) instead
 * of hand-rolled guards.
 *
 * The mirrors intentionally mirror the legacy hand-rolled guard sets field
 * for field, including their leniencies: presence-only fields stay
 * unconstrained, entry items stay lenient about additional keys, and checks
 * that depend on runtime values (equalities, digest recomputation, joined
 * path comparisons, actor length caps in UTF-16 code units) stay with the
 * bin consumer. Rejection messages reproduce the legacy guard messages
 * exactly, including the check order: each multi-stage schema maps its error
 * classes back to the legacy stage order, so rejection is
 * observable-identical. The mirrors are maintained by hand and pinned by the
 * compile-time contract at the bottom of this file.
 */

/** Parsed-JSON value domain owned by the closure reference walker. */
export type NativeEvidenceJsonValue =
  | string
  | number
  | boolean
  | null
  | readonly NativeEvidenceJsonValue[]
  | { readonly [key: string]: NativeEvidenceJsonValue };

/** Object member of the parsed-JSON value domain. */
export type NativeEvidenceJsonObject = { readonly [key: string]: NativeEvidenceJsonValue };

/** Container member of the parsed-JSON value domain. */
export type NativeEvidenceJsonContainer = NativeEvidenceJsonObject | readonly NativeEvidenceJsonValue[];

/** Field-tier mirror of `local-release-tests.v1.schema.json#/record`. */
interface LocalReleaseTestsRecord {
  readonly schema: 'VidaLocalReleaseTests/v1';
  readonly operation_id: string;
  readonly version: string;
  readonly tests: readonly unknown[];
}

/** Lenient lane-item mirror of `local-release-tests.v1.schema.json#/lane`. */
interface LocalReleaseTestLane {
  readonly lane: string;
}

/** Field-tier mirror of `local-release-tests.v1.schema.json#/entry`. */
interface LocalReleaseTestEntry {
  readonly lane: string;
  readonly path: string;
  readonly inputs: readonly string[];
  readonly input_binding: string;
  readonly sha256: string;
}

/** Field-tier mirror of `local-release-assurance.v1.schema.json`. */
interface LocalReleaseAssurance {
  readonly schema: 'VidaLocalReleaseAssurance/v1';
  readonly operation_id: string;
  readonly sealed_fingerprint: string;
  readonly scope_path: unknown;
  readonly clear_work_id: unknown;
  readonly repository_id: unknown;
  readonly project_id: unknown;
  readonly reviews: readonly unknown[];
}

/** Entry mirror of the source-seal entries gate. */
interface SourceSealEntry {
  readonly path: string;
  readonly sha256: string;
}

/** Field-tier mirror of `local-release-source-seal.v1.schema.json#/binding`. */
interface SourceSealBinding {
  readonly operation_id: string;
  readonly version: string;
  readonly source_binding: string;
  readonly tarball_sha256: string;
  readonly sealed_fingerprint: string;
  readonly entries: ReadonlyArray<SourceSealEntry>;
}

/** Unseal-tier mirror of `native-delivery-evidence-repair-plan.v1.schema.json#/unseal`. */
interface RepairPlanUnseal {
  readonly schema: 'NativeDeliveryEvidenceRepairPlan/v1';
  readonly operation_id: unknown;
  readonly version: unknown;
  readonly actor: unknown;
  readonly release_before: unknown;
  readonly source_before: unknown;
  readonly closure: unknown;
  readonly beforeimages: unknown;
  readonly digest: string;
}

/** Inventory-tier mirror of `native-delivery-evidence-repair-plan.v1.schema.json#/identity`. */
interface RepairPlanIdentityBeforeimageItem {
  readonly path: string;
}

interface RepairPlanIdentity {
  readonly operation_id: string;
  readonly version: string;
  readonly source_before: string;
  readonly actor: string;
  readonly beforeimages: ReadonlyArray<RepairPlanIdentityBeforeimageItem>;
}

/** Unseal-tier mirror of `native-delivery-evidence-repair-state.v1.schema.json#/unseal`. */
interface RepairStateUnseal {
  readonly schema: 'NativeDeliveryEvidenceRepairState/v1';
  readonly operation_id: unknown;
  readonly plan_digest: unknown;
  readonly phase: unknown;
  readonly digest: string;
}

/** Phase-tier mirror of `native-delivery-evidence-repair-state.v1.schema.json#/phase`. */
interface RepairStatePhase {
  readonly operation_id: string;
  readonly plan_digest: string;
  readonly phase: string;
}

/** Unseal-tier mirror of `native-delivery-evidence-repair-custody.v1.schema.json#/unseal`. */
interface RepairCustodyUnseal {
  readonly schema: 'NativeDeliveryEvidenceRepairCustody/v1';
  readonly operation_id: unknown;
  readonly plan_digest: unknown;
  readonly beforeimages: unknown;
  readonly digest: string;
}

/** Identity-tier mirror of `native-delivery-evidence-repair-custody.v1.schema.json#/identity`. */
interface RepairCustodyIdentity {
  readonly operation_id: string;
  readonly plan_digest: string;
  readonly beforeimages: readonly unknown[];
}

/** Field-tier mirror of `native-delivery-evidence-beforeimage.v1.schema.json`. */
interface NativeEvidenceBeforeimage {
  readonly path: unknown;
  readonly kind: 'file';
  readonly exists: boolean;
  readonly identity: unknown;
  readonly sha256: unknown;
  readonly copy: unknown;
}

/** Field-tier mirror of `native-delivery-evidence-release-beforeimage.v1.schema.json`. */
export interface ReleaseBeforeimagePending {
  readonly operation_id: string;
  readonly version: string;
}

export interface ReleaseBeforeimage {
  readonly operation_id: string;
  readonly version: string;
  readonly status: string;
  readonly source_binding: string;
  readonly tarball_sha256: string;
  readonly pending: ReleaseBeforeimagePending;
}

/**
 * Key-tier mirror of `native-delivery-evidence-observation.v1.schema.json#/fileObservationFields`.
 * The full path rule stays with the runtime releaseRelative owner; the mirror
 * only carries the key-set guarantee.
 */
interface NativeEvidenceFileObservationFields {
  readonly path: unknown;
  readonly kind: unknown;
  readonly exists: unknown;
  readonly identity: unknown;
  readonly sha256: unknown;
  readonly copy?: unknown;
}

/** Kind-tier mirror of `native-delivery-evidence-observation.v1.schema.json#/fileKind`. */
interface NativeEvidenceFileObservationKind {
  readonly kind: 'file';
  readonly exists: boolean;
}

/** Branch-tier mirror of `native-delivery-evidence-observation.v1.schema.json#/fileAbsentImage`. */
interface NativeEvidenceFileObservationAbsentImage {
  readonly identity: null;
  readonly sha256: null;
}

/** Branch-tier mirror of `native-delivery-evidence-observation.v1.schema.json#/filePresentHash`. */
interface NativeEvidenceFileObservationPresentHash {
  readonly sha256: string;
}

/**
 * Field-tier mirror of
 * `native-delivery-evidence-observation.v1.schema.json#/directoryObservationFields`.
 * The full path and identity rules stay with the runtime owners invoked by
 * the bin consumer after this gate.
 */
interface NativeEvidenceDirectoryObservationFields {
  readonly path: unknown;
  readonly kind: 'directory';
  readonly exists: true;
  readonly identity: unknown;
  readonly members: readonly unknown[];
}

/** Field-tier mirror of `native-delivery-evidence-observation.v1.schema.json#/closureFields`. */
interface NativeEvidenceClosureFields {
  readonly source_binding: string;
  readonly source_observations: readonly unknown[];
  readonly files: readonly unknown[];
  readonly directories: readonly unknown[];
}

/** Field-tier mirror of `native-delivery-evidence-reference.v1.schema.json#/standaloneInput`. */
interface NativeEvidenceStandaloneInput {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
}

/** Field-tier mirror of `native-delivery-evidence-reference.v1.schema.json#/documentWithOperationId`. */
interface DocumentWithOperationId {
  readonly operation_id: string;
}

/** Field-tier mirror of `native-delivery-evidence-reference.v1.schema.json#/documentWithPath`. */
interface DocumentWithPath {
  readonly path: string;
}

/** Field-tier mirror of `native-delivery-evidence-reference.v1.schema.json#/packEntryWithFilename`. */
interface PackEntryWithFilename {
  readonly filename: string;
}

/** Projection mirror of the package manifest identity fields the eligibility guard checks. */
interface PackageManifestIdentity {
  readonly name: string;
  readonly version: string;
}

/** Projection mirror of the release binding fields the eligibility guard checks. */
interface ReleaseBindingFields {
  readonly source_binding: string;
  readonly tarball_sha256: string;
}

interface NativeDeliveryEvidenceBoundaryValidators {
  readonly testsRecord: ValidateFunction<LocalReleaseTestsRecord>;
  readonly testEntry: ValidateFunction<LocalReleaseTestEntry>;
  readonly testLane: ValidateFunction<LocalReleaseTestLane>;
  readonly assurance: ValidateFunction<LocalReleaseAssurance>;
  readonly sealKeys: ValidateFunction<object>;
  readonly sealBinding: ValidateFunction<SourceSealBinding>;
  readonly planUnseal: ValidateFunction<RepairPlanUnseal>;
  readonly planIdentity: ValidateFunction<RepairPlanIdentity>;
  readonly planActor: ValidateFunction<string>;
  readonly stateUnseal: ValidateFunction<RepairStateUnseal>;
  readonly statePhase: ValidateFunction<RepairStatePhase>;
  readonly custodyUnseal: ValidateFunction<RepairCustodyUnseal>;
  readonly custodyIdentity: ValidateFunction<RepairCustodyIdentity>;
  readonly beforeimage: ValidateFunction<NativeEvidenceBeforeimage>;
  readonly releaseBeforeimage: ValidateFunction<ReleaseBeforeimage>;
  readonly fileObservationFields: ValidateFunction<NativeEvidenceFileObservationFields>;
  readonly fileKind: ValidateFunction<NativeEvidenceFileObservationKind>;
  readonly fileAbsentImage: ValidateFunction<NativeEvidenceFileObservationAbsentImage>;
  readonly filePresentHash: ValidateFunction<NativeEvidenceFileObservationPresentHash>;
  readonly directoryFields: ValidateFunction<NativeEvidenceDirectoryObservationFields>;
  readonly closureFields: ValidateFunction<NativeEvidenceClosureFields>;
  readonly standaloneInput: ValidateFunction<NativeEvidenceStandaloneInput>;
  readonly manifestIdentity: ValidateFunction<PackageManifestIdentity>;
  readonly releaseBindingFields: ValidateFunction<ReleaseBindingFields>;
  readonly jsonValue: ValidateFunction<NativeEvidenceJsonValue>;
  readonly jsonObject: ValidateFunction<NativeEvidenceJsonObject>;
  readonly jsonString: ValidateFunction<string>;
  readonly jsonContainer: ValidateFunction<NativeEvidenceJsonContainer>;
  readonly tarballFilename: ValidateFunction<string>;
  readonly documentWithOperationId: ValidateFunction<DocumentWithOperationId>;
  readonly documentWithPath: ValidateFunction<DocumentWithPath>;
  readonly packEntryWithFilename: ValidateFunction<PackEntryWithFilename>;
}

let validators: NativeDeliveryEvidenceBoundaryValidators | undefined;

function compileValidators(): NativeDeliveryEvidenceBoundaryValidators {
  if (validators !== undefined) return validators;
  const ajv = new Ajv2020({ strict: true, allErrors: true, ownProperties: true });
  validators = Object.freeze({
    testsRecord: ajv.compile<LocalReleaseTestsRecord>(testsSchema.$defs.record),
    testEntry: ajv.compile<LocalReleaseTestEntry>(testsSchema.$defs.entry),
    testLane: ajv.compile<LocalReleaseTestLane>(testsSchema.$defs.lane),
    assurance: ajv.compile<LocalReleaseAssurance>(assuranceSchema),
    sealKeys: ajv.compile<object>(sealSchema.$defs.keys),
    sealBinding: ajv.compile<SourceSealBinding>(sealSchema.$defs.binding),
    planUnseal: ajv.compile<RepairPlanUnseal>(planSchema.$defs.unseal),
    planIdentity: ajv.compile<RepairPlanIdentity>(planSchema.$defs.identity),
    planActor: ajv.compile<string>(planSchema.$defs.actor),
    stateUnseal: ajv.compile<RepairStateUnseal>(stateSchema.$defs.unseal),
    statePhase: ajv.compile<RepairStatePhase>(stateSchema.$defs.phase),
    custodyUnseal: ajv.compile<RepairCustodyUnseal>(custodySchema.$defs.unseal),
    custodyIdentity: ajv.compile<RepairCustodyIdentity>(custodySchema.$defs.identity),
    beforeimage: ajv.compile<NativeEvidenceBeforeimage>(beforeimageSchema),
    releaseBeforeimage: ajv.compile<ReleaseBeforeimage>(releaseBeforeimageSchema),
    fileObservationFields: ajv.compile<NativeEvidenceFileObservationFields>(
      observationSchema.$defs.fileObservationFields,
    ),
    fileKind: ajv.compile<NativeEvidenceFileObservationKind>(observationSchema.$defs.fileKind),
    fileAbsentImage: ajv.compile<NativeEvidenceFileObservationAbsentImage>(observationSchema.$defs.fileAbsentImage),
    filePresentHash: ajv.compile<NativeEvidenceFileObservationPresentHash>(observationSchema.$defs.filePresentHash),
    directoryFields: ajv.compile<NativeEvidenceDirectoryObservationFields>(
      observationSchema.$defs.directoryObservationFields,
    ),
    closureFields: ajv.compile<NativeEvidenceClosureFields>(observationSchema.$defs.closureFields),
    standaloneInput: ajv.compile<NativeEvidenceStandaloneInput>(closureReferenceSchema.$defs.standaloneInput),
    manifestIdentity: ajv.compile<PackageManifestIdentity>({
      type: 'object',
      required: ['name', 'version'],
      properties: { name: { type: 'string' }, version: { type: 'string' } },
    }),
    releaseBindingFields: ajv.compile<ReleaseBindingFields>({
      type: 'object',
      required: ['source_binding', 'tarball_sha256'],
      properties: { source_binding: { type: 'string' }, tarball_sha256: { type: 'string' } },
    }),
    jsonValue: ajv.compile<NativeEvidenceJsonValue>({
      anyOf: [
        { type: 'string' },
        { type: 'number' },
        { type: 'boolean' },
        { type: 'null' },
        { type: 'array' },
        {
          type: 'object',
        },
      ],
    }),
    jsonObject: ajv.compile<NativeEvidenceJsonObject>(closureReferenceSchema.$defs.jsonObject),
    jsonString: ajv.compile<string>(closureReferenceSchema.$defs.jsonString),
    jsonContainer: ajv.compile<NativeEvidenceJsonContainer>(closureReferenceSchema.$defs.jsonContainer),
    tarballFilename: ajv.compile<string>(closureReferenceSchema.$defs.tarballFilename),
    documentWithOperationId: ajv.compile<DocumentWithOperationId>(closureReferenceSchema.$defs.documentWithOperationId),
    documentWithPath: ajv.compile<DocumentWithPath>(closureReferenceSchema.$defs.documentWithPath),
    packEntryWithFilename: ajv.compile<PackEntryWithFilename>(closureReferenceSchema.$defs.packEntryWithFilename),
  });

  return validators;
}

/**
 * Rejection checks reproduce a legacy guard chain's stage order over the
 * compiled validator's error list; the first matching check decides the
 * message, exactly like the legacy throw order.
 */
interface RejectionCheck {
  readonly message: string;
  readonly matches: (error: ErrorObject) => boolean;
}

function isRootKeyError(error: ErrorObject): boolean {
  return (
    error.instancePath === '' &&
    (error.keyword === 'required' || error.keyword === 'additionalProperties' || error.keyword === 'type')
  );
}

const TESTS_RECORD_REJECTION_CHECKS: readonly RejectionCheck[] = Object.freeze([
  { message: 'native evidence repair fields differ', matches: isRootKeyError },
  { message: 'current local test record invalid', matches: () => true },
]);

const TEST_ENTRY_REJECTION_CHECKS: readonly RejectionCheck[] = Object.freeze([
  {
    message: 'native evidence repair fields differ',
    matches: (error: ErrorObject) =>
      error.instancePath === '' && (error.keyword === 'required' || error.keyword === 'additionalProperties'),
  },
  {
    message: 'current local test entry invalid',
    matches: (error: ErrorObject) =>
      ['/lane', '/path', '/input_binding', '/sha256'].includes(error.instancePath) ||
      (error.instancePath === '/inputs' && (error.keyword === 'type' || error.keyword === 'minItems')),
  },
  {
    message: 'current local test input set invalid',
    matches: (error: ErrorObject) =>
      error.instancePath === '/inputs' ? error.keyword === 'uniqueItems' : error.instancePath.startsWith('/inputs/'),
  },
]);

const ASSURANCE_REJECTION_CHECKS: readonly RejectionCheck[] = Object.freeze([
  { message: 'native evidence repair fields differ', matches: isRootKeyError },
  { message: 'current assurance record invalid', matches: () => true },
]);

const REPAIR_UNSEAL_REJECTION_CHECKS: readonly RejectionCheck[] = Object.freeze([
  { message: 'native evidence repair fields differ', matches: isRootKeyError },
  { message: 'native evidence repair seal differs', matches: () => true },
]);

const FILE_OBSERVATION_FIELDS_REJECTION_CHECKS: readonly RejectionCheck[] = Object.freeze([
  {
    message: 'native evidence file observation invalid',
    matches: (error: ErrorObject) => error.instancePath === '' && error.keyword === 'type',
  },
  {
    message: 'native evidence repair fields differ',
    matches: (error: ErrorObject) =>
      error.instancePath === '' && (error.keyword === 'required' || error.keyword === 'additionalProperties'),
  },
]);

const DIRECTORY_FIELDS_REJECTION_CHECKS: readonly RejectionCheck[] = Object.freeze([
  { message: 'native evidence repair fields differ', matches: isRootKeyError },
  { message: 'native evidence directory observation invalid', matches: () => true },
]);

const CLOSURE_FIELDS_REJECTION_CHECKS: readonly RejectionCheck[] = Object.freeze([
  { message: 'native evidence repair fields differ', matches: isRootKeyError },
  {
    message: 'native evidence closure Source binding invalid',
    matches: (error: ErrorObject) => error.instancePath === '/source_binding',
  },
  {
    message: 'native evidence closure inventory invalid',
    matches: (error: ErrorObject) =>
      ['/source_observations', '/files', '/directories'].includes(error.instancePath) && error.keyword === 'type',
  },
]);

const STANDALONE_INPUT_REJECTION_CHECKS: readonly RejectionCheck[] = Object.freeze([
  {
    message: 'native evidence repair fields differ',
    matches: (error: ErrorObject) =>
      error.instancePath === '' && (error.keyword === 'required' || error.keyword === 'additionalProperties'),
  },
  { message: 'native evidence standalone input invalid', matches: () => true },
]);

function rejectionMessage(checks: readonly RejectionCheck[], errors: readonly ErrorObject[], fallback: string): string {
  for (const check of checks) if (errors.some(check.matches)) return check.message;

  // Unreachable while the schema mirrors the guard set field for field; kept
  // fail-closed so a future schema divergence still rejects with structured detail.
  return fallback + ': ' + errors.map((error) => error.instancePath + ' ' + (error.message ?? '')).join('; ');
}

/**
 * Every legacy guard this boundary mirrors rejected through requireRelease,
 * which prefixes messages with 'Local release: '. The boundary reproduces
 * that prefix so rejection stays byte-exact for the repair consumers.
 */
function reject(message: string): never {
  throw new Error('Local release: ' + message);
}

export function assertLocalReleaseTestsRecord(value: unknown): asserts value is LocalReleaseTestsRecord {
  const { testsRecord } = compileValidators();

  if (!testsRecord(value))
    reject(
      rejectionMessage(TESTS_RECORD_REJECTION_CHECKS, testsRecord.errors ?? [], 'current local test record invalid'),
    );
}

export function assertLocalReleaseTestLane(value: unknown): asserts value is LocalReleaseTestLane {
  const { testLane } = compileValidators();

  if (!testLane(value)) reject('current local test lane invalid');
}

export function assertLocalReleaseTestEntry(value: unknown): asserts value is LocalReleaseTestEntry {
  const { testEntry } = compileValidators();

  if (!testEntry(value))
    reject(rejectionMessage(TEST_ENTRY_REJECTION_CHECKS, testEntry.errors ?? [], 'current local test entry invalid'));
}

export function assertLocalReleaseAssurance(value: unknown): asserts value is LocalReleaseAssurance {
  const { assurance } = compileValidators();

  if (!assurance(value))
    reject(rejectionMessage(ASSURANCE_REJECTION_CHECKS, assurance.errors ?? [], 'current assurance record invalid'));
}

/**
 * Mirrors the legacy assertSealKeys exact key-set gate for source-seal.json.
 * currentSeal runs this gate before reading the current source binding, so it
 * stays a separate export from the binding gate below.
 */
export function assertSourceSealKeys(value: unknown): asserts value is object {
  const { sealKeys } = compileValidators();

  if (!sealKeys(value)) reject('native evidence repair fields differ');
}

/**
 * Mirrors the legacy assertSealIdentity field-type gate + assertSealEntries
 * entry-shape gate for source-seal.json. The legacy identity and entry gates
 * shared one caller-provided message, so every binding error class maps to
 * `rejection`; the non-empty entry count, the runtime equalities and the
 * digest recomputation stay with the bin consumer.
 */
export function assertSourceSealBinding(value: unknown, rejection: string): asserts value is SourceSealBinding {
  const { sealBinding } = compileValidators();

  if (!sealBinding(value)) reject(rejection);
}

export function assertNativeDeliveryEvidenceRepairPlanUnseal(value: unknown): asserts value is RepairPlanUnseal {
  const { planUnseal } = compileValidators();

  if (!planUnseal(value))
    reject(
      rejectionMessage(REPAIR_UNSEAL_REJECTION_CHECKS, planUnseal.errors ?? [], 'native evidence repair seal differs'),
    );
}

export function assertNativeDeliveryEvidenceRepairPlanIdentity(value: unknown): asserts value is RepairPlanIdentity {
  const { planIdentity } = compileValidators();

  if (!planIdentity(value)) reject('native evidence repair plan identity differs');
}

/** Mirrors the legacy actor field gate; the UTF-16 length cap stays with the consumer. */
export function assertNativeDeliveryEvidenceRepairActor(value: unknown): asserts value is string {
  const { planActor } = compileValidators();

  if (!planActor(value)) reject('repair actor missing');
}

export function assertNativeDeliveryEvidenceRepairStateUnseal(value: unknown): asserts value is RepairStateUnseal {
  const { stateUnseal } = compileValidators();

  if (!stateUnseal(value))
    reject(
      rejectionMessage(REPAIR_UNSEAL_REJECTION_CHECKS, stateUnseal.errors ?? [], 'native evidence repair seal differs'),
    );
}

export function assertNativeDeliveryEvidenceRepairStatePhase(value: unknown): asserts value is RepairStatePhase {
  const { statePhase } = compileValidators();

  if (!statePhase(value)) reject('native evidence repair phase differs');
}

export function assertNativeDeliveryEvidenceRepairCustodyUnseal(value: unknown): asserts value is RepairCustodyUnseal {
  const { custodyUnseal } = compileValidators();

  if (!custodyUnseal(value))
    reject(
      rejectionMessage(
        REPAIR_UNSEAL_REJECTION_CHECKS,
        custodyUnseal.errors ?? [],
        'native evidence repair seal differs',
      ),
    );
}

export function assertNativeDeliveryEvidenceRepairCustodyIdentity(
  value: unknown,
): asserts value is RepairCustodyIdentity {
  const { custodyIdentity } = compileValidators();

  if (!custodyIdentity(value)) reject('native evidence custody differs');
}

export function assertNativeDeliveryEvidenceBeforeimage(value: unknown): asserts value is NativeEvidenceBeforeimage {
  const { beforeimage } = compileValidators();

  if (!beforeimage(value)) reject('native evidence beforeimage differs');
}

export function assertNativeDeliveryEvidenceReleaseBeforeimage(value: unknown): asserts value is ReleaseBeforeimage {
  const { releaseBeforeimage } = compileValidators();

  if (!releaseBeforeimage(value)) reject('native evidence repair release beforeimage invalid');
}

export function assertNativeDeliveryEvidenceFileObservationFields(
  value: unknown,
): asserts value is NativeEvidenceFileObservationFields {
  const { fileObservationFields } = compileValidators();

  if (!fileObservationFields(value))
    reject(
      rejectionMessage(
        FILE_OBSERVATION_FIELDS_REJECTION_CHECKS,
        fileObservationFields.errors ?? [],
        'native evidence file observation invalid',
      ),
    );
}

export function assertNativeDeliveryEvidenceFileObservationKind(
  value: unknown,
): asserts value is NativeEvidenceFileObservationKind {
  const { fileKind } = compileValidators();

  if (!fileKind(value)) reject('native evidence file kind invalid');
}

export function assertNativeDeliveryEvidenceFileObservationAbsentImage(
  value: unknown,
): asserts value is NativeEvidenceFileObservationAbsentImage {
  const { fileAbsentImage } = compileValidators();

  if (!fileAbsentImage(value)) reject('absent native evidence file has an image');
}

export function assertNativeDeliveryEvidenceFileObservationPresentHash(
  value: unknown,
): asserts value is NativeEvidenceFileObservationPresentHash {
  const { filePresentHash } = compileValidators();

  if (!filePresentHash(value)) reject('native evidence file hash invalid');
}

export function assertNativeDeliveryEvidenceDirectoryObservationFields(
  value: unknown,
): asserts value is NativeEvidenceDirectoryObservationFields {
  const { directoryFields } = compileValidators();

  if (!directoryFields(value))
    reject(
      rejectionMessage(
        DIRECTORY_FIELDS_REJECTION_CHECKS,
        directoryFields.errors ?? [],
        'native evidence directory observation invalid',
      ),
    );
}

export function assertNativeDeliveryEvidenceClosureFields(
  value: unknown,
): asserts value is NativeEvidenceClosureFields {
  const { closureFields } = compileValidators();

  if (!closureFields(value))
    reject(
      rejectionMessage(
        CLOSURE_FIELDS_REJECTION_CHECKS,
        closureFields.errors ?? [],
        'native evidence closure inventory invalid',
      ),
    );
}

export function assertNativeDeliveryEvidenceStandaloneInput(
  value: unknown,
): asserts value is NativeEvidenceStandaloneInput {
  const { standaloneInput } = compileValidators();

  if (!standaloneInput(value))
    reject(
      rejectionMessage(
        STANDALONE_INPUT_REJECTION_CHECKS,
        standaloneInput.errors ?? [],
        'native evidence standalone input invalid',
      ),
    );
}

export function assertPackageManifestIdentity(value: unknown): asserts value is PackageManifestIdentity {
  const { manifestIdentity } = compileValidators();

  if (!manifestIdentity(value)) reject('package manifest invalid');
}

export function assertReleaseBindingFields(value: unknown): asserts value is ReleaseBindingFields {
  const { releaseBindingFields } = compileValidators();

  if (!releaseBindingFields(value)) reject('release binding fields invalid');
}

export function isNativeEvidenceJsonValue(value: unknown): value is NativeEvidenceJsonValue {
  const { jsonValue } = compileValidators();

  return jsonValue(value);
}

export function isNativeEvidenceJsonObject(value: unknown): value is NativeEvidenceJsonObject {
  const { jsonObject } = compileValidators();

  return jsonObject(value);
}

export function isNativeEvidenceJsonString(value: unknown): value is string {
  const { jsonString } = compileValidators();

  return jsonString(value);
}

export function isNativeEvidenceJsonContainer(value: unknown): value is NativeEvidenceJsonContainer {
  const { jsonContainer } = compileValidators();

  return jsonContainer(value);
}

export function isTarballFilename(value: unknown): value is string {
  const { tarballFilename } = compileValidators();

  return tarballFilename(value);
}

export function isDocumentWithOperationId(value: unknown): value is DocumentWithOperationId {
  const { documentWithOperationId } = compileValidators();

  return documentWithOperationId(value);
}

export function isDocumentWithPath(value: unknown): value is DocumentWithPath {
  const { documentWithPath } = compileValidators();

  return documentWithPath(value);
}

export function isPackEntryWithFilename(value: unknown): value is PackEntryWithFilename {
  const { packEntryWithFilename } = compileValidators();

  return packEntryWithFilename(value);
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

interface SchemaAcceptedLocalReleaseTestsRecord {
  readonly schema: 'VidaLocalReleaseTests/v1';
  readonly operation_id: string;
  readonly version: string;
  readonly tests: readonly unknown[];
}

interface SchemaAcceptedLocalReleaseTestEntry {
  readonly lane: string;
  readonly path: string;
  readonly inputs: readonly string[];
  readonly input_binding: string;
  readonly sha256: string;
}

interface SchemaAcceptedSourceSealBinding {
  readonly operation_id: string;
  readonly version: string;
  readonly source_binding: string;
  readonly tarball_sha256: string;
  readonly sealed_fingerprint: string;
  readonly entries: ReadonlyArray<SourceSealEntry>;
}

interface SchemaAcceptedRepairPlanIdentity {
  readonly operation_id: string;
  readonly version: string;
  readonly source_before: string;
  readonly actor: string;
  readonly beforeimages: ReadonlyArray<RepairPlanIdentityBeforeimageItem>;
}

interface SchemaAcceptedReleaseBeforeimage {
  readonly operation_id: string;
  readonly version: string;
  readonly status: string;
  readonly source_binding: string;
  readonly tarball_sha256: string;
  readonly pending: ReleaseBeforeimagePending;
}

interface SchemaAcceptedNativeEvidenceDirectoryObservationFields {
  readonly path: unknown;
  readonly kind: 'directory';
  readonly exists: true;
  readonly identity: unknown;
  readonly members: readonly unknown[];
}

interface SchemaAcceptedNativeEvidenceClosureFields {
  readonly source_binding: string;
  readonly source_observations: readonly unknown[];
  readonly files: readonly unknown[];
  readonly directories: readonly unknown[];
}

// oxlint-disable-next-line eslint/no-unused-vars -- mirror contract root; consumed by the type system only.
type NativeDeliveryEvidenceMirrorContract = MirrorContract<
  SchemaAcceptedLocalReleaseTestsRecord,
  LocalReleaseTestsRecord
> &
  MirrorContract<SchemaAcceptedLocalReleaseTestEntry, LocalReleaseTestEntry> &
  MirrorContract<SchemaAcceptedSourceSealBinding, SourceSealBinding> &
  MirrorContract<SchemaAcceptedRepairPlanIdentity, RepairPlanIdentity> &
  MirrorContract<SchemaAcceptedReleaseBeforeimage, ReleaseBeforeimage> &
  MirrorContract<SchemaAcceptedNativeEvidenceDirectoryObservationFields, NativeEvidenceDirectoryObservationFields> &
  MirrorContract<SchemaAcceptedNativeEvidenceClosureFields, NativeEvidenceClosureFields>;

// Negative probe: the entry schema requires unique string inputs, so an
// otherwise valid entry with duplicate inputs must NOT satisfy the mirror's
// entry-field guarantee set; the unused-directive error fires if a mirror
// divergence ever makes the rejected fixture acceptable.
interface SchemaRejectedTestEntryInputs {
  readonly lane: string;
  readonly path: string;
  readonly inputs: readonly number[];
  readonly input_binding: string;
  readonly sha256: string;
}

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected entry contract root; consumed by the type system only.
type NativeDeliveryEvidenceRejectedEntryContract = MirrorContract<
  // @ts-expect-error -- schema-required string inputs must not accept numbers in the mirror
  SchemaRejectedTestEntryInputs,
  LocalReleaseTestEntry
>;

// Negative probe: the closure schema requires a hex64 source binding, so this
// otherwise valid closure must NOT satisfy the mirror.
interface SchemaRejectedClosureSourceBinding {
  readonly source_binding: number;
  readonly source_observations: readonly unknown[];
  readonly files: readonly unknown[];
  readonly directories: readonly unknown[];
}

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected closure contract root; consumed by the type system only.
type NativeDeliveryEvidenceRejectedClosureContract = MirrorContract<
  // @ts-expect-error -- schema-required hex64 source binding must not accept numbers in the mirror
  SchemaRejectedClosureSourceBinding,
  NativeEvidenceClosureFields
>;
