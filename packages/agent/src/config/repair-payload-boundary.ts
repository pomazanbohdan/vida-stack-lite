// oxlint-disable-next-line import/no-cycle -- HostStateError is defined in mastra-session-ledger; the cycle mirrors the pre-existing host-state <-> mastra-session-ledger pair already present at baseline.
import { HostStateError } from '../orchestration/mastra-session-ledger.js';
import { canonicalJson } from '../contracts/public-ingress.js';
import { isPlainRecord } from '../contracts/canonical-json-core.js';

/**
 * Typed boundary for repair Work row decoding (anti-slop campaign B-E18c-retry,
 * coordinator-central after two delegate hangs on this scope). The legacy
 * `decodeRow` closure inside host-state's repair operation reader validated
 * one decoded row with a single conjunction gate and the fixed message
 * 'repair Work row is invalid', reconstructing the row field-for-field.
 * Payload shape is deliberately not enforced here (B-E18 seam analysis:
 * per-consumer order/messages bind payload checks to their decoders); this
 * boundary owns only the row-level column gate migrated verbatim.
 */
export type RepairWorkRow = { id: string; revision: number; payload: string; digest: string };

// Verbatim copy of the ledger hashPattern (mastra-session-ledger.ts): src owns
// no exported digest-pattern helper, and the legacy gate tested the identical
// regex inline (B-E20 in-file copy precedent).
const hashPattern = /^[a-f0-9]{64}$/;

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry (B-E18c-retry): the candidate arrives unvalidated from the decoded-row seam; the exact-key gate plus the column gate in decodeRepairWorkRow validate before typed use.
function hasRepairRowKeys(value: unknown): boolean {
  // oxlint-disable anti-slop/no-runtime-typeof -- verbatim exactJsonKeys objectness conjunct (B-E18c-retry): the same null/object/array conditions in the same order as the legacy host-state helper.
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    canonicalJson(Object.keys(value).sort()) === canonicalJson(['id', 'revision', 'payload', 'digest'].sort())
  );
  // oxlint-enable anti-slop/no-runtime-typeof
}

export function decodeRepairWorkRow(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry (B-E18c-retry): the candidate arrives unvalidated from the decoded-row seam; the exact-key plus column gates validate before the typed reconstruction, exactly as the inline decodeRow did.
  candidate: unknown,
): RepairWorkRow {
  // oxlint-disable anti-slop/no-runtime-typeof -- verbatim column gate migrated byte-exact from host-state repair decodeRow (B-E18c-retry): the same typeof conditions in the same order, one message.
  if (
    !(
      hasRepairRowKeys(candidate) &&
      isPlainRecord(candidate) &&
      typeof candidate.id === 'string' &&
      typeof candidate.payload === 'string' &&
      typeof candidate.digest === 'string' &&
      hashPattern.test(candidate.digest) &&
      typeof candidate.revision === 'number' &&
      Number.isSafeInteger(candidate.revision) &&
      candidate.revision > 0
    )
  )
    throw new HostStateError('repair Work row is invalid');
  // oxlint-enable anti-slop/no-runtime-typeof

  return { id: candidate.id, revision: candidate.revision, payload: candidate.payload, digest: candidate.digest };
}
