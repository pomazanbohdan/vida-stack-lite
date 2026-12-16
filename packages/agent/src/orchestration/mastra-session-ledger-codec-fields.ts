/**
 * Leaf home for the Mastra session ledger codec field parsers (SCC
 * strangler segment 8a-3 dep-blocker inventory, lane B-E20bz46):
 * parseExposure, parseStepId, parseCorrectiveExecution and parseSourceScope
 * moved verbatim (byte-identical bodies, export added) from
 * mastra-session-ledger-codec.ts so the codec and future ledger-codec
 * segments import them without new runtime edges. The four are mutually
 * independent codec-private field parsers; the only references repo-wide are
 * their definitions and the four call sites in parseStateFields.
 *
 * Census verdicts: parseExposure is self-contained; parseStepId consumes only
 * parseJsonString from the codec-primitives leaf (bz44); parseCorrectiveExecution
 * consumes corrective-execution-contract, a pure zod leaf (bz43 leaf-safe
 * verdict re-verified: its only import is zod). parseSourceScope consumes
 * parseScopedSourceSnapshot from scoped-source-snapshot; that module edge is
 * cycle-safe for future Seg8a-3 leaf consumers: its full module-level value
 * graph reaches only contracts leaves (public-ingress,
 * forward-controller-values, predicate-primitives), config leaves
 * (safe-repository-access -> fs-safe-attestation, itself import-free), the
 * tooling leaf (maintained-source-inventory: static literals only, no
 * import-time side effects) and the bz40 comparison leaf; the
 * host-state/host-state-types edges are type-only. Zero value edges reach the
 * ring (ledger, ISC, packet, recovery, codec) or any other orchestration
 * module besides the comparison leaf, so no cycle can close through this
 * leaf. The snapshot module's whole-graph load (safe-repository-access and
 * tooling for its other exports) is unchanged for the codec, which already
 * imports the snapshot module today.
 */
import { correctiveExecutionSchema, type CorrectiveExecution } from './corrective-execution-contract.js';
import { parseScopedSourceSnapshot, type ScopedSourceSnapshot } from './scoped-source-snapshot.js';
import { parseJsonString } from './mastra-session-ledger-codec-primitives.js';

export function parseStepId(value: unknown): string | null {
  if (value === null) return null;

  return parseJsonString(value, 'Mastra session step id');
}

export function parseCorrectiveExecution(value: unknown): CorrectiveExecution | null {
  if (value === null) return null;

  return correctiveExecutionSchema.parse(value);
}

export function parseSourceScope(value: unknown): ScopedSourceSnapshot | null {
  if (value === null) return null;

  return parseScopedSourceSnapshot(value);
}

export function parseExposure(value: unknown): 'preparing' | 'possible' {
  if (value !== 'preparing' && value !== 'possible') throw new Error('Mastra research wave exposure marker is invalid');

  return value;
}
