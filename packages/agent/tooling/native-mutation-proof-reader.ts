import path from 'node:path';
import { isRecord as isObject } from '../src/contracts/forward-controller-values.ts';
import { canonicalJson } from '../src/contracts/canonical-json-core.ts';
import z from 'zod';
import { readBoundedMutationArtifact, mutationArtifactByteLimit } from './mutation-artifact-reader.ts';
import { mutationPartitionSources, type MutationPartition } from './mutation-partitions.ts';
import {
  descriptorHasValidSelection,
  isMutationInputDescriptorSchema,
  mutationPartitionSourceBinding,
  mutationTestContextBinding,
} from './mutation-command-runner.ts';
import {
  buildMutationTestCommand,
  executionIdentityDigest,
  executionIdentityForInvocation,
  junitOutcome,
  mutationReceiptMatches,
  nativeMutationActivationHitCount,
  parseMutationBodyEvents,
  validCapturedOutput,
  type MutationEvidenceReceipt,
  type MutationJUnitCase,
  type MutationProcessResult,
  type collectExecutionIdentity,
} from './mutation-evidence.ts';
import { qualityFingerprint, sha256, testSelectionFingerprint, type InputDigest } from './bun-coverage-evidence.ts';
import {
  validateNativeMutationPartitionProof,
  type MutationMapBinding,
  type NativeMutationArtifactRef,
  type NativeMutationPartitionProof,
  type NativeMutationPartitionProofV2,
  type NativeMutationProofEvidence,
  type NativeMutationReceiptReference,
  type NativeMutationValidationContext,
  type NativeMutationBatchResult,
} from './mutation-map.ts';
import { isBooleanValue, isNumberValue, isStringValue } from '../src/contracts/predicate-primitives.js';
import { SHA256_HEX } from '../src/contracts/check-primitives.js';

type CandidateNativeMutationReport = {
  schema: 'CandidateNativeMutationReport/v1';
  producer_kind: 'native-instrumenter-batches/v1';
  qualification_scope: 'partition';
  full_qualification: false;
  status: 'pilot-pass';
  binding: MutationMapBinding;
  tests: string[];
  required_effective_score: 1;
  effective_score: 1;
  mutants: number;
  killed: number;
  non_killed: [];
  unknown_mutants: [];
  native_partition_proof: NativeMutationArtifactRef;
};

export type NativeMutationPartitionRead = {
  report: CandidateNativeMutationReport;
  proof: NativeMutationPartitionProof;
  validation_context: NativeMutationArtifactRef;
  descriptor: Record<string, unknown>;
  context: NativeMutationValidationContext;
};

type JsonObject = Record<string, unknown>;

const fatalDecoder = new TextDecoder('utf-8', { fatal: true });
// A proof closure may contain many individually valid files. Keep retained
// bytes bounded across the entire closure, including raw runner/JUnit bodies.

const readerAggregateByteLimit = 128 * 1024 * 1024;

const sha256Schema = z.string().regex(SHA256_HEX);
const nonEmptyStringSchema = z.string().min(1);
const absolutePathSchema = nonEmptyStringSchema.refine((value) => path.isAbsolute(value));

const relativePathSchema = nonEmptyStringSchema.refine(
  (value) => !value.startsWith('/') && !value.includes('\\') && !value.split('/').includes('..'),
);

const safeIntegerSchema = z.number().int().refine(Number.isSafeInteger);
const positiveSafeIntegerSchema = safeIntegerSchema.min(1);
const nullableStringSchema = z.union([z.string(), z.null()]);
const nullableBooleanSchema = z.union([z.boolean(), z.null()]);
const nonEmptyStringArraySchema = z.array(nonEmptyStringSchema);
const stringArraySchema = z.array(z.string());
const decimalFiletimeSchema = z.string().regex(/^(?:0|[1-9]\d*)$/u);

const digestRowSchema = z.object({ path: relativePathSchema, sha256: sha256Schema }).strict();

const artifactRefSchema = z
  .object({
    file: nonEmptyStringSchema.refine((value) => path.basename(value) === value && value.endsWith('.json')),
    bytes: positiveSafeIntegerSchema.max(mutationArtifactByteLimit),
    sha256: sha256Schema,
  })
  .strict();

const stringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item: unknown) => isStringValue(item));

function isSha256(value: unknown): value is string {
  return sha256Schema.safeParse(value).success;
}

function isNonEmptyString(value: unknown): value is string {
  return nonEmptyStringSchema.safeParse(value).success;
}

function hasRequiredAndAllowedKeys(
  value: JsonObject,
  required: readonly string[],
  allowed: readonly string[],
): boolean {
  return required.every((key) => Object.hasOwn(value, key)) && Object.keys(value).every((key) => allowed.includes(key));
}

const exactKeys = (value: JsonObject, keys: readonly string[]) =>
  Object.keys(value).sort().join('\0') === [...keys].sort().join('\0');

const same = (left: unknown, right: unknown) => canonicalJson(left) === canonicalJson(right);

function canonicalJsonText(value: InputDigest[]): string {
  const text = canonicalJson(value);

  if (text === undefined) throw new Error('Native mutation evidence is not canonical JSON.');

  return text;
}

function assertArtifactRef(value: unknown): asserts value is NativeMutationArtifactRef {
  if (!artifactRefSchema.safeParse(value).success)
    throw new Error('Native mutation proof artifact reference is invalid.');
}

function parseJson(bytes: Buffer, role: string): JsonObject {
  let value: unknown;

  try {
    value = JSON.parse(fatalDecoder.decode(bytes));
  } catch {
    throw new Error(`Native mutation ${role} is not fatal-UTF-8 JSON.`);
  }

  if (!isObject(value)) throw new Error(`Native mutation ${role} is not an object.`);

  return value;
}

function assertBinding(value: unknown): asserts value is MutationMapBinding {
  if (
    !isObject(value) ||
    !exactKeys(value, [
      'run_id',
      'partition',
      'input_fingerprint',
      'source_fingerprint',
      'test_fingerprint',
      'tool_fingerprint',
      'partition_sources',
    ])
  )
    throw new Error('Native mutation binding is malformed.');

  const sources = z.array(digestRowSchema).safeParse(value.partition_sources);

  if (
    !isNonEmptyString(value.run_id) ||
    !isNonEmptyString(value.partition) ||
    !isSha256(value.input_fingerprint) ||
    !isSha256(value.source_fingerprint) ||
    !isSha256(value.test_fingerprint) ||
    !isSha256(value.tool_fingerprint) ||
    !sources.success ||
    new Set(sources.data.map((row) => row.path)).size !== sources.data.length
  )
    throw new Error('Native mutation binding is malformed.');
}

type CapturedExecutionIdentity = Awaited<ReturnType<typeof collectExecutionIdentity>>;

function assertExecutionIdentity(value: unknown): asserts value is CapturedExecutionIdentity {
  const keys = [
    'schema',
    'bun_executable',
    'bun_executable_sha256',
    'bun_executable_file',
    'bun_version',
    'platform',
    'arch',
    'cwd',
    'package_root',
    'sandbox_root',
    'command',
    'test_files',
    'source_fingerprint',
    'test_fingerprint',
    'tool_fingerprint',
  ];

  if (
    !isObject(value) ||
    !exactKeys(value, keys) ||
    value.schema !== 'MutationExecutionIdentity/v2' ||
    !absolutePathSchema.safeParse(value.bun_executable).success ||
    !isSha256(value.bun_executable_sha256) ||
    !isObject(value.bun_executable_file) ||
    !exactKeys(value.bun_executable_file, ['device', 'inode', 'size', 'modified_ns', 'changed_ns']) ||
    Object.values(value.bun_executable_file).some((field) => !decimalFiletimeSchema.safeParse(field).success) ||
    value.bun_executable_file.size === '0' ||
    !isNonEmptyString(value.bun_version) ||
    !isNonEmptyString(value.platform) ||
    !isNonEmptyString(value.arch) ||
    !isAbsolutePath(value.cwd) ||
    !isAbsolutePath(value.package_root) ||
    !isAbsolutePath(value.sandbox_root) ||
    !Array.isArray(value.command) ||
    !Array.isArray(value.test_files) ||
    ['source_fingerprint', 'test_fingerprint', 'tool_fingerprint'].some((field) => !isSha256(value[field]))
  )
    throw new Error('Native mutation captured execution identity is malformed.');

  const command: unknown[] = value.command;
  const testFiles: unknown[] = value.test_files;

  if (
    !nonEmptyStringArraySchema.safeParse(command).success ||
    testFiles.length < 1 ||
    !z.array(relativePathSchema).safeParse(testFiles).success ||
    new Set(testFiles).size !== testFiles.length
  )
    throw new Error('Native mutation captured execution identity is malformed.');
}

function isAbsolutePath(value: unknown): value is string {
  return absolutePathSchema.safeParse(value).success;
}

function assertDigestRows(value: unknown, label: string): asserts value is InputDigest[] {
  if (!Array.isArray(value)) throw new Error(`Native mutation ${label} digest rows are malformed.`);
  const rows: unknown[] = value;
  let previous: string | undefined;

  for (const row of rows) {
    const parsed = digestRowSchema.safeParse(row);

    if (!parsed.success) throw new Error(`Native mutation ${label} digest rows are malformed.`);

    if (previous !== undefined && previous >= parsed.data.path)
      throw new Error(`Native mutation ${label} digest rows are not in canonical path order.`);
    previous = parsed.data.path;
  }
}

type ProcessCustody = NonNullable<MutationProcessResult['processCustody']>;

const processAttemptSchema = z
  .object({
    signal: z.enum(['SIGTERM', 'SIGKILL']),
    target: z.enum(['child', 'process-group']),
    outcome: z.string(),
    error: z.string().optional(),
  })
  .strict();

const processAttemptsSchema = z.array(processAttemptSchema);

const windowsJobObservationSchema = z
  .object({
    schema: z.literal('VidaWindowsJobObservation/v1'),
    assigned_before_resume: z.boolean(),
    creation_filetime: nullableStringSchema,
    exit_filetime: nullableStringSchema,
    active_processes: z.union([z.null(), safeIntegerSchema]),
    total_processes: z.union([z.null(), safeIntegerSchema]),
    observer_error: nullableStringSchema,
  })
  .strict();

const captureErrorSchema = z
  .object({
    stream: z.enum(['stdout', 'stderr']),
    codes: stringArraySchema,
  })
  .strict();

const outputCaptureSchema = z.union([
  z
    .object({
      complete: z.literal(true),
      stdout: z.unknown(),
      stderr: z.unknown(),
    })
    .strict(),
  z
    .object({
      complete: z.literal(false),
      errors: z.array(captureErrorSchema).optional(),
    })
    .strict(),
]);

function assertProcessCustody(value: unknown): asserts value is ProcessCustody {
  const required = [
    'pid',
    'scope',
    'terminationObserved',
    'processGroupTerminationObserved',
    'unrefCalled',
    'attempts',
  ];

  const allowed = [...required, 'unrefError', 'native_job'];

  if (
    !isObject(value) ||
    !hasRequiredAndAllowedKeys(value, required, allowed) ||
    !z.union([z.null(), positiveSafeIntegerSchema]).safeParse(value.pid).success ||
    (value.scope !== 'child' && value.scope !== 'owned-process-group') ||
    !z.boolean().safeParse(value.terminationObserved).success ||
    !nullableBooleanSchema.safeParse(value.processGroupTerminationObserved).success ||
    !z.boolean().safeParse(value.unrefCalled).success ||
    !(!Object.hasOwn(value, 'unrefError') || nullableStringSchema.safeParse(value.unrefError).success) ||
    !Array.isArray(value.attempts)
  )
    throw new Error('Native mutation process custody is malformed.');

  const attempts = processAttemptsSchema.safeParse(value.attempts);

  if (!attempts.success) throw new Error('Native mutation process custody attempts are malformed.');

  if (Object.hasOwn(value, 'native_job')) {
    if (!windowsJobObservationSchema.safeParse(value.native_job).success)
      throw new Error('Native mutation Windows job observation is malformed.');
  }
}

function assertMutationProcessResult(value: unknown): asserts value is MutationProcessResult {
  if (
    !isObject(value) ||
    !exactKeys(value, ['exitCode', 'signal', 'spawnError', 'timedOut', 'processCustody', 'output_capture']) ||
    !(value.exitCode === null || safeIntegerSchema.safeParse(value.exitCode).success) ||
    value.signal !== null ||
    !nullableStringSchema.safeParse(value.spawnError).success ||
    !z.boolean().safeParse(value.timedOut).success
  )
    throw new Error('Native mutation process result structure is malformed.');

  if (value.processCustody !== null) assertProcessCustody(value.processCustody);

  if (Object.hasOwn(value, 'output_capture')) {
    const capture = outputCaptureSchema.safeParse(value.output_capture);

    if (!capture.success) throw new Error('Native mutation process output capture is malformed.');

    if (
      capture.data.complete &&
      (!validCapturedOutput(capture.data.stdout) || !validCapturedOutput(capture.data.stderr))
    )
      throw new Error('Native mutation process output capture is malformed.');
  }
}

function assertNativeMutationProof(value: unknown): asserts value is NativeMutationPartitionProofV2 {
  const keys = [
    'schema',
    'validation_context',
    'binding',
    'qualification_scope',
    'full_qualification',
    'tests',
    'universe_sha256',
    'artifacts',
    'baseline',
    'batches',
    'mutants',
  ];

  const tests: unknown[] = isObject(value) && Array.isArray(value.tests) ? value.tests : [];

  if (
    !isObject(value) ||
    !exactKeys(value, keys) ||
    value.schema !== 'NativeMutationPartitionProof/v2' ||
    value.qualification_scope !== 'partition' ||
    value.full_qualification !== false ||
    !isSha256(value.universe_sha256) ||
    !Array.isArray(value.tests) ||
    tests.length < 1 ||
    !nonEmptyStringArraySchema.safeParse(tests).success ||
    new Set(tests).size !== tests.length ||
    !isObject(value.validation_context) ||
    !isObject(value.artifacts) ||
    !exactKeys(value.artifacts, ['generated_image', 'batch_plan', 'input_descriptor']) ||
    !isObject(value.baseline) ||
    !exactKeys(value.baseline, ['artifact', 'runner_receipt', 'launcher_receipt', 'cases']) ||
    !Array.isArray(value.baseline.cases) ||
    !Array.isArray(value.batches) ||
    !Array.isArray(value.mutants)
  )
    throw new Error('Persisted native mutation proof structure is malformed.');
  assertBinding(value.binding);
  assertArtifactRef(value.validation_context);

  const cases: unknown[] = value.baseline.cases;

  if (
    cases.some(
      (row) =>
        !isObject(row) ||
        !exactKeys(row, ['test_file', 'name', 'outcome']) ||
        !z.string().safeParse(row.test_file).success ||
        !z.string().safeParse(row.name).success ||
        (row.outcome !== 'passed' && row.outcome !== 'skipped'),
    )
  )
    throw new Error('Persisted native mutation baseline cases are malformed.');

  for (const ref of Object.values(value.artifacts)) assertArtifactRef(ref);

  for (const key of ['artifact', 'runner_receipt', 'launcher_receipt']) assertArtifactRef(value.baseline[key]);
  const batches: unknown[] = value.batches;

  for (const row of batches) {
    const index = isObject(row) ? safeIntegerSchema.safeParse(row.index) : undefined;

    if (!isObject(row) || !exactKeys(row, ['index', 'artifact']) || !index?.success || index.data < 0)
      throw new Error('Persisted native mutation batch references are malformed.');
    assertArtifactRef(row.artifact);
  }

  const mutants: unknown[] = value.mutants;

  for (const row of mutants) {
    if (
      !isObject(row) ||
      !exactKeys(row, ['identity', 'local_id', 'outcome', 'runner_receipt', 'launcher_receipt']) ||
      !isSha256(row.identity) ||
      !isNonEmptyString(row.local_id) ||
      row.outcome !== 'assertion-confirmed-killed'
    )
      throw new Error('Persisted native mutation mutant rows are malformed.');
    assertArtifactRef(row.runner_receipt);
    assertArtifactRef(row.launcher_receipt);
  }
}

function assertReport(value: unknown): asserts value is CandidateNativeMutationReport {
  const keys = [
    'schema',
    'producer_kind',
    'qualification_scope',
    'full_qualification',
    'status',
    'binding',
    'tests',
    'required_effective_score',
    'effective_score',
    'mutants',
    'killed',
    'non_killed',
    'unknown_mutants',
    'native_partition_proof',
  ];

  const tests: unknown[] = isObject(value) && Array.isArray(value.tests) ? value.tests : [];

  if (
    !isObject(value) ||
    !exactKeys(value, keys) ||
    value.schema !== 'CandidateNativeMutationReport/v1' ||
    value.producer_kind !== 'native-instrumenter-batches/v1' ||
    value.qualification_scope !== 'partition' ||
    value.full_qualification !== false ||
    value.status !== 'pilot-pass' ||
    value.required_effective_score !== 1 ||
    value.effective_score !== 1 ||
    !Number.isSafeInteger(value.mutants) ||
    Number(value.mutants) < 1 ||
    value.killed !== value.mutants ||
    !Array.isArray(value.non_killed) ||
    value.non_killed.length !== 0 ||
    !Array.isArray(value.unknown_mutants) ||
    value.unknown_mutants.length !== 0 ||
    !Array.isArray(value.tests) ||
    tests.length < 1 ||
    !nonEmptyStringArraySchema.safeParse(tests).success ||
    new Set(tests).size !== tests.length
  )
    throw new Error('Candidate report is not an exact native partition pilot report.');
  assertBinding(value.binding);
  assertArtifactRef(value.native_partition_proof);
}

function assertRefClosure(
  proof: NativeMutationPartitionProofV2,
  contextRef: NativeMutationArtifactRef,
  reportRef: NativeMutationArtifactRef,
): NativeMutationArtifactRef[] {
  const refs: NativeMutationArtifactRef[] = [
    reportRef,
    contextRef,
    proof.artifacts.generated_image,
    proof.artifacts.batch_plan,
    proof.artifacts.input_descriptor,
    proof.baseline.artifact,
    proof.baseline.runner_receipt,
    proof.baseline.launcher_receipt,
    ...proof.batches.map((row) => row.artifact),
    ...proof.mutants.flatMap((row) => [row.runner_receipt, row.launcher_receipt]),
  ];

  const files = new Set<string>();

  for (const ref of refs) {
    assertArtifactRef(ref);

    if (files.has(ref.file)) throw new Error('Native mutation proof artifact reference is duplicated.');
    files.add(ref.file);
  }

  return refs;
}

function assertDescriptor(
  descriptor: JsonObject,
  proof: NativeMutationPartitionProofV2,
  context: NativeMutationValidationContext,
  partition: MutationPartition,
): asserts descriptor is JsonObject & { test_inputs: InputDigest[]; tool_inputs: InputDigest[] } {
  const keys = [
    'schema',
    'partition',
    'partition_sources',
    'partition_source_inputs',
    'partition_source_fingerprint',
    'source_fingerprint',
    'tests',
    'test_selection',
    'test_inputs',
    'tool_inputs',
    'input_fingerprint',
    'test_fingerprint',
    'tool_fingerprint',
  ];

  if (
    !exactKeys(descriptor, keys) ||
    !isMutationInputDescriptorSchema(descriptor.schema) ||
    descriptor.partition !== partition.name ||
    !stringArray(descriptor.tests) ||
    !same(descriptor.tests, proof.tests) ||
    !same(descriptor.tests, partition.tests) ||
    !Array.isArray(descriptor.partition_sources) ||
    !stringArraySchema.safeParse(descriptor.partition_sources).success ||
    !Array.isArray(descriptor.test_inputs) ||
    !Array.isArray(descriptor.tool_inputs) ||
    !Array.isArray(descriptor.partition_source_inputs)
  )
    throw new Error('Native mutation input descriptor shape or partition selection is invalid.');
  assertDigestRows(descriptor.test_inputs, 'descriptor test input');
  assertDigestRows(descriptor.tool_inputs, 'descriptor tool input');
  assertDigestRows(descriptor.partition_source_inputs, 'descriptor partition Source input');
  const inputFingerprint = descriptor.input_fingerprint;
  const sourceFingerprint = descriptor.source_fingerprint;
  const testFingerprint = descriptor.test_fingerprint;
  const toolFingerprint = descriptor.tool_fingerprint;

  if (
    !isSha256(inputFingerprint) ||
    !isSha256(sourceFingerprint) ||
    !isSha256(testFingerprint) ||
    !isSha256(toolFingerprint)
  )
    throw new Error('Native mutation descriptor fingerprints are malformed.');
  const selectedDescriptor = { ...descriptor, test_inputs: descriptor.test_inputs };

  if (!descriptorHasValidSelection(selectedDescriptor))
    throw new Error('Native mutation input descriptor partition selection is invalid.');
  const selected = selectedDescriptor.test_selection.tests;
  // v3 captures the full current set; v4 captures the complete declared partition.
  // Both readers check exact executed selection and digests, without proving
  // current global inventory exhaustiveness; the returned proof stays local.

  if (new Set(selected).size !== selected.length || descriptor.tests.some((test) => !selected.includes(test)))
    throw new Error('Native mutation partition tests are outside the captured full test selection.');
  const testInputPaths = new Set(descriptor.test_inputs.map((row) => row.path));

  if (selected.some((test) => !testInputPaths.has(test)))
    throw new Error('Native mutation full test selection has no captured digest for a selected test.');

  if (!same(descriptor.partition_sources, [...mutationPartitionSources(partition)].sort()))
    throw new Error('Native mutation descriptor Source paths differ from the declared partition.');

  const sourceBinding = mutationPartitionSourceBinding(
    partition.name,
    descriptor.partition_sources,
    context.source_inputs,
  );

  if (
    !sourceBinding ||
    !same(sourceBinding.sourceInputs, descriptor.partition_source_inputs) ||
    sourceBinding.fingerprint !== descriptor.partition_source_fingerprint ||
    !same(sourceBinding.sourceInputs, proof.binding.partition_sources)
  )
    throw new Error('Native mutation partition Source digest rows do not close over captured global Source inputs.');

  for (const field of ['input_fingerprint', 'source_fingerprint', 'test_fingerprint', 'tool_fingerprint'] as const)
    if (descriptor[field] !== proof.binding[field])
      throw new Error(`Native mutation descriptor ${field} differs from its proof binding.`);

  if (
    testSelectionFingerprint(selectedDescriptor.test_selection, descriptor.test_inputs) !== testFingerprint ||
    sha256(canonicalJsonText(descriptor.tool_inputs)) !== toolFingerprint ||
    sha256(canonicalJsonText(context.source_inputs)) !== sourceFingerprint ||
    qualityFingerprint({
      source_fingerprint: sourceFingerprint,
      test_fingerprint: testFingerprint,
      tool_fingerprint: toolFingerprint,
    }) !== inputFingerprint
  )
    throw new Error('Native mutation descriptor fingerprints do not match captured digest rows.');

  if (!same(context.binding, proof.binding) || context.binding.partition !== partition.name)
    throw new Error('Native mutation context binding differs from the expected partition.');
}

function expectedRunnerNames(partition: string, id: string | null) {
  const key = id === null ? 'dry-run' : sha256(id);
  const base = `${partition}-${key}`;

  return {
    junit: `${base}.xml`,
    receipt: `${base}.receipt.json`,
    stdout: `${base}.stdout.log`,
    stderr: `${base}.stderr.log`,
    body: `${base}.body.jsonl`,
  };
}

/** Read and join a persisted native partition closure. This is offline evidence validation only. */
export async function readNativeMutationPartitionProof(input: {
  packageRoot: string;
  artifactDirectory: string;
  report: unknown;
  expectedPartition: MutationPartition;
}): Promise<NativeMutationPartitionRead> {
  assertReport(input.report);
  const report = input.report;

  if (report.binding.partition !== input.expectedPartition.name || !same(report.tests, input.expectedPartition.tests))
    throw new Error('Candidate report does not bind the selected declared partition.');
  let retainedBudget = 0;

  const reserveBytes = (bytes: number) => {
    if (!Number.isSafeInteger(bytes) || bytes < 0 || retainedBudget + bytes > readerAggregateByteLimit)
      throw new Error(
        `GAP: Native mutation evidence exceeds the ${readerAggregateByteLimit}-byte aggregate reader budget.`,
      );
    retainedBudget += bytes;
  };

  const readRef = async (ref: NativeMutationArtifactRef) => {
    const candidate: unknown = ref;
    assertArtifactRef(candidate);
    reserveBytes(candidate.bytes);
    const bytes = await readBoundedMutationArtifact(input.artifactDirectory, candidate.file, mutationArtifactByteLimit);

    if (bytes.length !== candidate.bytes || sha256(bytes) !== candidate.sha256)
      throw new Error(`Native mutation artifact ${candidate.file} differs from its recorded size or digest.`);

    return bytes;
  };

  const reportProofBytes = await readRef(report.native_partition_proof);
  const proofValue = parseJson(reportProofBytes, 'partition proof');

  if (proofValue.schema === 'NativeMutationPartitionProof/v1')
    throw new Error('Historical NativeMutationPartitionProof/v1 is not accepted by the v2 reader.');
  const proofCandidate: unknown = proofValue;
  assertNativeMutationProof(proofCandidate);
  const proof = proofCandidate;
  const contextRef = proof.validation_context;
  const refs = assertRefClosure(proof, contextRef, report.native_partition_proof);
  const blobs = new Map<string, Buffer>();
  blobs.set(report.native_partition_proof.file, reportProofBytes);

  for (const ref of refs) if (!blobs.has(ref.file)) blobs.set(ref.file, await readRef(ref));

  const json = (ref: NativeMutationArtifactRef, label: string) => {
    const bytes = blobs.get(ref.file);

    if (bytes === undefined) throw new Error(`Native mutation ${label} artifact was not retained.`);

    return parseJson(bytes, label);
  };

  const contextValue = json(contextRef, 'validation context');
  const invocationExecutable = absolutePathSchema.safeParse(contextValue.invocation_executable);
  const hookFiles = stringArraySchema.safeParse(contextValue.hook_files);

  if (
    contextValue.schema !== 'NativeMutationValidationContext/v1' ||
    !exactKeys(contextValue, [
      'schema',
      'binding',
      'invocation_executable',
      'parent_identity_before',
      'parent_identity_after',
      'hook_files',
      'source_inputs',
    ]) ||
    !invocationExecutable.success ||
    !hookFiles.success ||
    !Array.isArray(contextValue.source_inputs)
  )
    throw new Error('Native mutation validation context shape or captured invocation path is invalid.');
  assertBinding(contextValue.binding);
  assertExecutionIdentity(contextValue.parent_identity_before);
  assertExecutionIdentity(contextValue.parent_identity_after);
  assertDigestRows(contextValue.source_inputs, 'context Source input');

  if (
    executionIdentityDigest(contextValue.parent_identity_before) !==
    executionIdentityDigest(contextValue.parent_identity_after)
  )
    throw new Error('Native mutation validation context parent identity bracket is invalid.');

  const context: NativeMutationValidationContext = {
    schema: 'NativeMutationValidationContext/v1',
    binding: contextValue.binding,
    invocation_executable: invocationExecutable.data,
    parent_identity_before: contextValue.parent_identity_before,
    parent_identity_after: contextValue.parent_identity_after,
    hook_files: hookFiles.data,
    source_inputs: contextValue.source_inputs,
  };

  if (
    proof.qualification_scope !== 'partition' ||
    proof.full_qualification !== false ||
    !same(proof.binding, report.binding) ||
    !same(proof.tests, report.tests) ||
    proof.binding.partition !== input.expectedPartition.name
  )
    throw new Error('Native mutation report, proof and expected partition disagree.');
  const descriptor = json(proof.artifacts.input_descriptor, 'input descriptor');
  assertDescriptor(descriptor, proof, context, input.expectedPartition);

  if (
    context.hook_files.some(
      (file) =>
        !isStringValue(file) ||
        file.includes('\\') ||
        file.startsWith('./') ||
        file.split('/').includes('..') ||
        !proof.tests.includes(file),
    ) ||
    new Set(context.hook_files).size !== context.hook_files.length
  )
    throw new Error('Native mutation context hook file set is invalid.');

  if (
    context.parent_identity_before.schema !== 'MutationExecutionIdentity/v2' ||
    !same(context.parent_identity_before.test_files, proof.tests) ||
    context.parent_identity_before.source_fingerprint !== proof.binding.source_fingerprint ||
    context.parent_identity_before.test_fingerprint !== proof.binding.test_fingerprint ||
    context.parent_identity_before.tool_fingerprint !== proof.binding.tool_fingerprint ||
    context.parent_identity_before.cwd !== path.resolve(input.artifactDirectory, 'stryker-tmp') ||
    context.parent_identity_before.package_root !== path.resolve(input.artifactDirectory, 'stryker-tmp') ||
    context.parent_identity_before.sandbox_root !== path.resolve(input.artifactDirectory, 'stryker-tmp') ||
    !Array.isArray(context.parent_identity_before.command) ||
    context.parent_identity_before.command.length !== 0
  )
    throw new Error(
      'Native mutation parent execution identity does not bind this captured partition and artifact layout.',
    );

  const generated = json(proof.artifacts.generated_image, 'generated image');
  const plan = json(proof.artifacts.batch_plan, 'batch plan');
  const selectedTests = proof.tests;

  const testContextFor = (junitFile: string) =>
    mutationTestContextBinding(path.join(input.artifactDirectory, junitFile), descriptor.tool_inputs);

  const processResult = (ref: NativeMutationArtifactRef, label: string): MutationProcessResult => {
    const value = json(ref, label);

    try {
      assertMutationProcessResult(value);
    } catch {
      throw new Error(`Native mutation ${label} structure is malformed.`);
    }

    return value;
  };

  const readBytes = async (file: string, expectedBytes: number): Promise<Buffer> => {
    reserveBytes(expectedBytes);
    const bytes = await readBoundedMutationArtifact(input.artifactDirectory, file, 4 * 1024 * 1024, true);

    if (bytes.length !== expectedBytes)
      throw new Error(`Native mutation artifact ${file} differs from its captured byte count.`);

    return bytes;
  };

  const usedNames = new Set(refs.map((ref) => ref.file));

  const claimName = (name: string) => {
    if (usedNames.has(name)) throw new Error('Native mutation evidence roles share an artifact name.');
    usedNames.add(name);
  };

  const casesFrom = async (
    runnerRef: NativeMutationArtifactRef,
    launcherRef: NativeMutationArtifactRef,
    id: string | null,
  ) => {
    const names = expectedRunnerNames(input.expectedPartition.name, id);

    for (const name of [names.junit, names.stdout, names.stderr, names.body]) claimName(name);
    const receiptValue = json(runnerRef, 'runner receipt');
    const launcher = processResult(launcherRef, 'launcher receipt');

    const command = buildMutationTestCommand(
      context.invocation_executable,
      selectedTests,
      path.join(input.artifactDirectory, names.junit),
    );

    const expectedIdentity = executionIdentityForInvocation(context.parent_identity_before, command, selectedTests);

    if (
      !mutationReceiptMatches(receiptValue, {
        runId: proof.binding.run_id,
        partition: proof.binding.partition,
        mutantId: id,
        tests: selectedTests,
        bodyEventsFile: names.body,
        inputs: {
          source_fingerprint: proof.binding.source_fingerprint,
          test_fingerprint: proof.binding.test_fingerprint,
          tool_fingerprint: proof.binding.tool_fingerprint,
        },
        fingerprint: proof.binding.input_fingerprint,
        junitFile: names.junit,
        stdoutFile: names.stdout,
        stderrFile: names.stderr,
        command,
        sandboxRoot: path.join(input.artifactDirectory, 'stryker-tmp'),
        executionIdentity: expectedIdentity,
        testContext: testContextFor(names.junit),
      })
    )
      throw new Error('Native mutation runner receipt does not match the descriptor-derived invocation.');
    const receipt: MutationEvidenceReceipt = receiptValue;

    if (
      launcher.timedOut !== false ||
      launcher.signal !== null ||
      launcher.spawnError !== null ||
      launcher.exitCode !== (id === null ? 0 : 1) ||
      launcher.output_capture?.complete !== true ||
      !validCapturedOutput(launcher.output_capture.stdout) ||
      !validCapturedOutput(launcher.output_capture.stderr) ||
      launcher.processCustody?.scope !== 'owned-process-group' ||
      launcher.processCustody.terminationObserved !== true ||
      launcher.processCustody.processGroupTerminationObserved !== true
    )
      throw new Error('Native mutation launcher receipt does not prove a closed expected process outcome.');
    const junitBytes = await readBytes(names.junit, receipt.junit_bytes);

    if (junitBytes.length !== receipt.junit_bytes || sha256(junitBytes) !== receipt.junit_sha256)
      throw new Error('Native mutation JUnit bytes differ from their runner receipt.');
    const stdoutBytes = await readBytes(names.stdout, receipt.stdout_capture.bytes);
    const stderrBytes = await readBytes(names.stderr, receipt.stderr_capture.bytes);

    if (
      stdoutBytes.length !== receipt.stdout_capture.bytes ||
      sha256(stdoutBytes) !== receipt.stdout_capture.sha256 ||
      stderrBytes.length !== receipt.stderr_capture.bytes ||
      sha256(stderrBytes) !== receipt.stderr_capture.sha256
    )
      throw new Error('Native mutation runner stdout or stderr differs from its receipt.');
    const bodyBytes = await readBytes(names.body, Number(receipt.body_events_bytes));

    if (bodyBytes.length !== receipt.body_events_bytes || sha256(bodyBytes) !== receipt.body_events_sha256)
      throw new Error('Native mutation body events differ from their runner receipt.');
    const events = parseMutationBodyEvents(bodyBytes, selectedTests);
    const activation = nativeMutationActivationHitCount(events, id, true);
    const observedCases: MutationJUnitCase[] = [];

    const outcome = junitOutcome(
      fatalDecoder.decode(junitBytes),
      selectedTests,
      context.hook_files,
      events,
      (row) => observedCases.push(row),
      id !== null,
    );

    const expectedOutcome = id === null ? 'passed' : 'killed';

    if (
      outcome.outcome !== expectedOutcome ||
      (id === null ? activation !== undefined : !Number.isSafeInteger(activation) || Number(activation) < 1)
    )
      throw new Error('Native mutation runner body and JUnit evidence do not prove the claimed outcome.');

    if (id !== null && (launcher.exitCode !== 1 || receipt.exit_code !== 1))
      throw new Error('Native mutation killed result has an incorrect exit code.');

    if (id === null && (launcher.exitCode !== 0 || receipt.exit_code !== 0))
      throw new Error('Native mutation baseline has an incorrect exit code.');
    const launcherKey = id === null ? 'dry-run' : sha256(id);
    claimName(`launcher-${launcherKey}.stdout.log`);
    claimName(`launcher-${launcherKey}.stderr.log`);
    const launcherStdout = await readBytes(`launcher-${launcherKey}.stdout.log`, launcher.output_capture.stdout.bytes);
    const launcherStderr = await readBytes(`launcher-${launcherKey}.stderr.log`, launcher.output_capture.stderr.bytes);

    if (
      launcher.output_capture.stdout.bytes !== launcherStdout.length ||
      launcher.output_capture.stdout.sha256 !== sha256(launcherStdout) ||
      launcher.output_capture.stderr.bytes !== launcherStderr.length ||
      launcher.output_capture.stderr.sha256 !== sha256(launcherStderr)
    )
      throw new Error('Native mutation launcher output bytes differ from its captured process result.');

    return { cases: observedCases, activation: id === null ? 0 : Number(activation), launcher };
  };

  const baselineValue = json(proof.baseline.artifact, 'baseline result');

  if (
    baselineValue.status !== 'passed' ||
    !Array.isArray(baselineValue.cases) ||
    !same(baselineValue.cases, proof.baseline.cases)
  )
    throw new Error('Native mutation persisted baseline result differs from its proof census.');
  const baselineRun = await casesFrom(proof.baseline.runner_receipt, proof.baseline.launcher_receipt, null);
  const baselineNative = baselineValue.native_receipt;
  const baselineNativeLauncher = isObject(baselineNative) ? baselineNative.launcher : undefined;

  if (
    !isObject(baselineNative) ||
    !isObject(baselineNativeLauncher) ||
    !isObject(baselineNativeLauncher.result) ||
    !same(baselineNative.artifact, proof.baseline.runner_receipt) ||
    !same(baselineNativeLauncher.artifact, proof.baseline.launcher_receipt) ||
    !same(baselineNative.binding, proof.binding) ||
    !same(baselineNative.tests, proof.tests) ||
    baselineNative.active_mutant_id !== null ||
    baselineNative.activation_hit_count !== 0 ||
    !same(baselineRun.cases, proof.baseline.cases)
  )
    throw new Error('Native mutation baseline persisted receipt or census is inconsistent.');

  const batchValues: Array<{ artifact: NativeMutationArtifactRef; value: NativeMutationBatchResult }> =
    proof.batches.map((row) => {
      const value = json(row.artifact, 'batch result');

      if (
        value.schema !== 'MutationBatchPilotResult/v2' ||
        !Array.isArray(value.results) ||
        !isNumberValue(value.index) ||
        !Number.isSafeInteger(value.index) ||
        !isNumberValue(value.elapsed_ms) ||
        !Number.isFinite(value.elapsed_ms) ||
        value.elapsed_ms < 0 ||
        !isBooleanValue(value.complete) ||
        !isBooleanValue(value.interrupted) ||
        !isBooleanValue(value.budget_exhausted) ||
        !(
          value.resource_blocked === null ||
          (isObject(value.resource_blocked) &&
            isStringValue(value.resource_blocked.observed_path) &&
            (value.resource_blocked.available_bytes === null || isStringValue(value.resource_blocked.available_bytes)))
        ) ||
        !isSha256(value.universe_sha256)
      )
        throw new Error('Native mutation batch result structure is malformed.');
      assertBinding(value.binding);

      const results = value.results.map((result: unknown): NativeMutationBatchResult['results'][number] => {
        if (
          !isObject(result) ||
          !exactKeys(result, ['identity', 'local_id', 'status']) ||
          !isSha256(result.identity) ||
          !isStringValue(result.local_id) ||
          (result.status !== 'killed' && result.status !== 'survived' && result.status !== 'unknown')
        )
          throw new Error('Native mutation batch result structure is malformed.');

        return { identity: result.identity, local_id: result.local_id, status: result.status };
      });

      let resource: NativeMutationBatchResult['resource_blocked'];

      if (value.resource_blocked === null) resource = null;
      else {
        const blocked = value.resource_blocked;

        if (!isObject(blocked) || !exactKeys(blocked, ['observed_path', 'available_bytes']))
          throw new Error('Native mutation batch resource block is malformed.');

        const observedPath = z.string().safeParse(blocked.observed_path);
        const availableBytes = nullableStringSchema.safeParse(blocked.available_bytes);

        if (!observedPath.success || !availableBytes.success)
          throw new Error('Native mutation batch resource block is malformed.');

        resource = { observed_path: observedPath.data, available_bytes: availableBytes.data };
      }

      const typedValue: NativeMutationBatchResult = {
        schema: 'MutationBatchPilotResult/v2',
        binding: value.binding,
        universe_sha256: value.universe_sha256,
        index: value.index,
        elapsed_ms: value.elapsed_ms,
        complete: value.complete,
        interrupted: value.interrupted,
        budget_exhausted: value.budget_exhausted,
        resource_blocked: resource,
        results,
      };

      return { artifact: row.artifact, value: typedValue };
    });

  const receiptMap = new Map<string, NativeMutationReceiptReference>();

  for (const mutant of proof.mutants) {
    const runner = await casesFrom(mutant.runner_receipt, mutant.launcher_receipt, mutant.local_id);
    receiptMap.set(mutant.local_id, {
      artifact: mutant.runner_receipt,
      launcher: {
        artifact: mutant.launcher_receipt,
        result: runner.launcher,
      },
      binding: proof.binding,
      tests: [...proof.tests],
      active_mutant_id: mutant.local_id,
      activation_hit_count: runner.activation,
    });
  }

  const evidence: NativeMutationProofEvidence = {
    tests: proof.tests,
    artifacts: proof.artifacts,
    baseline: {
      status: 'passed',
      cases: baselineRun.cases,
      artifact: proof.baseline.artifact,
      native_receipt: {
        artifact: proof.baseline.runner_receipt,
        launcher: {
          artifact: proof.baseline.launcher_receipt,
          result: baselineRun.launcher,
        },
        binding: proof.binding,
        tests: [...proof.tests],
        active_mutant_id: null,
        activation_hit_count: 0,
      },
    },
    batches: batchValues,
    receipts: receiptMap,
  };

  if (!same(baselineNativeLauncher.result, baselineRun.launcher))
    throw new Error('Native mutation baseline inline launcher result differs from its persisted launcher artifact.');

  const canonical = validateNativeMutationPartitionProof(
    input.packageRoot,
    proof.binding,
    generated.universe,
    plan,
    evidence,
  );

  const { schema: _proofSchema, validation_context: _context, ...persistedProjection } = proof;
  const { schema: _canonicalSchema, ...canonicalProjection } = canonical;

  if (!same(persistedProjection, canonicalProjection))
    throw new Error('Persisted native mutation proof differs from the canonical exhaustive semantic join.');

  if (report.mutants !== canonical.mutants.length || report.killed !== canonical.mutants.length)
    throw new Error('Candidate report counts differ from the complete canonical proof.');

  return { report, proof: canonical, validation_context: contextRef, descriptor, context };
}
