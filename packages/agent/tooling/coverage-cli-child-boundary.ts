import assert from 'node:assert/strict';
import type { SpawnSyncReturns } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { ValidateFunction } from 'ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { sha256 } from './bun-coverage-evidence.ts';
import type { CanonicalJsonObject, CanonicalJsonValue } from '../src/contracts/canonical-json-core.ts';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import proofSchema from '../schemas/coverage-cli-child-proof.v1.schema.json' with { type: 'json' };

/**
 * Typed boundary for the CLI child proof reads in tooling/coverage-cli-child.ts.
 *
 * Expand-contract migration of the legacy proofRecord guard: every tier below
 * mirrors exactly the field types the legacy readers established (typeof
 * checks, digest/output-reference gates, deepEqual comparisons against typed
 * expectations), so acceptance and rejection decisions are unchanged; only the
 * rejection point moves to the parse. Positions the legacy readers left
 * unchecked stay unconstrained in the schema and index-signature in the mirror,
 * and the semantic checks the code keeps (safe-integer bounds, regexes, base64
 * round-trips, key-set and deepEqual comparisons) remain code checks.
 *
 * Field-shaped tiers are assertion functions (the crap-gate-boundary pattern):
 * callers narrow the parsed value in place instead of rebinding it.
 */

/** Digest reference tier of a proof file, mirroring referencedBytes' record gate plus its path/sha256 equality checks. */
export type CliProofReference = { readonly path: string; readonly sha256: string };

/** Output-reference tier of a proof file: the digest reference plus the byte count readers compare against file size. */
type CliOutputProof = { readonly path: string; readonly sha256: string; readonly bytes: number };

/**
 * Observation tier of one focused CLI child. id was typeof-checked by the
 * reader; launch/receipt/terminal passed referencedBytes' record gate and its
 * path/sha256 equality checks; stdout/stderr additionally had their bytes
 * compared against the captured file length. subject_role, pids, exit_code,
 * signal and the remaining flags were equality-only and stay unconstrained.
 */
interface CliChildObservationProof {
  readonly id: string;
  readonly launch: CliProofReference;
  readonly receipt: CliProofReference;
  readonly terminal: CliProofReference;
  readonly stdout: CliOutputProof;
  readonly stderr: CliOutputProof;
  readonly [key: string]: CanonicalJsonValue;
}

/**
 * Receipt tier. argv/exec_argv were deepEqual-compared against string arrays
 * and feed assertCliProcessArguments; coverage keys were deepEqual-compared
 * against the instrumented source set. Every other receipt field was
 * equality-checked against fixed manifest/launch values and stays
 * unconstrained.
 */
interface CliChildReceiptProof {
  readonly argv: string[];
  readonly exec_argv: string[];
  readonly coverage: Record<string, CanonicalJsonValue>;
  readonly [key: string]: CanonicalJsonValue;
}

/**
 * Launch gate tier of one focused CLI child. schema was pinned by equality at
 * the reader, subject_role and id were typeof-checked by the reader, entry
 * passed the record gate and a deepEqual against the captured entry digest,
 * original_encoding/capture_encoding were pinned to their fixed literals, and
 * environment_sha256/native_options were established as string/record by the
 * reader (B-E16f extended the tier in place with those four gates). The
 * remaining launch fields (run_id, executable, fingerprints, argv, cwd,
 * budget/deadline) were equality/semantic-checked by the code against manifest
 * and context values and stay unconstrained here.
 */
interface CliChildLaunchProof {
  readonly schema: 'VidaBunCoverageCliLaunch/v1';
  readonly subject_role: string;
  readonly id: string;
  readonly entry: CliProofReference;
  readonly original_encoding: 'utf8';
  readonly capture_encoding: 'buffer';
  readonly environment_sha256: string;
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- legacy mirror (B-E16f): the readers deep-compare the native options against fixed expectations; the tier establishes record-ness only, exactly as the pre-boundary type did.
  readonly native_options: Record<string, unknown>;
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- legacy unchecked positions: readers consume these members only through String coercion, deepEqual, typeof or safe-integer checks, mirroring the pre-boundary Record<string, unknown> gate exactly.
  readonly [key: string]: unknown;
}

/**
 * Prepared-binding tier mirroring isCliPreparedBinding field for field: string
 * id, string argv array, record inputs, optional array issue_targets, digest
 * launch/receipt/terminal, output-reference stdout, optional record
 * prepared_output.
 */
export interface CliPreparedBindingProof {
  readonly id: string;
  readonly argv: readonly string[];
  readonly inputs: readonly CanonicalJsonObject[];
  readonly issue_targets?: readonly CanonicalJsonValue[];
  readonly launch: CliProofReference;
  readonly receipt: CliProofReference;
  readonly terminal: CliProofReference;
  readonly stdout: CliOutputProof;
  readonly prepared_output?: CanonicalJsonObject;
}

/** Ready-wave action request tier; the reader typeof-checked action_id as string. */
interface CliPreparedActionRequestProof {
  readonly action_id: string;
}

/** Intake record tier; scope_path and acceptance_path were string-checked by resolved/selectedPath before use. */
interface CliIntakeProof {
  readonly scope_path: string;
  readonly acceptance_path: string;
}

/** Scope record tier; implementation_paths elements were string-checked by resolved/selectedPath (the reader pins length to one). */
interface CliScopeProof {
  readonly implementation_paths: readonly string[];
}

/** Input payload tier; the reader typeof-checked id, path, sha256 and the base64 bytes string. */
interface CliInputPayloadProof {
  readonly id: string;
  readonly path: string;
  readonly sha256: string;
  readonly bytes: string;
}

/**
 * Input stream tier. payload_ids was asserted to be an array; the reader
 * iterated it and compared it with deepEqual. The stream's other fields
 * (id, fd, role, read_method, complete, path, identity, bytes, sha256) were
 * equality- or semantic-checked by the code and stay unconstrained.
 */
export interface CliInputStreamProof {
  readonly payload_ids: CanonicalJsonValue[];
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- legacy unchecked positions: readers consume these members only through String coercion or deepEqual against fixed strings, mirroring the pre-boundary Record<string, unknown> gate exactly.
  readonly [key: string]: unknown;
}

/**
 * Parent-input row tier. path was typeof-checked by rolePath; role, realpath,
 * identity, bytes and sha256 were compared by the code (String coercion,
 * deepEqual, Number.isSafeInteger) and stay unconstrained. The index
 * signature keeps rows assignable to the Record<string, unknown> validators
 * that consume them.
 */
interface CliParentInputRowProof {
  readonly path: string;
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- legacy unchecked positions: readers consume these members only through String coercion, deepEqual or safe-integer checks, mirroring the pre-boundary Record<string, unknown> gate exactly.
  readonly [key: string]: unknown;
}

/**
 * Command-result tier for the two help readers. schema/status were pinned by
 * equality at both sites; commands was array-checked with every entry
 * typeof-checked at the bin/vida-agent.ts site; command/syntax/options were
 * read only at the bin/run.ts run-help site against fixed expectations. Each
 * optional field is absent at the other site, so only schema/status are
 * required.
 */
interface CliCommandResultProof {
  readonly schema: 'VidaAgentCommandResult/v1';
  readonly status: 'help';
  readonly commands?: readonly string[];
  readonly command?: string;
  readonly syntax?: string;
  readonly options?: CanonicalJsonObject;
}

/** Named carrier for the per-source Istanbul counter map returned by cliCoverageChildMaps. */
export type CliChildCoverageCounters = Record<string, CanonicalJsonValue>;

interface CoverageCliChildBoundaryValidators {
  readonly observation: ValidateFunction<CliChildObservationProof>;
  readonly receipt: ValidateFunction<CliChildReceiptProof>;
  readonly launch: ValidateFunction<CliChildLaunchProof>;
  readonly preparedBinding: ValidateFunction<CliPreparedBindingProof>;
  readonly preparedActionRequest: ValidateFunction<CliPreparedActionRequestProof>;
  readonly intake: ValidateFunction<CliIntakeProof>;
  readonly scope: ValidateFunction<CliScopeProof>;
  readonly inputPayload: ValidateFunction<CliInputPayloadProof>;
  readonly inputStream: ValidateFunction<CliInputStreamProof>;
  readonly parentInputRow: ValidateFunction<CliParentInputRowProof>;
  readonly commandResult: ValidateFunction<CliCommandResultProof>;
}

let validators: CoverageCliChildBoundaryValidators | undefined;

function compileValidators(): CoverageCliChildBoundaryValidators {
  if (validators !== undefined) return validators;
  const ajv = new Ajv2020({ strict: true, allErrors: true, ownProperties: true });
  validators = Object.freeze({
    observation: ajv.compile<CliChildObservationProof>(proofSchema.$defs.child_observation),
    receipt: ajv.compile<CliChildReceiptProof>(proofSchema.$defs.child_receipt),
    launch: ajv.compile<CliChildLaunchProof>(proofSchema.$defs.child_launch),
    preparedBinding: ajv.compile<CliPreparedBindingProof>(proofSchema.$defs.prepared_binding),
    preparedActionRequest: ajv.compile<CliPreparedActionRequestProof>(proofSchema.$defs.prepared_action_request),
    intake: ajv.compile<CliIntakeProof>(proofSchema.$defs.intake_record),
    scope: ajv.compile<CliScopeProof>(proofSchema.$defs.scope_record),
    inputPayload: ajv.compile<CliInputPayloadProof>(proofSchema.$defs.input_payload),
    inputStream: ajv.compile<CliInputStreamProof>(proofSchema.$defs.input_stream),
    parentInputRow: ajv.compile<CliParentInputRowProof>(proofSchema.$defs.parent_input_row),
    commandResult: ajv.compile<CliCommandResultProof>(proofSchema.$defs.command_result),
  });

  return validators;
}

/**
 * Legacy proofRecord gate verbatim: the record check with the same fixed
 * message. Sites whose readers validated nothing beyond record-ness use this;
 * field-shaped readers use the tiers below.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters, anti-slop/no-unsafe-dictionary-type -- the legacy record gate is inherently open-ended: callers read record members through the index signature, exactly as the pre-boundary proofRecord readers did; field-shaped readers use the schema tiers below.
export function parseCliProofRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) assert.fail('CLI coverage proof must be an object.');

  return value;
}

/** Focused CLI child observation tier. */
export function parseCliChildObservation(value: unknown): asserts value is CliChildObservationProof {
  const { observation } = compileValidators();

  if (!observation(value)) throw new Error('CLI child observation is malformed.');
}

/** CLI child receipt tier. */
export function parseCliChildReceipt(value: unknown): asserts value is CliChildReceiptProof {
  const { receipt } = compileValidators();

  if (!receipt(value)) throw new Error('CLI child receipt is malformed.');
}

/**
 * CLI child launch gate tier. Establishes the launch schema pin, subject_role
 * and id string types, the entry digest shape, the original_encoding and
 * capture_encoding literal pins and the environment_sha256 string and
 * native_options record shapes the leading checkedLaunch gate asserted (B-E16f
 * extended this tier in place); the reader's semantic/context checks (id
 * pattern, safe-integer pid, manifest equalities, subject binding, entry
 * deepEqual, argv validation) run after this parse in legacy order, and the
 * legacy field asserts stay verbatim in place behind the tier.
 */
export function parseCliChildLaunch(value: unknown): asserts value is CliChildLaunchProof {
  const { launch } = compileValidators();

  if (!launch(value)) throw new Error('CLI child launch is malformed.');
}

/** Prepared binding tier; mirrors the established isCliPreparedBinding contract. */
export function parseCliPreparedBinding(value: unknown): asserts value is CliPreparedBindingProof {
  const { preparedBinding } = compileValidators();

  if (!preparedBinding(value)) throw new Error('Prepared CLI binding is malformed.');
}

/** Ready-wave action request tier. */
export function parseCliPreparedActionRequest(value: unknown): asserts value is CliPreparedActionRequestProof {
  const { preparedActionRequest } = compileValidators();

  if (!preparedActionRequest(value)) throw new Error('Prepared CLI ready-wave action request is malformed.');
}

/** Prepared intake record tier. */
export function parseCliIntakeRecord(value: unknown): asserts value is CliIntakeProof {
  const { intake } = compileValidators();

  if (!intake(value)) throw new Error('Prepared CLI intake record is malformed.');
}

/** Prepared scope record tier; the length-of-one check stays in the reader. */
export function parseCliScopeRecord(value: unknown): asserts value is CliScopeProof {
  const { scope } = compileValidators();

  if (!scope(value)) throw new Error('Prepared CLI scope record is malformed.');
}

/** Prepared input payload tier; the regex, base64 round-trip and hash checks stay in the reader. */
export function parseCliInputPayload(value: unknown): asserts value is CliInputPayloadProof {
  const { inputPayload } = compileValidators();

  if (!inputPayload(value)) throw new Error('Prepared CLI input payload is malformed.');
}

/** Prepared input stream tier; the remaining field checks stay in the reader. */
export function parseCliInputStream(value: unknown): asserts value is CliInputStreamProof {
  const { inputStream } = compileValidators();

  if (!inputStream(value)) throw new Error('Prepared CLI input stream is malformed.');
}

/** Prepared parent-input row tier; the identity and byte checks stay in the reader. */
export function parseCliParentInputRow(value: unknown): asserts value is CliParentInputRowProof {
  const { parentInputRow } = compileValidators();

  if (!parentInputRow(value)) throw new Error('Prepared CLI input row is malformed.');
}

/** Help command-result tier; the fixed-value comparisons stay in the reader. */
export function parseCliCommandResult(value: unknown): asserts value is CliCommandResultProof {
  const { commandResult } = compileValidators();

  if (!commandResult(value)) throw new Error('CLI command result is malformed.');
}

/**
 * String-array predicate migrated verbatim from the residual guard cluster
 * in tooling/coverage-cli-child.ts (B-E16): an array whose every entry is a
 * string. Pure predicate, no message; the launch and prepared-binding
 * composition keeps its legacy order and consumes this gate (B-E16c).
 */
export function isStringArray(value: unknown): value is string[] {
  // oxlint-disable-next-line anti-slop/no-unknown-parameters, anti-slop/no-runtime-typeof -- the legacy string-array gate is inherently open-ended: callers pass unparsed argv arrays and this gate establishes the string contract for every entry before use.
  return Array.isArray(value) && value.every((entry: unknown) => typeof entry === 'string');
}

/**
 * Non-empty string-array predicate migrated verbatim from the residual
 * help-branch assert in cliCoverageChildMaps in
 * tooling/coverage-cli-child.ts (B-E17o): an array whose length is greater
 * than zero and whose every entry is a string. Pure predicate, no message;
 * the help-branch consumer keeps its messageless assert.ok position and
 * default rejection message, and parseCliCommandResult stays after the gate
 * per the B-E7 ordering fix.
 */
export function isNonEmptyStringArray(value: unknown): value is string[] {
  // oxlint-disable-next-line anti-slop/no-unknown-parameters, anti-slop/no-runtime-typeof -- the legacy help-commands gate is inherently open-ended: callers pass the unparsed commands member and this gate establishes the non-empty string-array contract before use.
  return Array.isArray(value) && value.length > 0 && value.every((entry: unknown) => typeof entry === 'string');
}

/**
 * Checked string-array validator for spawn argv values, migrated verbatim
 * from the residual guard cluster in tooling/coverage-cli-child.ts (B-E16):
 * throws the legacy fixed messages in legacy order (non-array first, then
 * non-string entries) and returns a fresh copy of the entries.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the spawn argv arrives unparsed from launch and prepared-binding records; the legacy fixed-message gate validates before the copy.
export function checkedStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error('CLI spawn argv must be an array.');
  const result: string[] = [];

  for (const entry of value) {
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- the per-entry typeof check is part of the legacy string-array gate: every argv entry must be a string before the copy.
    if (typeof entry !== 'string') throw new Error('CLI spawn argv entries must be strings.');
    result.push(entry);
  }

  return result;
}

/**
 * Digest-reference predicate migrated verbatim from the residual guard
 * cluster in tooling/coverage-cli-child.ts (B-E16b): a record whose path and
 * sha256 members are both strings. Pure predicate, no message; the launch,
 * prepared-binding and work-item composition keeps its legacy order and
 * consumes this gate (B-E16c).
 */
export function isDigest(value: unknown): value is CliProofReference {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- the legacy digest gate is inherently open-ended: callers pass unparsed proof members and this gate establishes the path/sha256 string contract before use.
  return isRecord(value) && typeof value.path === 'string' && typeof value.sha256 === 'string';
}

/**
 * Output-reference predicate migrated verbatim from the residual guard
 * cluster in tooling/coverage-cli-child.ts (B-E16b): a digest reference plus
 * a numeric bytes member through the legacy inherited-property check.
 * Pure predicate, no message; the prepared-binding composition keeps its
 * legacy order and consumes this gate (B-E16c).
 */
export function isOutputReference(value: unknown): value is CliOutputProof {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the output reference arrives unparsed from prepared-binding records; the legacy gate composes the digest gate with the inherited-property bytes check before use.
  return isDigest(value) && 'bytes' in value && typeof value.bytes === 'number';
}

/** Spawn seam callable shape, migrated verbatim from the residual guard cluster in tooling/coverage-cli-child.ts (B-E16d). */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- legacy mirror (B-E16d): the spawn seam callable shape declares its receiver and arguments as unparsed representation; the predicate gate below establishes the callable contract before use.
type SpawnSyncCallable = (this: unknown, ...args: unknown[]) => SpawnSyncReturns<string | Buffer>;

/**
 * Spawn-callable predicate migrated verbatim from the residual guard cluster
 * in tooling/coverage-cli-child.ts (B-E16d): a typeof-function check over the
 * spawn seam value. Pure predicate, no message; the foreign and native spawn
 * consumers keep their legacy fixed messages and order around this gate.
 */
export function isSpawnSyncCallable(value: unknown): value is SpawnSyncCallable {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the spawn seam arrives unparsed from the observer injection and the fixture observer; the legacy gate establishes the callable contract before use.
  return typeof value === 'function';
}

/**
 * Spawn-result predicate migrated verbatim from the residual guard cluster
 * in tooling/coverage-cli-child.ts (B-E16d): a record carrying the inherited
 * status and output members with an array output. Pure predicate, no message;
 * the foreign and native spawn consumers keep their legacy fixed messages
 * and order around this gate.
 */
export function isSpawnSyncResult(value: unknown): value is SpawnSyncReturns<string | Buffer> {
  return isRecord(value) && 'status' in value && 'output' in value && Array.isArray(value.output);
}

/**
 * Issue-target tier of the prepared-binding composite gate, migrated field
 * for field from the residual guard cluster in tooling/coverage-cli-child.ts
 * (B-E16c): the intake origin identity and the two target shapes exactly as
 * the legacy CliPreparedIssueTarget declared them. The composite gate
 * establishes record-ness for issue_targets only; the per-target semantics
 * stay in the reader.
 */
export type CliPreparedIssueTarget =
  | {
      role: 'intake';
      path: string;
      origin: {
        path: string;
        realpath: string;
        // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- legacy mirror (B-E16c): the readers pass the origin identity through as an unvalidated representation; the composite gate establishes record-ness only, exactly as the pre-boundary type did.
        identity: Record<string, unknown>;
        bytes: number;
        sha256: string;
      };
    }
  | { role: 'runtime-config' | 'runtime-initialization' | 'selected-source'; path: string };

/**
 * Prepared-binding composite contract target, migrated field for field from
 * the residual guard cluster in tooling/coverage-cli-child.ts (B-E16c): the
 * full field set the legacy isCliPreparedBinding gate established. The
 * schema-backed prepared_binding tier above stays the reader's parse tier;
 * this composite target keeps the gate's narrowing contract exactly (mutable
 * arrays and the issue-target union included).
 */
export type CliPreparedBinding = {
  id: string;
  argv: string[];
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- legacy mirror (B-E16c): the readers pass each input row through as an unvalidated representation; the composite gate establishes record-ness only, exactly as the pre-boundary type did.
  inputs: Record<string, unknown>[];
  issue_targets?: CliPreparedIssueTarget[];
  launch: { path: string; sha256: string };
  receipt: { path: string; sha256: string };
  terminal: { path: string; sha256: string };
  stdout: { path: string; sha256: string; bytes: number };
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- legacy mirror (B-E16c): the prepared output document is parsed by the reader after the gate; the composite gate establishes record-ness only, exactly as the pre-boundary type did.
  prepared_output?: Record<string, unknown>;
};

/**
 * CLI child launch composite contract target, migrated field for field from
 * the residual guard cluster in tooling/coverage-cli-child.ts (B-E16c): the
 * full field set the legacy isCliChildLaunch gate established. The narrow
 * child_launch schema tier above stays the reader's parse tier (it must not
 * be tightened: the leading checkedLaunch parse runs before the semantic
 * asserts); this composite target keeps the gate's narrowing contract exactly.
 */
export type CliChildLaunch = {
  schema: 'VidaBunCoverageCliLaunch/v1';
  subject_role: string;
  id: string;
  run_id: string;
  parent_pid: number;
  executable: string;
  runtime_executable_sha256: string;
  entry: { path: string; sha256: string };
  preload: { path: string; sha256: string };
  original_argv: string[];
  effective_argv: string[];
  original_encoding: 'utf8';
  capture_encoding: 'buffer';
  cwd: string;
  environment_sha256: string;
  manifest_sha256: string;
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- legacy mirror (B-E16c): the readers deep-compare the native options against fixed expectations; the composite gate establishes record-ness only, exactly as the pre-boundary type did.
  native_options: Record<string, unknown>;
  budget_ms: string | null;
  deadline_ms: string | null;
  prepared?: CliPreparedBinding;
  work_item_inputs?: { path: string; sha256: string }[];
};

/**
 * Composite prepared-binding typed-contract gate migrated verbatim from the
 * residual guard cluster in tooling/coverage-cli-child.ts (B-E16c): the
 * legacy isCliPreparedBinding composition, field for field and in the legacy
 * order, consuming the migrated boundary predicates. Pure predicate, no
 * message; the checkedPreparedBinding consumer throws its legacy fixed
 * message on rejection.
 */
export function isCliPreparedBinding(value: unknown): value is CliPreparedBinding {
  return (
    isRecord(value) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- composite typed-contract gate (B-E16c): the runtime check is the field-type contract the legacy gate established; the boolean result carries no typed value onward.
    typeof value.id === 'string' &&
    isStringArray(value.argv) &&
    Array.isArray(value.inputs) &&
    // oxlint-disable-next-line anti-slop/no-unknown-parameters -- composite typed-contract gate (B-E16c): the per-entry record check is the element contract the legacy gate established; the boolean membership result carries no typed value onward.
    value.inputs.every((entry: unknown) => isRecord(entry)) &&
    (value.issue_targets === undefined || Array.isArray(value.issue_targets)) &&
    isDigest(value.launch) &&
    isDigest(value.receipt) &&
    isDigest(value.terminal) &&
    isOutputReference(value.stdout) &&
    (value.prepared_output === undefined || isRecord(value.prepared_output))
  );
}

/**
 * Composite CLI child launch typed-contract gate migrated verbatim from the
 * residual guard cluster in tooling/coverage-cli-child.ts (B-E16c): the
 * legacy isCliChildLaunch composition, field for field and in the legacy
 * order, consuming the migrated boundary predicates and recursing into the
 * migrated prepared-binding gate for the optional prepared member. Pure
 * predicate, no message; the checkedLaunch consumer throws its legacy fixed
 * message on rejection.
 */
export function isCliChildLaunch(value: unknown): value is CliChildLaunch {
  return (
    isRecord(value) &&
    value.schema === 'VidaBunCoverageCliLaunch/v1' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- composite typed-contract gate (B-E16c): the runtime check is the field-type contract the legacy gate established; the boolean result carries no typed value onward.
    typeof value.subject_role === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- composite typed-contract gate (B-E16c): the runtime check is the field-type contract the legacy gate established; the boolean result carries no typed value onward.
    typeof value.id === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- composite typed-contract gate (B-E16c): the runtime check is the field-type contract the legacy gate established; the boolean result carries no typed value onward.
    typeof value.run_id === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- composite typed-contract gate (B-E16c): the runtime check is the field-type contract the legacy gate established; the boolean result carries no typed value onward.
    typeof value.parent_pid === 'number' &&
    Number.isSafeInteger(value.parent_pid) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- composite typed-contract gate (B-E16c): the runtime check is the field-type contract the legacy gate established; the boolean result carries no typed value onward.
    typeof value.executable === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- composite typed-contract gate (B-E16c): the runtime check is the field-type contract the legacy gate established; the boolean result carries no typed value onward.
    typeof value.runtime_executable_sha256 === 'string' &&
    isDigest(value.entry) &&
    isDigest(value.preload) &&
    isStringArray(value.original_argv) &&
    isStringArray(value.effective_argv) &&
    value.original_encoding === 'utf8' &&
    value.capture_encoding === 'buffer' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- composite typed-contract gate (B-E16c): the runtime check is the field-type contract the legacy gate established; the boolean result carries no typed value onward.
    typeof value.cwd === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- composite typed-contract gate (B-E16c): the runtime check is the field-type contract the legacy gate established; the boolean result carries no typed value onward.
    typeof value.environment_sha256 === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- composite typed-contract gate (B-E16c): the runtime check is the field-type contract the legacy gate established; the boolean result carries no typed value onward.
    typeof value.manifest_sha256 === 'string' &&
    isRecord(value.native_options) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- composite typed-contract gate (B-E16c): the runtime check is the field-type contract the legacy gate established; the boolean result carries no typed value onward.
    (typeof value.budget_ms === 'string' || value.budget_ms === null) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- composite typed-contract gate (B-E16c): the runtime check is the field-type contract the legacy gate established; the boolean result carries no typed value onward.
    (typeof value.deadline_ms === 'string' || value.deadline_ms === null) &&
    (value.prepared === undefined || isCliPreparedBinding(value.prepared)) &&
    (value.work_item_inputs === undefined ||
      // oxlint-disable-next-line anti-slop/no-unknown-parameters -- composite typed-contract gate (B-E16c): the per-entry digest check is the element contract the legacy gate established; the boolean membership result carries no typed value onward.
      (Array.isArray(value.work_item_inputs) && value.work_item_inputs.every((entry: unknown) => isDigest(entry))))
  );
}

/**
 * Checked spawn-environment validator migrated verbatim from the residual
 * guard cluster in tooling/coverage-cli-child.ts (B-E16e): throws the legacy
 * fixed message on a non-record value and returns a fresh copy of the
 * environment entries through Reflect.set. The operation-role spawn consumer
 * keeps its legacy selection order around this gate.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry (B-E16e): the spawn environment arrives unparsed from the operation-role launch path; the legacy record gate validates before the copy.
export function checkedProcessEnvironment(value: unknown): NodeJS.ProcessEnv {
  if (!isRecord(value)) throw new Error('CLI spawn environment must be an object.');
  const environment: NodeJS.ProcessEnv = {};

  for (const [key, entry] of Object.entries(value)) Reflect.set(environment, key, entry);

  return environment;
}

/**
 * Minimal structural context consumed by the migrated argv guards (B-E16e):
 * both legacy guards read only the fixture root from their CliCoverageContext
 * parameter, so the boundary signature declares that one member instead of
 * importing the child context type -- no module-graph edge in either
 * direction, and callers pass their full context structurally.
 */
type CliArgvGuardContext = { readonly root: string };

/**
 * Prepared argv predicate migrated verbatim from the residual guard cluster
 * in tooling/coverage-cli-child.ts (B-E16e): the 25-entry prepared launch
 * argv with its exact flag set, absolute project-root/intake paths, work-item
 * layout and fixed run values. Pure predicate, no message; the launch and
 * binding consumers keep their legacy messages and order around this gate.
 */
export function validPreparedArgv(context: CliArgvGuardContext, value: unknown): value is string[] {
  if (!Array.isArray(value) || value.length !== 25) return false;
  const args: string[] = [];

  for (const entry of value) {
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- the per-entry typeof check is part of the legacy prepared-argv gate: every argv entry must be a string before the copy (B-E16e).
    if (typeof entry !== 'string') return false;
    args.push(entry);
  }

  if (args[0] !== path.join(context.root, 'bin/run.ts')) return false;
  const options = new Map<string, string>();

  for (let index = 1; index < args.length; index += 2) {
    const flag = args[index];
    const argument = args[index + 1];

    if (!flag?.startsWith('--') || argument === undefined || options.has(flag)) return false;
    options.set(flag, argument);
  }

  const root = options.get('--project-root');
  const intake = options.get('--intake');

  return Boolean(
    root &&
    path.isAbsolute(root) &&
    intake &&
    path.isAbsolute(intake) &&
    path.dirname(intake) === path.join(root, '.agent', 'work', options.get('--work-id') ?? '') &&
    options.get('--repository') &&
    options.get('--project') &&
    options.get('--work-path') &&
    /^mutation-run-[a-f0-9-]{36}$/u.test(options.get('--work-id') ?? '') &&
    options.get('--attempt') === '1' &&
    /^[a-f0-9]{64}$/u.test(options.get('--scope-digest') ?? '') &&
    options.get('--team') === 'default-development' &&
    options.get('--kind') === 'research' &&
    options.get('--intent') === 'information_research' &&
    options.get('--workflow') === 'information_research_light' &&
    options.size === 12,
  );
}

/**
 * Issue-wave argv predicate migrated verbatim from the residual guard cluster
 * in tooling/coverage-cli-child.ts (B-E16e): the 29-entry issue argv whose
 * first 23 entries deep-equal the prepared argv plus the fixed expected-
 * revision/digest/issue-wave tail. Pure predicate, no message; it recurses
 * into the migrated prepared gate and the checkedLaunch and process-list
 * consumers keep their legacy order around it.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry (B-E16e): the issue argv and prepared record arrive unparsed from launch and process-list records; the legacy gate establishes the argv contract before use.
export function validIssueArgv(context: CliArgvGuardContext, value: unknown, prepared: unknown): value is string[] {
  if (!Array.isArray(value) || value.length !== 29) return false;
  const argv: string[] = [];

  for (const entry of value) {
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- the per-entry typeof check is part of the legacy issue-argv gate: every argv entry must be a string before the copy (B-E16e).
    if (typeof entry !== 'string') return false;
    argv.push(entry);
  }

  if (!isRecord(prepared) || !validPreparedArgv(context, prepared.argv)) return false;

  return (
    isDeepStrictEqual(argv.slice(0, 23), prepared.argv.slice(0, 23)) &&
    argv[23] === '--expected-revision' &&
    /^(?:0|[1-9]\d*)$/u.test(argv[24]!) &&
    Number.isSafeInteger(Number(argv[24])) &&
    argv[25] === '--expected-digest' &&
    /^[a-f0-9]{64}$/u.test(argv[26]!) &&
    argv[27] === '--issue-wave' &&
    argv[28] === 'true'
  );
}

/**
 * Minimal structural context consumed by the migrated launch cwd guard
 * (B-E17b): the legacy gate reads the fixture root and, through the work-item
 * fixture-root computation, the manifest run id and execution scope from its
 * CliCoverageContext parameter, so the boundary signature declares those
 * members instead of importing the child context type -- no module-graph edge
 * in either direction, and callers pass their full context structurally.
 */
type CliLaunchCwdGuardContext = {
  readonly root: string;
  readonly manifest: { readonly run_id: string; readonly execution_scope?: unknown };
};

/**
 * Work-item fixture-root chain migrated verbatim from the cliTemporaryRoot +
 * workItemFixtureRoot pair in tooling/coverage-cli-child.ts (B-E17b): the
 * canonical temporary-root gate and the run-id-patterned work-item fixture
 * root the launch cwd guard compares against for work-item subjects. B-E17i
 * consolidated the temporary-root owner onto this gate: the child file's
 * duplicate definition was deleted and the child imports cliTemporaryRoot
 * from here for its fixture-root, argv and native-options consumers.
 */
const cliLaunchWorkItemIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;

export function cliTemporaryRoot(context: CliLaunchCwdGuardContext): string {
  const scope = context.manifest.execution_scope;
  const captured = isRecord(scope) ? scope.cli_fixture_temporary_root : undefined;

  if (captured === undefined) return path.resolve(tmpdir());
  assert.ok(
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- legacy mirror (B-E17b): the canonical temporary-root gate typeof-checks the captured value before the absolute/resolve checks, exactly as the child file's cliTemporaryRoot did.
    typeof captured === 'string' && path.isAbsolute(captured) && path.resolve(captured) === captured,
    'CLI fixture temporary root is not canonical.',
  );

  return captured;
}

function cliWorkItemLaunchFixtureRoot(context: CliLaunchCwdGuardContext): string {
  assert.match(context.manifest.run_id, cliLaunchWorkItemIdPattern);

  return path.join(cliTemporaryRoot(context), 'vida-work-item-cli-' + context.manifest.run_id);
}

/**
 * Launch cwd equality gate migrated verbatim from checkedLaunch in
 * tooling/coverage-cli-child.ts (B-E17b): the work-item fixture root for
 * work-item subjects, otherwise the fixture root, compared against row.cwd
 * with the legacy generated assert message. The work-item flag is the legacy
 * subject.workItem truthiness the gate selected on, and the expected-root
 * computation runs at the gate position exactly as the legacy inline gate
 * did.
 */
export function checkedCliLaunchCwd(
  context: CliLaunchCwdGuardContext,
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry (B-E17b): the work-item flag arrives unparsed as the legacy subject.workItem truthiness; the legacy gate consumed it as the inline gate did.
  workItem: unknown,
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- boundary entry (B-E17b): the launch row arrives as the pre-tier record-gate result; the legacy assert read the cwd member through the index signature exactly as the inline gate did.
  row: Record<string, unknown>,
): void {
  assert.equal(row.cwd, workItem ? cliWorkItemLaunchFixtureRoot(context) : context.root);
}

/**
 * Launch environment-digest gate migrated verbatim from checkedLaunch in
 * tooling/coverage-cli-child.ts (B-E17b): the leading typeof-string pin and
 * the 64-hex regex, in legacy order with the legacy generated assert
 * messages. The regex is a value-dependent code check (boundary header
 * convention): it must not move into the launch tier, whose parse runs after
 * this gate at the B-E16f backstop position.
 */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- boundary entry (B-E17b): the launch row arrives as the pre-tier record-gate result; the legacy asserts read the environment_sha256 member through the index signature exactly as the inline gate did.
export function checkedCliLaunchEnvironmentSha256(row: Record<string, unknown>): void {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- legacy mirror (B-E17b): the leading pin typeof-checks environment_sha256 before the regex, exactly as the inline checkedLaunch gate did.
  assert.equal(typeof row.environment_sha256, 'string');
  assert.match(String(row.environment_sha256), /^[a-f0-9]{64}$/u);
}

/**
 * Environment digest migrated verbatim from tooling/coverage-cli-child.ts
 * (B-E17i): the sha256 of the JSON-stringified environment entries with
 * non-string values filtered out and keys ordered by localeCompare. The
 * child launch and receipt writers consume this owner, and the child module
 * re-exports it so its tests keep importing the name from there.
 */
export function cliCoverageEnvironmentSha256(environment: NodeJS.ProcessEnv): string {
  return sha256(
    JSON.stringify(
      Object.entries(environment)
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- legacy mirror (B-E17i): the migrated digest filter typeof-checks each environment value before the JSON sort, exactly as the child file's cliCoverageEnvironmentSha256 did.
        .filter((entry) => typeof entry[1] === 'string')
        .sort(([left], [right]) => left.localeCompare(right)),
    ),
  );
}

/**
 * Minimal structural context consumed by the migrated role-conditional
 * native-options and clock guards (B-E17b): the legacy branch reads only the
 * fixture root from its CliCoverageContext parameter, so the boundary
 * signature declares that one member instead of importing the child context
 * type -- no module-graph edge in either direction, and callers pass their
 * full context structurally.
 */
type CliLaunchNativeOptionsGuardContext = { readonly root: string };

/**
 * Role-conditional launch native-options and clock contract migrated verbatim
 * from checkedLaunch in tooling/coverage-cli-child.ts (B-E17b): for run
 * operation roles the detached boolean pin, the exact native-options shape,
 * the bounded timeout with its legacy fixed message, and the budget/deadline
 * pins derived from the native timeout; for the other roles the null
 * budget/deadline pins. The role selection stays at the caller; the branch
 * body runs in legacy order with the legacy messages.
 */
export function checkedCliLaunchNativeOptions(
  context: CliLaunchNativeOptionsGuardContext,
  row: CliChildLaunchProof,
  isRunOperationRole: boolean,
  preparedChildTimeoutMs: number,
): void {
  if (isRunOperationRole) {
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- legacy mirror (B-E17b): the detached pin typeof-checks the native-options member, exactly as the inline checkedLaunch branch did.
    assert.ok(typeof row.native_options.detached === 'boolean');
    assert.deepEqual(row.native_options, {
      cwd: context.root,
      encoding: 'utf8',
      windowsHide: true,
      timeout: row.native_options.timeout,
      killSignal: 'SIGKILL',
      detached: row.native_options.detached,
    });
    assert.ok(
      Number.isSafeInteger(row.native_options.timeout) &&
        Number(row.native_options.timeout) > 0 &&
        Number(row.native_options.timeout) <= preparedChildTimeoutMs,
      'Prepared CLI timeout exceeds its bounded native contract.',
    );
    assert.equal(row.budget_ms, String(row.native_options.timeout));
    assert.match(String(row.deadline_ms), /^[1-9]\d*$/u);
    assert.ok(Number.isSafeInteger(Number(row.deadline_ms)));
  } else {
    assert.equal(row.budget_ms, null);
    assert.equal(row.deadline_ms, null);
  }
}

/**
 * Observer-side role branch migrated verbatim from the fixture CLI observer
 * spawn gate in tooling/coverage-cli-child.ts (B-E17c): for run operation
 * roles the bounded timeout pin against the prepared-child bound, then the
 * pinned-command environment checks in legacy order with the legacy messages
 * (none on the run-role checks, the exact-scenario-environment message on the
 * other roles). This does not mirror checkedCliLaunchNativeOptions: the
 * observer reads the live spawn request rather than the launch proof row,
 * its timeout pin carries no message, its deadline pin compares against the
 * current clock instead of the safe-integer pin, and its other-role branch
 * compares the whole scenario environment. The expected scenario environment
 * is passed in because the caller also consumes it for its effective
 * environment construction; the role selection stays at the caller.
 */
export function checkedCliObserverRoleBranch(
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- boundary entry (B-E17c): the spawn-request settings arrive as the pre-tier record-gate result; the legacy asserts read the timeout member through the index signature exactly as the inline gate did.
  options: Record<string, unknown>,
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry (B-E17c): the requested environment arrives unparsed as the legacy observer destructured it from the settings record; the legacy gate asserted its record-ness inline.
  requestedEnvironment: unknown,
  expectedEnvironment: NodeJS.ProcessEnv | undefined,
  isRunOperationRole: boolean,
  preparedChildTimeoutMs: number,
): void {
  if (isRunOperationRole) {
    assert.ok(
      Number.isSafeInteger(options.timeout) &&
        Number(options.timeout) > 0 &&
        Number(options.timeout) <= preparedChildTimeoutMs,
    );
  }

  if (isRunOperationRole) {
    assert.ok(isRecord(requestedEnvironment));
    assert.equal(requestedEnvironment.VIDA_PINNED_COMMAND_BUDGET_MS, String(options.timeout));
    assert.match(String(requestedEnvironment.VIDA_PINNED_COMMAND_DEADLINE_MS), /^[1-9]\d*$/u);
    assert.ok(Number(requestedEnvironment.VIDA_PINNED_COMMAND_DEADLINE_MS) > Date.now());
  } else {
    assert.ok(
      isDeepStrictEqual(requestedEnvironment, expectedEnvironment),
      'CLI observation requires the exact scenario environment.',
    );
  }
}

/**
 * Observer launch-cwd selector migrated verbatim from the inline gate in the
 * createCliCoverageObserver spawnSync closure in
 * tooling/coverage-cli-child.ts (B-E17n): the typeof-string narrowing of the
 * parsed launch-settings cwd member with the process.cwd() fallback. Pure
 * selector with no message and no assert; the fallback is live because the
 * default-role bounded-invocation contract carries no cwd key. The role
 * branch and bounded-invocation asserts stay at the caller, and the selected
 * cwd runs at the gate position exactly as the legacy inline gate did.
 */
export function checkedCliObserverCwd(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry (B-E17n): the launch-settings cwd member arrives unparsed through the record-gate index signature; the legacy gate typeof-checked it inline exactly as the migrated selector does.
  cwd: unknown,
): string {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- legacy mirror (B-E17n): the migrated gate typeof-checks the parsed cwd member before the process.cwd() fallback, exactly as the inline observer gate did.
  return typeof cwd === 'string' ? cwd : process.cwd();
}

/**
 * Issue-wave input roles migrated verbatim from the prepared-input helper
 * cluster in tooling/coverage-cli-child.ts (B-E17d): the role list the
 * migrated issue-target gate iterates. The child file keeps its public
 * re-export of this constant for its snapshot, child-map and preload
 * consumers; the boundary owns the single definition.
 */
export const issueCliInputRoles = ['runtime-config', 'runtime-initialization', 'intake', 'selected-source'] as const;

/**
 * Argv value lookup migrated verbatim from the prepared-input helper cluster
 * in tooling/coverage-cli-child.ts (B-E17d): the entry following a named
 * flag, or undefined when the flag is absent. Pure lookup, no message; the
 * migrated issue-target gate and the child file's snapshot, observer and
 * child-map consumers keep their legacy order around it.
 */
export function valueAfterArg(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);

  return index < 0 ? undefined : argv[index + 1];
}

/**
 * Prepared issue-target gate migrated verbatim from the prepared-input
 * helper cluster in tooling/coverage-cli-child.ts (B-E17d): the project-root
 * and work-id pins, the intake origin identity pins and the per-role target
 * construction exactly as the legacy gate did, in the legacy order with the
 * legacy messages; it consumes the migrated value lookup and role list
 * above, and its output feeds the migrated composite prepared-binding
 * contract.
 */
export function preparedIssueTargets(
  argv: readonly string[],
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- boundary entry (B-E17d): the input rows arrive as the pre-tier record-gate results; the legacy gate read the role and path members through the index signature exactly as the pre-boundary type did.
  inputs: readonly Record<string, unknown>[],
): CliPreparedIssueTarget[] {
  const root = valueAfterArg(argv, '--project-root');
  const workId = valueAfterArg(argv, '--work-id');
  assert.ok(root && path.isAbsolute(root) && path.resolve(root) === root);
  assert.ok(workId && /^mutation-run-[a-f0-9-]{36}$/u.test(workId));
  const intake = inputs.find((row) => row.role === 'intake');

  if (!intake) assert.fail('Prepared intake input is missing.');
  const intakePathValue: unknown = intake.path;
  const intakeRealpathValue: unknown = intake.realpath;
  const intakeIdentityValue: unknown = intake.identity;
  const intakeBytesValue: unknown = intake.bytes;
  const intakeSha256Value: unknown = intake.sha256;
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- legacy mirror (B-E17d): the intake origin pin typeof-checks the path before the target construction, exactly as the inline legacy gate did.
  assert.ok(typeof intakePathValue === 'string');
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- legacy mirror (B-E17d): the intake origin pin typeof-checks the realpath before the target construction, exactly as the inline legacy gate did.
  assert.ok(typeof intakeRealpathValue === 'string');
  assert.ok(isRecord(intakeIdentityValue));
  assert.ok(Number.isSafeInteger(intakeBytesValue) && Number(intakeBytesValue) > 0);
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- legacy mirror (B-E17d): the intake origin pin typeof-checks the sha256 before the regex and the target construction, exactly as the inline legacy gate did.
  assert.ok(typeof intakeSha256Value === 'string' && /^[a-f0-9]{64}$/u.test(intakeSha256Value));
  const canonicalIntakePath = path.join(root, '.agent', 'work', workId, 'local-session-intake.v1.json');

  return issueCliInputRoles.map((role) => {
    if (role === 'intake')
      return {
        role,
        path: canonicalIntakePath,
        origin: {
          path: intakePathValue,
          realpath: intakeRealpathValue,
          identity: intakeIdentityValue,
          bytes: Number(intakeBytesValue),
          sha256: intakeSha256Value,
        },
      };
    const input = inputs.find((row) => row.role === role);
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- legacy mirror (B-E17d): the non-intake target pin typeof-checks the row path before use, exactly as the inline legacy gate did.
    assert.ok(input && typeof input.path === 'string');

    return { role, path: input.path };
  });
}

/**
 * Prepared-input snapshot row tier migrated from the preparedInputSnapshot
 * map-row type and snapshot return contract in tooling/coverage-cli-child.ts
 * (B-E17e): the per-input row the capture flow constructs (role, path,
 * realpath, identity, bytes, sha256) and the snapshot array the observer
 * consumes before dispatch, after the native call and through the terminal
 * proof and the prepared binding. The legacy type left every position open;
 * the downstream consumers read the row members through the index signature
 * (role/path destructuring, deepEqual comparisons, assignment into the
 * terminal proof and the prepared binding inputs), mirroring the
 * pre-boundary Record<string, unknown> gate exactly. The row is constructed
 * by the capture flow rather than parsed from an external payload, so it
 * carries no schema tier.
 */
export interface CliPreparedInputSnapshotRow {
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- legacy mirror (B-E17e): the snapshot consumers read the row members through the index signature exactly as the pre-boundary Record<string, unknown> type allowed; every position stays open.
  readonly [key: string]: unknown;
}

/**
 * Prepared-input path resolution migrated verbatim from the preparedInputSnapshot
 * resolved closure in tooling/coverage-cli-child.ts (B-E17e): the leading
 * typeof-string pin, the non-absolute pin and the root-relative resolution,
 * in the legacy order with the legacy generated assert messages. The legacy
 * closure captured the fixture root; the boundary gate receives it as a
 * parameter and the snapshot capture flow keeps its legacy call order around
 * it.
 */
export function resolvePreparedInputPath(
  root: string,
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry (B-E17e): the intake and scope path members arrive as the pre-tier record-gate results; the legacy closure accepted the unparsed member exactly as the inline resolved closure did.
  value: unknown,
): string {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- legacy mirror (B-E17e): the leading pin typeof-checks the path member before the String coercion, exactly as the inline resolved closure did.
  assert.equal(typeof value, 'string');
  const relative = String(value);

  assert.ok(!path.isAbsolute(relative));

  return path.resolve(root, relative);
}

/**
 * Prepared issue-target path pin migrated verbatim from the preparedInputSnapshot
 * targets loop in tooling/coverage-cli-child.ts (B-E17e): the leading
 * typeof-string pin before the target capture, with the legacy generated
 * assert message. The snapshot capture flow keeps its legacy loop order
 * around this gate.
 */
export function checkedCliPreparedTargetPath(target: CliPreparedIssueTarget): void {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- legacy mirror (B-E17e): the pin typeof-checks the target path before the capture, exactly as the inline targets loop did.
  assert.equal(typeof target.path, 'string');
}

/**
 * Prepared-input payload pins migrated verbatim from the cliCoverageChildMaps
 * payload loop in tooling/coverage-cli-child.ts (B-E17f): the four leading
 * typeof-string pins on the id, path, sha256 and bytes members, in legacy
 * order with the legacy generated assert messages. The pins run at the legacy
 * position before the id regex, the base64 round-trip, the input-payload tier
 * parse and the hash/dedup code checks, which stay in the reader loop.
 */
export function checkedCliInputPayloadPins(
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- boundary entry (B-E17f): the payload record arrives as the pre-tier record-gate result; the legacy pins read the four members through the index signature exactly as the inline gate did.
  payload: Record<string, unknown>,
): void {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- legacy mirror (B-E17f): the payload id pin typeof-checks the member before the id regex, exactly as the inline payload loop did.
  assert.equal(typeof payload.id, 'string');
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- legacy mirror (B-E17f): the payload path pin typeof-checks the member before the following code checks, exactly as the inline payload loop did.
  assert.equal(typeof payload.path, 'string');
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- legacy mirror (B-E17f): the payload sha256 pin typeof-checks the member before the hash comparison, exactly as the inline payload loop did.
  assert.equal(typeof payload.sha256, 'string');
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- legacy mirror (B-E17f): the payload bytes pin typeof-checks the member before the base64 round-trip, exactly as the inline payload loop did.
  assert.equal(typeof payload.bytes, 'string');
}

/**
 * Prepared-input stream payload_ids pin migrated verbatim from the
 * cliCoverageChildMaps stream loop in tooling/coverage-cli-child.ts (B-E17f):
 * the object-and-array record-ness pin on the payload_ids member, at the
 * legacy position with the legacy generated assert message, before the
 * collector loop reads it and the input-stream tier parse runs.
 */
export function checkedCliInputStreamPayloadIds(
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- boundary entry (B-E17f): the stream record arrives as the pre-tier record-gate result; the legacy pin read the payload_ids member through the index signature exactly as the inline gate did.
  stream: Record<string, unknown>,
): void {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- legacy mirror (B-E17f): the stream pin typeof-checks payload_ids record-ness before the collector loop reads it, exactly as the inline stream loop did.
  assert.equal(typeof stream.payload_ids === 'object' && Array.isArray(stream.payload_ids), true);
}

/**
 * Launch-row subject identity pins migrated verbatim from the leading
 * checkedLaunch gate in tooling/coverage-cli-child.ts (B-E17g): the leading
 * typeof-string pins on subject_role and id, in legacy order with the legacy
 * generated assert messages. The pins stay ahead of the launch tier parse and
 * every downstream record gate exactly as the inline gate positions did; the
 * schema pin and the id-pattern match keep their inline positions.
 */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- boundary entry (B-E17g): the launch row arrives as the pre-tier record-gate result; the legacy asserts read the identity members through the index signature exactly as the inline gate did.
export function checkedCliLaunchSubjectIdentity(row: Record<string, unknown>): void {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- legacy mirror (B-E17g): the leading pin typeof-checks subject_role before id, exactly as the inline checkedLaunch gate did.
  assert.equal(typeof row.subject_role, 'string');
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- legacy mirror (B-E17g): the leading pin typeof-checks id before the id-pattern match, exactly as the inline checkedLaunch gate did.
  assert.equal(typeof row.id, 'string');
}

/**
 * Prepared-binding id pin migrated verbatim from the leading
 * checkedPreparedBinding gate in tooling/coverage-cli-child.ts (B-E17g): the
 * leading typeof-string pin on the binding id, with the legacy generated
 * assert message. The pin stays ahead of the prepared-binding tier parse
 * exactly as the inline gate position did; the id coercion and pattern match
 * keep their inline positions.
 */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- boundary entry (B-E17g): the binding arrives as the pre-tier record-gate result; the legacy assert read the id member through the index signature exactly as the inline gate did.
export function checkedCliPreparedBindingId(binding: Record<string, unknown>): void {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- legacy mirror (B-E17g): the leading pin typeof-checks the binding id before its coercion and pattern match, exactly as the inline checkedPreparedBinding gate did.
  assert.equal(typeof binding.id, 'string');
}

/**
 * Ready-wave action-request id pin migrated verbatim from the prepared-output
 * actions loop in tooling/coverage-cli-child.ts (B-E17g): the leading
 * typeof-string pin on action_id, with the legacy generated assert message.
 * The pin stays ahead of the ready-wave action-request tier parse exactly as
 * the inline gate position did; the id capture keeps its inline position.
 */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- boundary entry (B-E17g): the action request arrives as the pre-tier record-gate result; the legacy assert read the action_id member through the index signature exactly as the inline gate did.
export function checkedCliPreparedActionRequestId(request: Record<string, unknown>): void {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- legacy mirror (B-E17g): the leading pin typeof-checks action_id before its capture, exactly as the inline prepared-output actions loop did.
  assert.equal(typeof request.action_id, 'string');
}

/**
 * Work-item input digest pin migrated verbatim from the assertWorkItemInputs
 * loop in tooling/coverage-cli-child.ts (B-E17g): the leading typeof-string
 * pin on the input digest, with the legacy generated assert message. The pin
 * stays ahead of the caller's launch tier parse exactly as the inline gate
 * position did; the 64-hex regex companion keeps its inline position behind
 * the pin. The migrated assertWorkItemInputs loop (B-E17k) is the sole
 * consumer, so the pin is boundary-internal.
 */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- boundary entry (B-E17g): the work-item input arrives as the pre-tier record-gate result; the legacy assert read the digest member through the index signature exactly as the inline gate did.
function checkedCliWorkItemInputDigest(input: Record<string, unknown>): void {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- legacy mirror (B-E17g): the leading pin typeof-checks the input digest before the regex companion, exactly as the inline assertWorkItemInputs loop did.
  assert.equal(typeof input.sha256, 'string');
}

/**
 * Work-item CLI fixture scenario contract migrated verbatim from
 * tooling/coverage-cli-child.ts (B-E17k): the named scenario the work-item
 * fixture subjects and the input-evidence owners consume. The child keeps
 * its CliSubject members, fixture constructors and capture consumer through
 * this type; the constructed values are unchanged field for field.
 */
export type WorkItemScenario = {
  mode: 'inspect' | 'create' | 'reclassify' | 'reparent' | 'resolve' | 'resume';
  status: 'absent' | 'ready' | 'applied' | 'rejected' | 'found' | 'not_found' | 'already_applied' | 'blocked';
  project?: 'codex';
  duplicateProject?: true;
  escapedRequest?: true;
  pendingCleanInit?: true;
  message?: string;
};

/**
 * Canonical work-item CLI input file list migrated verbatim from
 * tooling/coverage-cli-child.ts (B-E17k): the scenario-driven file set the
 * fixture capture hashes and the input-evidence assert compares against, in
 * legacy order. The child capture consumer imports this owner; the assert
 * consumer keeps its legacy call position behind it.
 */
export function workItemInputPaths(scenario: WorkItemScenario): string[] {
  const files = ['agent-runtime.config.v1.yaml', '.agent/runtime-initialization.v1.json'];

  if (scenario.mode !== 'inspect' && !scenario.escapedRequest) files.push('request.json');

  if (scenario.pendingCleanInit) files.push('.agent/consumer-clean-initialization.pending.v1.json');

  return files;
}

/**
 * Work-item CLI input evidence assert migrated verbatim from
 * tooling/coverage-cli-child.ts (B-E17k): the evidence-present gate, the
 * per-entry record gate, the canonical file-list deepEqual, the migrated
 * B-E17g digest pin and the 64-hex regex companion, in legacy order with the
 * legacy generated assert messages. The launch consumer (checkedLaunch) keeps
 * its legacy call position.
 */
export function assertWorkItemInputs(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry (B-E17k): the work-item input evidence arrives unparsed from the launch record's work_item_inputs member, exactly as the legacy assert accepted it; the Array.isArray gate and the per-entry record gate below are its parse.
  value: unknown,
  scenario: WorkItemScenario,
): void {
  assert.ok(Array.isArray(value), 'WorkItem CLI input evidence is missing.');
  const inputs = value.map(parseCliProofRecord);
  assert.deepEqual(
    inputs.map((row) => row.path),
    workItemInputPaths(scenario),
  );

  for (const input of inputs) {
    checkedCliWorkItemInputDigest(input);
    assert.match(String(input.sha256), /^[a-f0-9]{64}$/u);
  }
}

/**
 * Focused CLI subject shape migrated verbatim from the local type in
 * tooling/coverage-cli-child.ts (B-E17m): the role, source, optional
 * argument, exit code, expired-clock flag and optional work-item scenario
 * the subject inventory, argv verifier and observer spawn gate consume. The
 * child file imports this type for its retained subject consumers.
 */
export type CliSubject = {
  role: string;
  source: string;
  argument?: string;
  exit_code: number;
  expired_clock?: true;
  workItem?: WorkItemScenario;
};

/**
 * Work-item CLI entry-point path migrated verbatim from the local const in
 * tooling/coverage-cli-child.ts (B-E17m): the bin/vida-agent.ts source the
 * work-item subject factory stamps and the retained child contour,
 * source-filter and subject-identity consumers compare against.
 */
export const workItemEntrypoint = 'bin/vida-agent.ts';

/**
 * Work-item subject factory migrated verbatim from the local factory in
 * tooling/coverage-cli-child.ts (B-E17m): it derives the work-item role
 * name and the rejection exit code from the scenario status exactly as the
 * legacy factory did, stamping the migrated workItemEntrypoint source.
 */
function workItemSubject(name: string, workItem: WorkItemScenario): CliSubject {
  return {
    role: 'work-item-' + name,
    source: workItemEntrypoint,
    exit_code: ['rejected', 'not_found', 'blocked'].includes(workItem.status) ? 1 : 0,
    workItem,
  };
}

/**
 * Work-item subject inventory migrated verbatim from the local const in
 * tooling/coverage-cli-child.ts (B-E17m): the fixed scenario list the
 * next-work-item selector indexes by observation count, and the retained
 * child subject-list and profile consumers import from here.
 */
export const workItemSubjects = [
  workItemSubject('inspect-absent', { mode: 'inspect', status: 'absent' }),
  workItemSubject('create-disabled', { mode: 'create', status: 'rejected' }),
  workItemSubject('create-parent', { mode: 'create', status: 'applied' }),
  workItemSubject('create-child', { mode: 'create', status: 'applied' }),
  workItemSubject('reparent', { mode: 'reparent', status: 'applied' }),
  workItemSubject('reclassify', { mode: 'reclassify', status: 'applied' }),
  workItemSubject('resolve-alias', { mode: 'resolve', status: 'found' }),
  workItemSubject('resume', { mode: 'resume', status: 'already_applied' }),
  workItemSubject('reclassify-stale', { mode: 'reclassify', status: 'rejected', message: 'stale work item revision' }),
  workItemSubject('resolve-other-product', { mode: 'resolve', status: 'not_found', project: 'codex' }),
  workItemSubject('duplicate-project', {
    mode: 'inspect',
    status: 'blocked',
    duplicateProject: true,
    message: 'Duplicate work item option.',
  }),
  workItemSubject('escaped-request', { mode: 'resolve', status: 'blocked', escapedRequest: true }),
  workItemSubject('inspect-ready', { mode: 'inspect', status: 'ready' }),
  workItemSubject('pending-clean-init', {
    mode: 'create',
    status: 'blocked',
    pendingCleanInit: true,
    message: 'Clean initialization is pending',
  }),
];

/**
 * Work-item CLI argv builder migrated verbatim from the local helper in
 * tooling/coverage-cli-child.ts (B-E17m): the scenario-driven argument list
 * the native-argv verifier appends for work-item subjects. Its fixture-root
 * member calls the B-E17b cliWorkItemLaunchFixtureRoot owner, which is
 * field-for-field identical to the legacy local workItemFixtureRoot helper
 * the child retains for its observer consumer.
 */
function workItemArgv(context: CliLaunchCwdGuardContext, scenario: WorkItemScenario): string[] {
  const args = [
    'work-item',
    scenario.mode,
    '--project-root',
    cliWorkItemLaunchFixtureRoot(context),
    '--repository',
    'vida-agent',
    '--project',
    scenario.project ?? 'agent',
  ];

  if (scenario.duplicateProject) args.push('--project', 'codex');

  if (scenario.mode !== 'inspect') args.push('--request', scenario.escapedRequest ? '../request.json' : 'request.json');

  return args;
}

/**
 * Native CLI argv verifier migrated verbatim from the local function in
 * tooling/coverage-cli-child.ts (B-E17m) with one recorded adjustment: the
 * legacy default subject parameter is dropped because every legacy consumer
 * passed the subject explicitly and keeping it would drag the child
 * subject-selection machinery into this module; the subject-presence gate
 * below still rejects a missing subject with its legacy message. The
 * documentation-clear branch reuses this module's cliLaunchWorkItemIdPattern
 * and cliTemporaryRoot owners, which are identical to the legacy local
 * pattern and the B-E17i consolidated root gate the legacy body called.
 */
export function nativeArgv(context: CliLaunchCwdGuardContext, subject: CliSubject | undefined): string[] {
  assert.ok(subject, 'CLI coverage requires an exact supported selection.');

  if (subject.source === 'bin/documentation-clear.ts') {
    assert.match(context.manifest.run_id, cliLaunchWorkItemIdPattern);

    if (subject.role === 'documentation-help') return [path.join(context.root, subject.source), '--help'];

    return [
      path.join(context.root, subject.source),
      '--mode',
      subject.role === 'documentation-baseline' ? 'baseline' : 'invalid',
      '--project-root',
      path.join(cliTemporaryRoot(context), 'vida-clear-coverage-' + context.manifest.run_id),
      '--repository',
      'creatio-sample-repository',
      '--project',
      'refactoring',
      '--work-id',
      'doc-clear-test',
      '--source-revision',
      'revision-one',
    ];
  }

  return [
    '--no-env-file',
    '--no-install',
    '--config=' + path.join(context.root, 'bunfig.toml'),
    path.join(context.root, subject.source),
    ...(subject.workItem
      ? workItemArgv(context, subject.workItem)
      : subject.argument === undefined
        ? []
        : [subject.argument]),
  ];
}

/**
 * Next work-item subject selector migrated verbatim from the local function
 * in tooling/coverage-cli-child.ts (B-E17m): the args array gate, the
 * entry-position and 'work-item' token gates, the --help short-circuit, the
 * inventory index and the deepEqual verification against the constructed
 * native argv, with the legacy generated assert message. The observer spawn
 * gate keeps its legacy call position.
 */
export function nextWorkItemSubject(
  context: CliLaunchCwdGuardContext,
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry (B-E17m): the spawn argv arrives unparsed from the observer's native spawn intercept; the legacy selector consumed it through the Array.isArray gate and index reads exactly as here.
  args: unknown,
  index: number,
): CliSubject | undefined {
  if (!Array.isArray(args)) return undefined;
  const entry = args.indexOf(path.join(context.root, 'bin/vida-agent.ts'));

  if (entry < 0 || args[entry + 1] !== 'work-item') return undefined;

  if (args.length === entry + 3 && args[entry + 2] === '--help') return undefined;
  const subject = workItemSubjects[index];
  assert.ok(subject && isDeepStrictEqual(args, nativeArgv(context, subject)), 'Unexpected WorkItem CLI scenario.');

  return subject;
}

/**
 * Focused CLI observation id pin migrated verbatim from the cliCoverageChildMaps
 * maps loop in tooling/coverage-cli-child.ts (B-E17h): the leading
 * typeof-string pin on the observation id before the id String coercion and
 * the duplicate-id gate, with the legacy generated assert message. The pin
 * runs at the legacy position before the launch referenced-bytes read, the
 * checkedLaunch gate and the observation tier parse (which stays after the
 * complete assert per the B-E7-fix order), all of which remain in the reader
 * loop.
 */
export function checkedCliChildObservationId(
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- boundary entry (B-E17h): the observation record arrives as the pre-tier record-gate result; the legacy pin read the id member through the index signature exactly as the inline maps loop did.
  observation: Record<string, unknown>,
): void {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- legacy mirror (B-E17h): the leading pin typeof-checks the id member before the String coercion, exactly as the inline maps loop did.
  assert.equal(typeof observation.id, 'string');
}

/**
 * Prepared CLI role-path gate migrated verbatim from the rolePath closure in
 * the prepared branch of cliCoverageChildMaps in tooling/coverage-cli-child.ts
 * (B-E17h): the row-present path pin, the realpath equality, the
 * root-relative containment checks, the resolve round-trip, the identity
 * nlink/size gates and the safe-integer byte bound, in legacy order with the
 * legacy generated assert messages, ending at the parent-input row tier.
 * The closure captured the prepared-input root and the role-keyed row map;
 * the boundary gate receives both as parameters and the prepared branch keeps
 * its legacy call order around it.
 */
export function checkedCliPreparedRolePath(
  root: string,
  byRole: ReadonlyMap<string, CliPreparedInputSnapshotRow>,
  role: string,
): string {
  const row = byRole.get(role);

  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- legacy mirror (B-E17h): the path pin typeof-checks row.path inside the row-present gate, exactly as the inline rolePath closure did.
  assert.ok(row && typeof row.path === 'string');
  assert.equal(row.realpath, row.path);
  const relative = path.relative(root, row.path);
  assert.ok(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
  assert.equal(path.resolve(root, relative), row.path);
  const identity = parseCliProofRecord(row.identity);
  assert.equal(identity.nlink, '1');
  assert.equal(identity.size, String(row.bytes));
  assert.ok(Number.isSafeInteger(row.bytes) && Number(row.bytes) > 0);
  parseCliParentInputRow(row);

  return row.path;
}

/**
 * Proof-file referenced-bytes gate migrated verbatim from referencedBytes in
 * tooling/coverage-cli-child.ts (B-E17h): the record gate, the path equality
 * against the expected proof-relative path, the bounded proof-byte read and
 * the parent-observation sha256 equality, in legacy order with the legacy
 * generated assert messages. The legacy gate read the context directory and
 * the child proof-byte reader directly; the boundary gate receives both as
 * parameters and every consumer keeps its legacy call order around it.
 */
export function referencedBytes(
  directory: string,
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry (B-E17h): the proof-file member arrives as the pre-tier record-gate result; the legacy gate accepted the unparsed member exactly as the inline referencedBytes did.
  value: unknown,
  relative: string,
  readBytes: (directory: string, relative: string) => Buffer,
): Buffer {
  const reference = parseCliProofRecord(value);

  assert.equal(reference.path, relative);
  const bytes = readBytes(directory, relative);
  assert.equal(reference.sha256, sha256(bytes), 'CLI proof bytes differ from the parent observation.');

  return bytes;
}

/**
 * Proof-bytes serializer migrated verbatim from tooling/coverage-cli-child.ts
 * (B-E17i): the compact JSON.stringify of the value plus a trailing newline,
 * byte-identical to the legacy child helper. The child proof writers consume
 * this owner for their launch, receipt, terminal and consumption-record bytes.
 */
export function jsonBytes(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry (B-E17i): the proof payload arrives unparsed; the legacy serializer accepted any value and JSON.stringify is the gate.
  value: unknown,
): Buffer {
  return Buffer.from(JSON.stringify(value) + '\n');
}

/**
 * Work-item subject native-invocation options contract, named from the
 * legacy open dictionary return type in tooling/coverage-cli-child.ts
 * (B-E17j, the B-E17d F4 inventory candidate): the exact bounded dict the
 * work-item fixture launch and observer spawn contracts pin for the
 * work-item child. The constructed value is unchanged field for field.
 */
type CliWorkItemNativeOptions = {
  readonly cwd: string;
  readonly encoding: 'utf8';
  readonly stdio: readonly ('ignore' | 'pipe')[];
  readonly windowsHide: true;
  readonly timeout: 25_000;
};

/**
 * Work-item subject native-invocation options migrated verbatim from
 * tooling/coverage-cli-child.ts (B-E17j): the launch record comparison and
 * the observer spawn comparison keep their legacy call positions and the
 * returned dict is byte-identical to the legacy constructor.
 */
export function workItemNativeOptions(cwd: string): CliWorkItemNativeOptions {
  return { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: 25_000 };
}

/**
 * Prepared-output repository-source-writer predicate migrated verbatim from
 * tooling/coverage-cli-child.ts (B-E17j): the record gate, the ready-actions
 * array pin, the per-action mutation-scope pin and the accumulated writer
 * flag, in legacy order with the legacy generated assert messages. The
 * boolean consumers (assertRunOperationModulesLoaded) and the assertion-only
 * consumer (checkedPreparedBinding) keep their legacy call positions; the
 * child module re-exports the name so its tests keep importing it from there.
 */
export function preparedCliOutputHasRepositorySourceWriter(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry (B-E17j): the prepared output document arrives unparsed exactly as the legacy predicate accepted it; the record gate below is its parse.
  value: unknown,
): boolean {
  const preparedOutput = parseCliProofRecord(value);
  const nextActions = preparedOutput.next_actions;
  assert.ok(Array.isArray(nextActions), 'Prepared CLI ready actions are invalid.');
  let hasRepositorySourceWriter = false;

  for (const value of nextActions) {
    const nextAction = parseCliProofRecord(value);
    const action = parseCliProofRecord(nextAction.action);
    assert.ok(
      action.mutation_scope === 'none' || action.mutation_scope === 'repository_source',
      'Prepared CLI action mutation scope is invalid.',
    );
    hasRepositorySourceWriter ||= action.mutation_scope === 'repository_source';
  }

  return hasRepositorySourceWriter;
}

/**
 * Run-operation module-set assertion migrated verbatim from
 * tooling/coverage-cli-child.ts (B-E17l): the base operation-module list, the
 * admission/writer escalation branch in legacy order and the legacy generated
 * assert messages are byte-identical. Its sole dependency, the
 * prepared-output writer predicate, is the migrated boundary owner directly
 * above. The boolean consumer (the receipt collector's run-operation gate)
 * keeps its legacy call position; the child module re-exports the name so
 * its tests keep importing it from there.
 */
export function assertRunOperationModulesLoaded(
  role: string,
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry (B-E17l): the prepared output document arrives unparsed exactly as the legacy assertion accepted it; the writer predicate call below is its gate.
  preparedOutput: unknown,
  loaded: ReadonlySet<string>,
): void {
  const operationModules = ['bin/workspace-database-cli.ts'];

  if (
    role === 'run-admission-prepared' ||
    (role === 'run-issue-wave' && preparedCliOutputHasRepositorySourceWriter(preparedOutput))
  )
    operationModules.push('src/orchestration/local-work-admission.ts');

  for (const file of operationModules)
    assert.ok(loaded.has(file), `Prepared run operation module was not loaded (${role}): ${file}`);
}

/**
 * Structural context for the migrated receipt writer (B-E17j): the legacy
 * writer read the run id, the runtime/source/test/tool fingerprints, the
 * captured module inputs and the manifest digest from its CliCoverageContext
 * parameter; the boundary signature declares exactly those members instead
 * of importing the child context type -- no module-graph edge in either
 * direction, and callers pass their full context structurally. The receipt
 * proof write stays with the caller (the referencedBytes precedent, B-E17h):
 * the child-local writeProof, proofPath, role flag and file-set owners
 * arrive as parameters.
 */
type CliCoverageReceiptContext = {
  readonly manifest: {
    readonly run_id: string;
    readonly runtime_executable_sha256: string;
    readonly source_fingerprint: string;
    readonly test_fingerprint: string;
    readonly tool_fingerprint: string;
    readonly module_inputs: readonly CliProofReference[];
  };
  readonly manifest_sha256: string;
};

/**
 * Captured-input receipt members migrated verbatim from the legacy
 * writeCliCoverageReceipt parameter in tooling/coverage-cli-child.ts
 * (B-E17j): the loaded and external input digests, the coverage map and the
 * optional prepared-read, SQL-consumption and consumption-limit payloads the
 * receipt assigns through unchanged.
 */
export type CliCoverageCapturedReceipt = {
  readonly loaded_inputs: readonly CliProofReference[];
  readonly external_module_inputs: readonly unknown[];
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- legacy mirror (B-E17j): the writer assigns the coverage map through to the receipt and reads only its key set; the caller establishes the value contract, exactly as the legacy inline writer did.
  readonly coverage: Record<string, unknown>;
  readonly consumed_inputs?: unknown;
  readonly consumed_sql?: unknown;
  readonly consumption_limits?: unknown;
};

/**
 * CLI coverage receipt writer migrated verbatim from
 * tooling/coverage-cli-child.ts (B-E17j): the instrumented-source key-set
 * assert with its legacy message, the exact receipt dict with its legacy
 * field order, the conditional work-item and pinned-budget assigns, the
 * captured-input assign and the receipt proof write, in legacy order. The
 * child export binds the child-local proof write, role flag and file-set
 * owners and keeps the legacy four-argument call for the coverage preload.
 * The proof path is evaluated through proofPathFor BEFORE jsonBytes runs,
 * restoring the legacy writeProof argument order (proofPath throws on an
 * invalid launch id before the receipt dict is serialized).
 */
export function writeCliCoverageReceipt(
  context: CliCoverageReceiptContext,
  launch: CliChildLaunch,
  captured: CliCoverageCapturedReceipt,
  exitCode: number,
  coverageFiles: readonly string[],
  isRunOperationRole: boolean,
  proofPathFor: (id: string) => string,
  writeReceipt: (path: string, bytes: Buffer) => void,
): void {
  assert.deepEqual(Object.keys(captured.coverage), coverageFiles, 'CLI Source was not instrumented.');

  const receipt = {
    schema: 'VidaBunCoverageCliChild/v1',
    subject_role: launch.subject_role,
    id: launch.id,
    run_id: context.manifest.run_id,
    pid: process.pid,
    parent_pid: process.ppid,
    exit_code: exitCode,
    argv: process.argv,
    exec_argv: process.execArgv,
    runtime_executable_sha256: context.manifest.runtime_executable_sha256,
    source_fingerprint: context.manifest.source_fingerprint,
    test_fingerprint: context.manifest.test_fingerprint,
    tool_fingerprint: context.manifest.tool_fingerprint,
    module_inputs: context.manifest.module_inputs,
    manifest_sha256: context.manifest_sha256,
    environment_sha256: launch.environment_sha256,
  };

  if (launch.work_item_inputs) Object.assign(receipt, { work_item_inputs: launch.work_item_inputs });

  if (isRunOperationRole)
    Object.assign(receipt, {
      pinned_budget_ms: process.env.VIDA_PINNED_COMMAND_BUDGET_MS,
      pinned_deadline_ms: process.env.VIDA_PINNED_COMMAND_DEADLINE_MS,
    });

  Object.assign(receipt, captured);
  const receiptPath = proofPathFor(launch.id);

  writeReceipt(receiptPath, jsonBytes(receipt));
}

type MirrorContract<Accepted extends Mirror, Mirror> = Accepted;

type SchemaAcceptedChildObservation = {
  readonly id: string;
  readonly launch: { readonly path: string; readonly sha256: string };
  readonly receipt: { readonly path: string; readonly sha256: string };
  readonly terminal: { readonly path: string; readonly sha256: string };
  readonly stdout: { readonly path: string; readonly sha256: string; readonly bytes: number };
  readonly stderr: { readonly path: string; readonly sha256: string; readonly bytes: number };
};

type SchemaAcceptedChildReceipt = {
  readonly argv: string[];
  readonly exec_argv: string[];
  readonly coverage: CanonicalJsonObject;
};

type SchemaAcceptedChildLaunch = {
  readonly schema: 'VidaBunCoverageCliLaunch/v1';
  readonly subject_role: string;
  readonly id: string;
  readonly entry: { readonly path: string; readonly sha256: string };
  readonly original_encoding: 'utf8';
  readonly capture_encoding: 'buffer';
  readonly environment_sha256: string;
  readonly native_options: CanonicalJsonObject;
};

type SchemaAcceptedPreparedBinding = {
  readonly id: string;
  readonly argv: readonly string[];
  readonly inputs: readonly CanonicalJsonObject[];
  readonly issue_targets?: readonly CanonicalJsonValue[];
  readonly launch: { readonly path: string; readonly sha256: string };
  readonly receipt: { readonly path: string; readonly sha256: string };
  readonly terminal: { readonly path: string; readonly sha256: string };
  readonly stdout: { readonly path: string; readonly sha256: string; readonly bytes: number };
  readonly prepared_output?: CanonicalJsonObject;
};

type SchemaAcceptedPreparedActionRequest = { readonly action_id: string };

type SchemaAcceptedIntakeRecord = { readonly scope_path: string; readonly acceptance_path: string };

type SchemaAcceptedScopeRecord = { readonly implementation_paths: readonly string[] };

type SchemaAcceptedInputPayload = {
  readonly id: string;
  readonly path: string;
  readonly sha256: string;
  readonly bytes: string;
};

type SchemaAcceptedInputStream = { readonly payload_ids: CanonicalJsonValue[] };

type SchemaAcceptedParentInputRow = { readonly path: string };

type SchemaAcceptedCommandResult = {
  readonly schema: 'VidaAgentCommandResult/v1';
  readonly status: 'help';
  readonly commands?: readonly string[];
  readonly command?: string;
  readonly syntax?: string;
  readonly options?: CanonicalJsonObject;
};

// oxlint-disable-next-line eslint/no-unused-vars -- mirror contract root; consumed by the type system only.
type CoverageCliChildMirrorContract = MirrorContract<SchemaAcceptedChildObservation, CliChildObservationProof> &
  MirrorContract<SchemaAcceptedChildReceipt, CliChildReceiptProof> &
  MirrorContract<SchemaAcceptedChildLaunch, CliChildLaunchProof> &
  MirrorContract<SchemaAcceptedPreparedBinding, CliPreparedBindingProof> &
  MirrorContract<SchemaAcceptedPreparedActionRequest, CliPreparedActionRequestProof> &
  MirrorContract<SchemaAcceptedIntakeRecord, CliIntakeProof> &
  MirrorContract<SchemaAcceptedScopeRecord, CliScopeProof> &
  MirrorContract<SchemaAcceptedInputPayload, CliInputPayloadProof> &
  MirrorContract<SchemaAcceptedInputStream, CliInputStreamProof> &
  MirrorContract<SchemaAcceptedParentInputRow, CliParentInputRowProof> &
  MirrorContract<SchemaAcceptedCommandResult, CliCommandResultProof>;

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected observation contract root; consumed by the type system only.
type RejectedObservationIdContract = MirrorContract<
  // @ts-expect-error -- schema-required string id must not admit a number in the mirror
  { id: number },
  CliChildObservationProof
>;

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected receipt contract root; consumed by the type system only.
type RejectedReceiptArgvContract = MirrorContract<
  // @ts-expect-error -- schema-required string argv entries must not admit numbers in the mirror
  { argv: readonly number[]; exec_argv: readonly string[] },
  CliChildReceiptProof
>;

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected launch contract root; consumed by the type system only.
type RejectedChildLaunchContract = MirrorContract<
  // @ts-expect-error -- schema-required string subject_role must not admit a number in the mirror
  {
    schema: 'VidaBunCoverageCliLaunch/v1';
    subject_role: number;
    id: string;
    entry: { path: string; sha256: string };
    original_encoding: 'utf8';
    capture_encoding: 'buffer';
    environment_sha256: string;
    native_options: CanonicalJsonObject;
  },
  CliChildLaunchProof
>;

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected launch entry contract root; consumed by the type system only.
type RejectedChildLaunchEntryContract = MirrorContract<
  // @ts-expect-error -- schema-required string entry path must not admit a number in the mirror
  {
    schema: 'VidaBunCoverageCliLaunch/v1';
    subject_role: string;
    id: string;
    entry: { path: number; sha256: string };
    original_encoding: 'utf8';
    capture_encoding: 'buffer';
    environment_sha256: string;
    native_options: CanonicalJsonObject;
  },
  CliChildLaunchProof
>;

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected launch cluster contract root (B-E16f); consumed by the type system only.
type RejectedChildLaunchClusterContract = MirrorContract<
  // @ts-expect-error -- schema-required cluster fields must not admit foreign representations in the mirror
  {
    schema: 'VidaBunCoverageCliLaunch/v1';
    subject_role: string;
    id: string;
    entry: { path: string; sha256: string };
    original_encoding: 'latin1';
    capture_encoding: 'utf8';
    environment_sha256: number;
    native_options: string;
  },
  CliChildLaunchProof
>;

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected binding contract root; consumed by the type system only.
type RejectedBindingIdContract = MirrorContract<
  // @ts-expect-error -- schema-required string binding id must not admit a number in the mirror
  { id: number; argv: readonly string[] },
  CliPreparedBindingProof
>;

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected action request contract root; consumed by the type system only.
type RejectedActionRequestContract = MirrorContract<
  // @ts-expect-error -- schema-required string action_id must not admit a number in the mirror
  { action_id: number },
  CliPreparedActionRequestProof
>;

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected intake contract root; consumed by the type system only.
type RejectedIntakeContract = MirrorContract<
  // @ts-expect-error -- schema-required string scope_path must not admit a number in the mirror
  { scope_path: number; acceptance_path: string },
  CliIntakeProof
>;

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected scope contract root; consumed by the type system only.
type RejectedScopeContract = MirrorContract<
  // @ts-expect-error -- schema-required string implementation_paths entries must not admit numbers in the mirror
  { implementation_paths: readonly number[] },
  CliScopeProof
>;

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected payload contract root; consumed by the type system only.
type RejectedPayloadContract = MirrorContract<
  // @ts-expect-error -- schema-required string base64 bytes must not admit a number in the mirror
  { id: string; path: string; sha256: string; bytes: number },
  CliInputPayloadProof
>;

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected stream contract root; consumed by the type system only.
type RejectedStreamContract = MirrorContract<
  // @ts-expect-error -- schema-required array payload_ids must not admit a string in the mirror
  { payload_ids: string },
  CliInputStreamProof
>;

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected row contract root; consumed by the type system only.
type RejectedRowContract = MirrorContract<
  // @ts-expect-error -- schema-required string row path must not admit a number in the mirror
  { path: number },
  CliParentInputRowProof
>;

// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected command result contract root; consumed by the type system only.
type RejectedCommandsContract = MirrorContract<
  // @ts-expect-error -- schema-required string command entries must not admit numbers in the mirror
  { schema: 'VidaAgentCommandResult/v1'; status: 'help'; commands: readonly number[] },
  CliCommandResultProof
>;
