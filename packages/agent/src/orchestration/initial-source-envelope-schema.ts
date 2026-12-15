import { z } from 'zod';
import { isPlainRecord } from '../contracts/canonical-json-core.js';
import { hashPattern as digestPattern } from './host-state-error.js';

/**
 * Leaf home for the initial-source continuation envelope schemas (SCC
 * strangler segment 8a-1): definitions formerly in mastra-session-ledger.ts,
 * moved verbatim so the ledger and peers import them without new runtime
 * edges. The frozen key arrays keep their instance semantics: consumers
 * receive the same instances the ledger used. Value imports are leaf-safe
 * only (zod, contracts, host-state-error leaf); no ring-member imports.
 */

export function hasEnvelopeKeys(value: Record<string, unknown>, expectedKeys: readonly string[]): boolean {
  return (
    Reflect.ownKeys(value).length === expectedKeys.length &&
    expectedKeys.every((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);

      return descriptor?.enumerable === true && Object.hasOwn(descriptor, 'value');
    })
  );
}

export function rawEnvelope<T extends object>(schema: z.ZodType<T>, keys: readonly string[]): z.ZodType<T> {
  return z.custom<T>((candidate) => {
    try {
      return isPlainRecord(candidate) && hasEnvelopeKeys(candidate, keys) && schema.safeParse(candidate).success;
    } catch {
      return false;
    }
  });
}

export const digestSchema = z.string().regex(digestPattern);

export const receiptKeys = Object.freeze([
  'schema',
  'continuation_id',
  'request_digest',
  'request',
  'prior_work',
  'prior_ledger',
  'prior_journal',
  'prior_work_version',
  'prior_ledger_version',
  'prior_journal_version',
  'successor_work',
  'successor_ledger',
  'successor_journal',
  'work_version',
  'ledger_version',
  'journal_version',
  'rights_granted',
  'accepted_result',
  'runtime_acceptance',
  'status',
]);

export const requestKeys = Object.freeze([
  'schema',
  'identity',
  'attempt',
  'nativeSessionHandle',
  'expectedWork',
  'expectedLedger',
  'expectedJournal',
  'expectedMaintenanceGeneration',
  'configDigest',
  'priorRuntimeCodeDigest',
  'currentRuntimeCodeDigest',
  'currentSourceScope',
  'authorizedSourceChanges',
  'sourceAuthorizationReference',
  'sourceAuthorizationSha256',
  'priorEngineSnapshot',
  'currentInitialRequest',
]);

export const stateVersionSchema = rawEnvelope(
  z.object({ revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), digest: digestSchema }).strict(),
  ['revision', 'digest'],
);

export const workIdentitySchema = rawEnvelope(
  z
    .object({
      repository_id: z.string(),
      project_ids: z.array(z.string()),
      integrations_digest: digestSchema,
      work_id: z.string(),
    })
    .strict(),
  ['repository_id', 'project_ids', 'integrations_digest', 'work_id'],
);
