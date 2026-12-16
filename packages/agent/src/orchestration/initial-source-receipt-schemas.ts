import { z } from 'zod';
import { canonicalJsonDigest } from '../contracts/public-ingress.js';
import { validateWorkState } from '../contracts/work-state-schema.js';
import { parseMastraSessionLedgerState } from './mastra-session-ledger-codec.js';
import {
  digestSchema,
  rawEnvelope,
  receiptKeys,
  requestKeys,
  stateVersionSchema,
  workIdentitySchema,
} from './initial-source-envelope-schema.js';
import {
  lifecycleArtifactReferenceSchema,
  rawCoordinationLedgerSchema,
  scopedSourceChangeSchema,
} from './initial-source-state-schemas.js';
import { parseSessionBridgeRequest, type SessionBridgeRequest } from './mastra-session-bridge-contract.js';
import { parseScopedSourceSnapshot, type ScopedSourceSnapshot } from './scoped-source-snapshot.js';
import type { MastraSessionLedgerState } from './persistent-session-handoff.js';
import type { WorkState } from '../host-state-types.js';

/**
 * Leaf home for the initial-source continuation receipt schemas (SCC
 * strangler segment 8a-3a): definitions formerly in mastra-session-ledger.ts,
 * moved verbatim so the ledger keeps its isInitialSourceContinuation*
 * validators by importing the two envelope schemas from this leaf. The
 * MastraSessionLedgerState reference is the ledger interface re-exported via
 * persistent-session-handoff; the WorkState, ScopedSourceSnapshot and
 * SessionBridgeRequest edges are type-only and erased at runtime.
 */
const scopedSourceSnapshotSchema = z.custom<ScopedSourceSnapshot>((candidate) => {
  try {
    parseScopedSourceSnapshot(candidate);

    return true;
  } catch {
    return false;
  }
});

const rawSessionBridgeRequestSchema = z.custom<SessionBridgeRequest>((candidate) => {
  try {
    const digest = canonicalJsonDigest(candidate);

    return canonicalJsonDigest(parseSessionBridgeRequest(candidate)) === digest;
  } catch {
    return false;
  }
});

const sessionBridgeSnapshotSchema = rawEnvelope(
  z
    .object({
      run_id: z.string().min(1),
      status: z.literal('suspended'),
      step_id: z.literal('wave-0'),
      requests: z.array(rawSessionBridgeRequestSchema).length(1),
      observations: z.array(z.never()).length(0),
    })
    .strict(),
  ['run_id', 'status', 'step_id', 'requests', 'observations'],
);

const rawWorkStateSchema = z.custom<WorkState>((candidate) => {
  try {
    canonicalJsonDigest(candidate);

    return validateWorkState(candidate);
  } catch {
    return false;
  }
});

const rawMastraSessionLedgerSchema = z.custom<MastraSessionLedgerState>((candidate) => {
  try {
    parseMastraSessionLedgerState(candidate);

    return true;
  } catch {
    return false;
  }
});

export const initialSourceContinuationRequestSchema = rawEnvelope(
  z
    .object({
      schema: z.literal('InitialSourceContinuationRequest/v1'),
      identity: workIdentitySchema,
      attempt: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
      nativeSessionHandle: z.string().min(1),
      expectedWork: stateVersionSchema,
      expectedLedger: stateVersionSchema,
      expectedJournal: stateVersionSchema,
      expectedMaintenanceGeneration: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
      configDigest: digestSchema,
      priorRuntimeCodeDigest: digestSchema,
      currentRuntimeCodeDigest: digestSchema,
      currentSourceScope: scopedSourceSnapshotSchema,
      authorizedSourceChanges: z.array(scopedSourceChangeSchema).min(1),
      sourceAuthorizationReference: lifecycleArtifactReferenceSchema,
      sourceAuthorizationSha256: digestSchema,
      priorEngineSnapshot: sessionBridgeSnapshotSchema,
      currentInitialRequest: rawSessionBridgeRequestSchema,
    })
    .strict()
    .superRefine((request, context) => {
      if (request.sourceAuthorizationSha256 !== request.sourceAuthorizationReference.sha256)
        context.addIssue({ code: 'custom', message: 'source authorization checksum differs' });
    }),
  requestKeys,
);

export const initialSourceContinuationReceiptSchema = rawEnvelope(
  z
    .object({
      schema: z.literal('InitialSourceContinuationReceipt/v1'),
      continuation_id: digestSchema,
      request_digest: digestSchema,
      request: initialSourceContinuationRequestSchema,
      prior_work: rawWorkStateSchema,
      prior_ledger: rawCoordinationLedgerSchema,
      prior_journal: rawMastraSessionLedgerSchema,
      prior_work_version: stateVersionSchema,
      prior_ledger_version: stateVersionSchema,
      prior_journal_version: stateVersionSchema,
      successor_work: rawWorkStateSchema,
      successor_ledger: rawCoordinationLedgerSchema,
      successor_journal: rawMastraSessionLedgerSchema,
      work_version: stateVersionSchema,
      ledger_version: stateVersionSchema,
      journal_version: stateVersionSchema,
      rights_granted: z.literal(false),
      accepted_result: z.literal(false),
      runtime_acceptance: z.literal(false),
      status: z.literal('initial_request_ready'),
    })
    .strict()
    .superRefine((receipt, context) => {
      if (receipt.request_digest !== canonicalJsonDigest(receipt.request))
        context.addIssue({ code: 'custom', message: 'request digest differs from its raw request envelope' });
    }),
  receiptKeys,
);
