import z from 'zod';
import { canonicalJsonDigest } from '../contracts/public-ingress.js';
import { structuredJsonValue, type CanonicalJsonValue } from '../contracts/canonical-json-core.js';
import type { SessionBridgeObservation } from './mastra-session-bridge.js';
import { validateObservedEvidenceReferences } from './observed-evidence-references.js';

const evidenceReferences = z.array(z.string().min(1).max(512)).min(1).max(64);

const verdictSchema = z
  .object({
    schema: z.literal('VidaValidatorVerdict/v1'),
    verdict: z.enum(['pass', 'fail']),
    findings: z.array(z.string().min(1).max(4096)).max(64),
    evidence_refs: evidenceReferences,
  })
  .strict();

export type ObservedValidatorVerdict = z.infer<typeof verdictSchema>;

const testVerdictSchema = z
  .object({
    schema: z.literal('VidaTesterVerdict/v1'),
    status: z.enum(['pass', 'fail']),
    evidence_refs: evidenceReferences,
  })
  .strict();

function parseSummary(summary: string, message: string): CanonicalJsonValue {
  try {
    const parsed: unknown = JSON.parse(summary);

    return structuredJsonValue(parsed);
  } catch {
    throw new Error(message);
  }
}

function verifyReport(
  observation: SessionBridgeObservation,
  references: string[],
  passed: boolean,
  role: 'validator' | 'tester',
): void {
  if (canonicalJsonDigest(references) !== canonicalJsonDigest(observation.evidence_refs))
    throw new Error(
      role === 'validator'
        ? 'observed validation: validator evidence references differ from the observed report'
        : 'observed testing: tester evidence references differ from observed report',
    );

  if (passed !== (observation.status === 'reported_complete'))
    throw new Error(
      role === 'validator'
        ? 'observed validation: validator status differs from structured verdict'
        : 'observed testing: tester status differs from structured verdict',
    );
  validateObservedEvidenceReferences(references);
}

/** A report supplies evidence. The caller selects its role and authority. */
export function parseObservedValidatorVerdict(observation: SessionBridgeObservation): ObservedValidatorVerdict {
  const verdict = verdictSchema.parse(
    parseSummary(observation.summary, 'observed validation: validator summary is not structured JSON'),
  );

  verifyReport(observation, verdict.evidence_refs, verdict.verdict === 'pass', 'validator');

  return verdict;
}

export function parseObservedTesterVerdict(observation: SessionBridgeObservation) {
  const verdict = testVerdictSchema.parse(
    parseSummary(observation.summary, 'observed testing: tester summary is not structured JSON'),
  );

  verifyReport(observation, verdict.evidence_refs, verdict.status === 'pass', 'tester');

  return verdict;
}
