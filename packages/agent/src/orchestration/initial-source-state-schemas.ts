/**
 * Leaf home for the initial-source continuation state schemas (SCC
 * strangler segment 8a-2): definitions formerly in mastra-session-ledger.ts,
 * moved verbatim so the ledger imports them without new runtime edges. The
 * frozen key array keeps its instance semantics: consumers receive the same
 * instance the ledger used. Value imports are leaf-safe only (zod, contracts
 * leaves, the segment 8a-1 envelope leaf); no ring-member imports.
 */
import { z } from 'zod';
import { type CoordinationLedger, validateCoordinationLedgerV1 } from '../contracts/envelopes.js';
import { digestSchema, rawEnvelope } from './initial-source-envelope-schema.js';

const sourceEntryKeys = Object.freeze(['path', 'exists', 'bytes', 'sha256']);

const scopedPathSchema = z
  .string()
  .min(1)
  .max(512)
  .refine(
    (path) =>
      !path.includes('\\') &&
      !path.startsWith('/') &&
      !path.endsWith('/') &&
      !/^[A-Za-z]:/.test(path) &&
      !Array.from(path).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127) &&
      path.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..'),
  );

const presentSourceEntrySchema = rawEnvelope(
  z
    .object({
      path: scopedPathSchema,
      exists: z.literal(true),
      bytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
      sha256: digestSchema,
    })
    .strict(),
  sourceEntryKeys,
);

const absentSourceEntrySchema = rawEnvelope(
  z.object({ path: scopedPathSchema, exists: z.literal(false), bytes: z.null(), sha256: z.null() }).strict(),
  sourceEntryKeys,
);

const scopedSourceEntrySchema = z.union([presentSourceEntrySchema, absentSourceEntrySchema]);

export const scopedSourceChangeSchema = rawEnvelope(
  z
    .object({
      path: scopedPathSchema,
      kind: z.enum(['changed', 'appeared', 'disappeared']),
      before: scopedSourceEntrySchema,
      after: scopedSourceEntrySchema,
    })
    .strict()
    .superRefine((change, context) => {
      const before = change.before;
      const after = change.after;

      const valid =
        change.path === before.path &&
        change.path === after.path &&
        ((change.kind === 'appeared' && before.exists === false && after.exists === true) ||
          (change.kind === 'disappeared' && before.exists === true && after.exists === false) ||
          (change.kind === 'changed' &&
            before.exists === true &&
            after.exists === true &&
            (before.bytes !== after.bytes || before.sha256 !== after.sha256)));

      if (!valid) context.addIssue({ code: 'custom', message: 'source change does not bind two distinct entries' });
    }),
  ['path', 'kind', 'before', 'after'],
);

export const lifecycleArtifactReferenceSchema = rawEnvelope(
  z
    .object({
      schema: z.literal('LifecycleArtifactReference/v1'),
      kind: z.enum([
        'source_plan',
        'acceptance_manifest',
        'implementation_scope',
        'scope_snapshot',
        'execution_approval',
        'platform_knowledge',
        'implementation_policy',
        'change_impact_pre',
        'change_impact_post',
        'documentation_validation',
        'documentation_clear',
        'implementation_result',
        'validation_receipt',
        'test_receipt',
        'review_packet',
        'review_receipt',
        'reverse_validation',
        'dispatch_reservation',
        'dispatch_attestation',
        'architect_decision',
        'delivery_manifest',
        'delivery_receipt',
        'runtime_receipt',
        'user_testing_receipt',
        'feedback',
        'feedback_consumption',
        'correction_authorization',
        'decision',
        'recovery',
      ]),
      artifact_schema: z.string(),
      record_id: z.string(),
      path: z.string(),
      sha256: z.string(),
      source_revision: z.string(),
      scope_id: z.string(),
      ac_ids: z.array(z.string()),
      generation: z.number().nullable(),
      implementation_fingerprint: z.string().nullable(),
      delivery_cycle_id: z.string().nullable(),
      principal: z.string().nullable(),
      decision: z.union([
        z.literal(null),
        z.enum(['pass', 'fail', 'approved', 'accepted', 'feedback', 'rejected', 'unknown']),
      ]),
      disposition: z.enum(['current', 'consumed', 'retired']),
    })
    .strict(),
  [
    'schema',
    'kind',
    'artifact_schema',
    'record_id',
    'path',
    'sha256',
    'source_revision',
    'scope_id',
    'ac_ids',
    'generation',
    'implementation_fingerprint',
    'delivery_cycle_id',
    'principal',
    'decision',
    'disposition',
  ],
);

export const rawCoordinationLedgerSchema = z.custom<CoordinationLedger>((candidate) => {
  try {
    return validateCoordinationLedgerV1(candidate).ok;
  } catch {
    return false;
  }
});
