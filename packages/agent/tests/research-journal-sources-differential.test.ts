/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/no-known-value-widening -- golden fixture rows are deliberately corruptible shape carriers */
import { describe, expect, test } from 'bun:test';
import { recordDigest, validateResult, type JsonRecord } from '../src/research-journal-contract.ts';

// validateSources is an unexported delegate of validateResult, so this harness drives it through the exported
// validateResult wrapper: every case builds a fully valid ResearchResult, corrupts source_refs (or a sibling the
// delegate ordering interacts with), and pins the exact legacy message + code. Legacy-green before the rewrite and
// identical after.

const DEFAULT = 'GAP-RESEARCH-DECISION-001';
const SCHEMA = 'GAP-RESEARCH-DECISION-SCHEMA-001';
const PRIVACY = 'GAP-RESEARCH-DECISION-PRIVACY-001';
const ARRAY = 'GAP-RESEARCH-DECISION-ARRAY-001';
const TIMESTAMP = 'GAP-RESEARCH-DECISION-TIMESTAMP-001';

// the three cross-field codes validateSources owns
const WVP_LOCATOR = 'GAP-WVP-SOURCE-LOCATOR-001';
const WVP_TYPE = 'GAP-WVP-SOURCE-TYPE-001';
const WVP_INDEPENDENCE = 'GAP-WVP-INDEPENDENCE-001';

function capture<T>(fn: () => T): { message: string; code: string } {
  try {
    fn();
  } catch (e) {
    // SAFETY: caught values are Error-shaped by construction (fail() throws ResearchDecisionError); code narrows to string because only ResearchDecisionError carries one.
    const err = e as { message?: unknown; code?: string };

    return { message: String(err?.message ?? e), code: err?.code ?? '' };
  }

  throw new Error('expected function to throw');
}

function timestamp(): string {
  return new Date(Date.now() - 60_000).toISOString();
}

function futureTimestamp(): string {
  return new Date(Date.now() + 600_000).toISOString();
}

function makeActivation(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    use_id: 'use-sources-harness',
    risk: 'medium',
    phase: 'trace',
    lane: 'documentation-researcher',
    trigger: 'research_intent',
    required_instruction_ids: [],
    instruction_ids: ['research-protocol'],
    registry_digest: 'a'.repeat(64),
    source_digests: [{ instruction_id: 'research-protocol', source_sha256: 'b'.repeat(64) }],
    ...overrides,
  };
}

// the canonical internal source the findings/conflicts fixtures reference
function makeSource(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    source_id: 'source-1',
    source_kind: 'internal',
    locator: 'repository://current/source',
    title: 'Current source',
    version_or_date: 'current',
    claim: 'The admitted requirement is supported by the current source.',
    retrieved_at: timestamp(),
    independence_group: null,
    digest: null,
    ...overrides,
  };
}

// a valid external source: HTTPS locator + a distinct independence group
function makeExternalSource(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    source_id: 'source-ext',
    source_kind: 'external',
    locator: 'https://example.com/research',
    title: 'External source',
    version_or_date: 'current',
    claim: 'The external source corroborates the requirement.',
    retrieved_at: timestamp(),
    independence_group: 'group-a',
    digest: null,
    ...overrides,
  };
}

function makeFinding(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    finding_id: 'finding-1',
    statement: 'Preserve the current file format.',
    source_ids: ['source-1'],
    evidence_class: 'Static',
    status: 'confirmed',
    ...overrides,
  };
}

function makeOption(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    option_id: 'research-option',
    label: 'Preserve',
    description: 'Keep the current format.',
    evidence_refs: ['source-1'],
    ...overrides,
  };
}

function makeCompleteness(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    status: 'blocked',
    required_questions: ['What must be preserved?'],
    answered_questions: [],
    missing_questions: ['What must be preserved?'],
    material_gaps: [],
    external_validation: {
      required: false,
      source_count: 0,
      minimum_sources: 0,
      status: 'not_required',
      live_check: false,
    },
    ...overrides,
  };
}

function makeResultBody(mutate?: (row: Record<string, unknown>) => void): Record<string, unknown> {
  const stamp = timestamp();

  const body: Record<string, unknown> = {
    schema: 'ResearchResult/v1',
    result_id: 'fixture-research-result',
    work_item_id: 'work-item-1',
    source_revision: 'rev-1',
    scope_id: 'result-scope',
    contour: 'requirements',
    topic: 'Current source requirements',
    objective: 'Identify supported requirements.',
    question: 'What must be preserved?',
    source_refs: [makeSource()],
    findings: [makeFinding()],
    uncertainties: [],
    conflicts: [],
    evidence_classes: ['Static'],
    br_ids: [],
    sr_ids: [],
    ac_ids: [],
    gap_ids: [],
    options: [makeOption()],
    recommendation: {
      option_id: 'research-option',
      rationale: 'The source supports preserving the format.',
      evidence_refs: ['source-1'],
    },
    completeness: makeCompleteness(),
    readiness: 'blocked',
    instruction_activation: makeActivation(),
    actor: 'fixture-agent',
    pointer: 'WORK.md',
    created_at: stamp,
    updated_at: stamp,
  };

  mutate?.(body);

  return body;
}

function makeResult(mutate?: (row: Record<string, unknown>) => void): Record<string, unknown> {
  const body = makeResultBody(mutate);

  // SAFETY: the fixture rows are built from JSON-shaped literals by construction; the cast only satisfies the recordDigest parameter type.
  return { ...body, digest: recordDigest(body as JsonRecord) };
}

// validateResult is exported and receives the caller's JsonRecord; the harness corrupts rows and casts them in
function runResult(row: Record<string, unknown>): void {
  // SAFETY: the fixture rows are built from JSON-shaped literals by construction; the cast only satisfies the validateResult parameter type.
  validateResult(row as JsonRecord);
}

describe('validateSources differential via the validateResult wrapper', () => {
  test('a valid internal source passes through without mutation', () => {
    const row = makeResult();
    const before = JSON.stringify(row);

    expect(() => runResult(row)).not.toThrow();
    expect(JSON.stringify(row)).toBe(before);
  });

  test('valid external sources with passing web validation pass through', () => {
    // external sources light the sibling web-validation gate in validateCompleteness, so the fixture declares a
    // passing required validation with two counted sources in distinct independence groups
    const row = makeResult((r) => {
      r.source_refs = [
        makeExternalSource({
          source_id: 'source-ext-1',
          locator: 'https://example.com/one',
          independence_group: 'group-a',
        }),
        makeExternalSource({
          source_id: 'source-ext-2',
          locator: 'https://example.com/two',
          independence_group: 'group-b',
        }),
      ];
      r.findings = [makeFinding({ source_ids: ['source-ext-1'] })];
      r.options = [makeOption({ evidence_refs: ['source-ext-1'] })];
      r.recommendation = {
        option_id: 'research-option',
        rationale: 'The external source supports preserving the format.',
        evidence_refs: ['source-ext-1'],
      };
      r.completeness = makeCompleteness({
        external_validation: {
          required: true,
          source_count: 2,
          minimum_sources: 2,
          status: 'pass',
          live_check: false,
        },
      });
    });

    expect(() => runResult(row)).not.toThrow();
  });

  test('array bounds: empty and oversized source_refs both map to source_refs invalid', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [];
          }),
        ),
      ),
    ).toEqual({ message: 'source_refs invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = Array.from({ length: 65 }, (_, index) => makeSource({ source_id: `source-${index}` }));
          }),
        ),
      ),
    ).toEqual({ message: 'source_refs invalid', code: DEFAULT });

    // the upper bound is exclusive at 65 but 64 dense sources pass the bound gate
    const sixtyFour = Array.from({ length: 64 }, (_, index) =>
      makeSource({ source_id: `source-${index}`, title: `Source ${index}` }),
    );

    expect(() =>
      runResult(
        makeResult((r) => {
          r.source_refs = sixtyFour;
          // keep the finding membership satisfiable against the widened source set
          r.findings = [makeFinding({ source_ids: ['source-0'] })];
          r.options = [makeOption({ evidence_refs: ['source-0'] })];
          r.recommendation = {
            option_id: 'research-option',
            rationale: 'The source supports preserving the format.',
            evidence_refs: ['source-0'],
          };
        }),
      ),
    ).not.toThrow();
  });

  test('dense-array gate precedes the per-item loop', () => {
    const sparse: unknown[] = [];

    sparse[2] = makeSource({ source_id: 'source-sparse' });

    // the digest is computed over a dense body first; the density gate fires before the digest gate, so the
    // stale digest never surfaces (recordDigest cannot canonicalize a sparse array)
    const row = makeResult();

    row.source_refs = sparse;

    expect(capture(() => runResult(row))).toEqual({
      message: 'source_refs contains sparse holes',
      code: ARRAY,
    });
  });

  test('a non-record source item fails the asRecord gate', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = ['source-1'];
          }),
        ),
      ),
    ).toEqual({ message: 'source ref must be a plain object', code: SCHEMA });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [null];
          }),
        ),
      ),
    ).toEqual({ message: 'source ref must be a plain object', code: SCHEMA });
  });

  test('exact key set rejects an unsupported source field', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [makeSource({ unsupported_field: true })];
          }),
        ),
      ),
    ).toEqual({ message: 'source ref contains unsupported fields', code: SCHEMA });
  });

  test('source_id pattern corruption maps to source_id invalid before the cross-field gates', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [makeSource({ source_id: 'Bad Id' })];
          }),
        ),
      ),
    ).toEqual({ message: 'source_id invalid', code: DEFAULT });

    // the head stage fires source_id before the locator whitespace gate
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [makeSource({ source_id: 'Bad Id', locator: ' leading space' })];
          }),
        ),
      ),
    ).toEqual({ message: 'source_id invalid', code: DEFAULT });
  });

  test('source_kind enum corruption maps to source_kind invalid', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [makeSource({ source_kind: 'bogus' })];
          }),
        ),
      ),
    ).toEqual({ message: 'source_kind invalid', code: DEFAULT });
  });

  test('locator text-bound corruption maps to source locator invalid', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [makeSource({ locator: '' })];
          }),
        ),
      ),
    ).toEqual({ message: 'source locator invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [makeSource({ locator: 'x'.repeat(2049) })];
          }),
        ),
      ),
    ).toEqual({ message: 'source locator invalid', code: DEFAULT });
  });

  test('locator privacy corruption maps to source locator contains sensitive material', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [makeSource({ locator: 'repository://api_key=secret123' })];
          }),
        ),
      ),
    ).toEqual({ message: 'source locator contains sensitive material', code: PRIVACY });
  });

  test('locator surrounding whitespace is a distinct cross-field gate', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [makeSource({ locator: ' repository://current/source' })];
          }),
        ),
      ),
    ).toEqual({ message: 'source locator contains surrounding whitespace', code: WVP_LOCATOR });
  });

  test('an http locator must be typed external', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [makeSource({ locator: 'http://example.com/a' })];
          }),
        ),
      ),
    ).toEqual({ message: 'external URL source must be typed external', code: WVP_TYPE });

    // an internal non-http locator is unaffected
    expect(() =>
      runResult(
        makeResult((r) => {
          r.source_refs = [makeSource({ locator: 'ftp://example.com/a' })];
        }),
      ),
    ).not.toThrow();
  });

  test('an external locator must be a valid HTTPS URL', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [
              makeExternalSource({ locator: 'http://example.com/research', independence_group: 'group-a' }),
            ];
          }),
        ),
      ),
    ).toEqual({ message: 'external source locator must be a valid HTTPS URL', code: WVP_LOCATOR });

    // a username-only locator passes the privacy gate and trips the username check in the URL validation
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [
              makeExternalSource({ locator: 'https://user@example.com/research', independence_group: 'group-a' }),
            ];
          }),
        ),
      ),
    ).toEqual({ message: 'external source locator must be a valid HTTPS URL', code: WVP_LOCATOR });

    // a user:password locator trips the privacy gate before the URL validation ever runs
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [
              makeExternalSource({ locator: 'https://user:pass@example.com/research', independence_group: 'group-a' }),
            ];
          }),
        ),
      ),
    ).toEqual({ message: 'source locator contains sensitive material', code: PRIVACY });
  });

  test('external locators must be distinct', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [
              makeExternalSource({ source_id: 'source-ext-1', independence_group: 'group-a' }),
              makeExternalSource({ source_id: 'source-ext-2', independence_group: 'group-b' }),
            ].map((source) => ({ ...source, locator: 'https://example.com/research' }));
          }),
        ),
      ),
    ).toEqual({ message: 'external source locators must be distinct', code: WVP_INDEPENDENCE });
  });

  test('external independence_group is required and distinct', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [makeExternalSource({ independence_group: null })];
          }),
        ),
      ),
    ).toEqual({ message: 'external source independence_group is required', code: WVP_INDEPENDENCE });

    // distinct locators clear the locator gate so the group-distinctness gate is the one that fires
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [
              makeExternalSource({
                source_id: 'source-ext-1',
                locator: 'https://example.com/one',
                independence_group: 'group-a',
              }),
              makeExternalSource({
                source_id: 'source-ext-2',
                locator: 'https://example.com/two',
                independence_group: 'group-a',
              }),
            ];
          }),
        ),
      ),
    ).toEqual({ message: 'external source independence groups must be distinct', code: WVP_INDEPENDENCE });
  });

  test('internal independence_group is validated but not required', () => {
    // an internal source with a valid independence_group passes
    expect(() =>
      runResult(
        makeResult((r) => {
          r.source_refs = [makeSource({ independence_group: 'group-a' })];
        }),
      ),
    ).not.toThrow();

    // an internal source with an oversized independence_group fails the optional-text gate
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [makeSource({ independence_group: 'x'.repeat(257) })];
          }),
        ),
      ),
    ).toEqual({ message: 'source independence_group invalid', code: DEFAULT });
  });

  test('duplicate source_id fires the uniqueness gate after the cross-field gates', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [
              makeSource({ source_id: 'source-1', title: 'First' }),
              makeSource({ source_id: 'source-1', title: 'Second' }),
            ];
          }),
        ),
      ),
    ).toEqual({ message: 'source refs contain duplicate source_id', code: DEFAULT });

    // the uniqueness gate fires before the tail title gate: a duplicate plus a bad title still reports the duplicate
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [
              makeSource({ source_id: 'source-1', title: 'First' }),
              makeSource({ source_id: 'source-1', title: '' }),
            ];
          }),
        ),
      ),
    ).toEqual({ message: 'source refs contain duplicate source_id', code: DEFAULT });
  });

  test('tail title corruption maps after the uniqueness gate', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [makeSource({ title: '' })];
          }),
        ),
      ),
    ).toEqual({ message: 'source title invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [makeSource({ title: 'x'.repeat(513) })];
          }),
        ),
      ),
    ).toEqual({ message: 'source title invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [makeSource({ title: 'token=abcdef123456' })];
          }),
        ),
      ),
    ).toEqual({ message: 'source title contains sensitive material', code: PRIVACY });
  });

  test('tail claim corruption maps after the title gate', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [makeSource({ claim: '' })];
          }),
        ),
      ),
    ).toEqual({ message: 'source claim invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [makeSource({ claim: 'x'.repeat(4097) })];
          }),
        ),
      ),
    ).toEqual({ message: 'source claim invalid', code: DEFAULT });

    // claim privacy fires after a valid title
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [makeSource({ claim: 'api_key=secret123' })];
          }),
        ),
      ),
    ).toEqual({ message: 'source claim contains sensitive material', code: PRIVACY });
  });

  test('retrieved_at date corruption maps with the legacy message and code', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [makeSource({ retrieved_at: 'not-a-timestamp' })];
          }),
        ),
      ),
    ).toEqual({ message: 'source retrieved_at invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [makeSource({ retrieved_at: futureTimestamp() })];
          }),
        ),
      ),
    ).toEqual({ message: 'source retrieved_at is in the future', code: TIMESTAMP });
  });

  test('version_or_date optional-text corruption maps after the retrieved_at gate', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [makeSource({ version_or_date: '' })];
          }),
        ),
      ),
    ).toEqual({ message: 'source version_or_date invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [makeSource({ version_or_date: 'x'.repeat(257) })];
          }),
        ),
      ),
    ).toEqual({ message: 'source version_or_date invalid', code: DEFAULT });

    // version_or_date privacy fires after a valid retrieved_at
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [makeSource({ version_or_date: 'secret=abcdef123456' })];
          }),
        ),
      ),
    ).toEqual({ message: 'source version_or_date contains sensitive material', code: PRIVACY });

    // a null version_or_date is accepted (optional)
    expect(() =>
      runResult(
        makeResult((r) => {
          r.source_refs = [makeSource({ version_or_date: null })];
        }),
      ),
    ).not.toThrow();
  });

  test('digest hash corruption maps to source digest invalid', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [makeSource({ digest: 'not-a-digest' })];
          }),
        ),
      ),
    ).toEqual({ message: 'source digest invalid', code: DEFAULT });

    // a null digest is accepted (optional)
    expect(() =>
      runResult(
        makeResult((r) => {
          r.source_refs = [makeSource({ digest: null })];
        }),
      ),
    ).not.toThrow();

    // a valid digest passes
    expect(() =>
      runResult(
        makeResult((r) => {
          r.source_refs = [makeSource({ digest: 'a'.repeat(64) })];
        }),
      ),
    ).not.toThrow();
  });

  test('sourceIds membership semantics flow from the delegate return value', () => {
    // a finding referencing a source that validateSources did not collect fails membership
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.findings = [makeFinding({ source_ids: ['source-unknown'] })];
          }),
        ),
      ),
    ).toEqual({ message: 'finding references unknown source', code: DEFAULT });

    // a valid source satisfies membership
    expect(() => runResult(makeResult())).not.toThrow();
  });

  test('the sources delegate fires after activation and before the findings block', () => {
    // activation fires before the sources delegate
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.instruction_activation = makeActivation({ risk: 'extreme' });
            r.source_refs = [];
          }),
        ),
      ),
    ).toEqual({ message: 'research instruction activation risk invalid', code: DEFAULT });

    // the sources delegate fires before the findings block
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [];
            r.findings = [makeFinding({ finding_id: '' })];
          }),
        ),
      ),
    ).toEqual({ message: 'source_refs invalid', code: DEFAULT });
  });

  test('cross-field precedence: head gates precede tail gates across items', () => {
    // item 0 has a bad source_id (head), item 1 has a bad title (tail); the head gate on item 0 fires first
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [
              makeSource({ source_id: 'Bad', title: 'First' }),
              makeSource({ source_id: 'source-2', title: '' }),
            ];
          }),
        ),
      ),
    ).toEqual({ message: 'source_id invalid', code: DEFAULT });

    // item 0 valid head but bad title, item 1 duplicate source_id: item 0's title fires first
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [
              makeSource({ source_id: 'source-1', title: '' }),
              makeSource({ source_id: 'source-1', title: 'Second' }),
            ];
          }),
        ),
      ),
    ).toEqual({ message: 'source title invalid', code: DEFAULT });
  });

  test('success path re-checks tail privacy after the schema passes', () => {
    // a digest that is a valid hex string but the title carries sensitive material: the schema passes the digest,
    // the success-path privacy re-check fires on the title
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [makeSource({ digest: 'a'.repeat(64), title: 'client_secret=abc12345' })];
          }),
        ),
      ),
    ).toEqual({ message: 'source title contains sensitive material', code: PRIVACY });
  });
});
