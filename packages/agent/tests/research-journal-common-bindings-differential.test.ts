/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/no-known-value-widening -- golden fixture rows are deliberately corruptible shape carriers */
import { describe, expect, test } from 'bun:test';
import { recordDigest, validateResult, validateSynthesis, type JsonRecord } from '../src/research-journal-contract.ts';

const DEFAULT = 'GAP-RESEARCH-DECISION-001';
const SCHEMA = 'GAP-RESEARCH-DECISION-SCHEMA-001';
const PRIVACY = 'GAP-RESEARCH-DECISION-PRIVACY-001';
const TIMESTAMP = 'GAP-RESEARCH-DECISION-TIMESTAMP-001';
const SECURITY = 'GAP-RESEARCH-DECISION-SECURITY-001';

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
    use_id: 'use-common-bindings-harness',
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

// recomputes the result digest over the mutated row so success-path tests reach the field under test
function reDigest(row: Record<string, unknown>): Record<string, unknown> {
  const base = { ...row };

  delete base.digest;
  // SAFETY: the fixture rows are built from JSON-shaped literals by construction; the cast only satisfies the recordDigest parameter type.
  row.digest = recordDigest(base as JsonRecord);

  return row;
}

// validateResult is exported and drives validateCommonBindings with includeQuestion=true; the harness corrupts rows and casts them in
function runResult(row: Record<string, unknown>): void {
  // SAFETY: the fixture rows are built from JSON-shaped literals by construction; the cast only satisfies the validateResult parameter type.
  validateResult(row as JsonRecord);
}

function makeResultRef(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    result_id: 'fixture-research-result',
    digest: 'a'.repeat(64),
    ...overrides,
  };
}

function makeSynthesisFinding(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    finding_id: 'finding-1',
    statement: 'Preserve the current file format.',
    source_refs: ['source-1'],
    evidence_class: 'Static',
    status: 'confirmed',
    ...overrides,
  };
}

function makeSynthesisBody(mutate?: (row: Record<string, unknown>) => void): Record<string, unknown> {
  const stamp = timestamp();

  const body: Record<string, unknown> = {
    schema: 'ResearchSynthesis/v1',
    bundle_id: 'fixture-research-synthesis',
    work_item_id: 'work-item-1',
    source_revision: 'rev-1',
    scope_id: 'synthesis-scope',
    topic: 'Current source requirements',
    result_refs: [makeResultRef()],
    findings: [makeSynthesisFinding()],
    uncertainties: [],
    conflicts: [],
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

function makeSynthesis(mutate?: (row: Record<string, unknown>) => void): Record<string, unknown> {
  const body = makeSynthesisBody(mutate);

  // SAFETY: the fixture rows are built from JSON-shaped literals by construction; the cast only satisfies the recordDigest parameter type.
  return { ...body, digest: recordDigest(body as JsonRecord) };
}

// validateSynthesis is exported and drives validateCommonBindings with includeQuestion=false; the harness corrupts rows and casts them in
function runSynthesis(row: Record<string, unknown>): void {
  // SAFETY: the fixture rows are built from JSON-shaped literals by construction; the cast only satisfies the validateSynthesis parameter type.
  validateSynthesis(row as JsonRecord);
}

function sparseIdList(value: string): unknown[] {
  const rows: unknown[] = [];

  rows[2] = value;

  return rows;
}

function idList(maximum: number): unknown[] {
  return Array.from({ length: maximum }, (_, index) => `id-${index}`);
}

// the delegate fires identically for every strings-owned id list; the matrix runs over all four names
const ID_LIST_FIELDS = ['br_ids', 'sr_ids', 'ac_ids', 'gap_ids'] as const;

describe('validateCommonBindings valid pass-through (both flag values)', () => {
  test('valid result passes through and does not mutate the record (flag=true)', () => {
    const row = makeResult();
    const before = JSON.stringify(row);

    expect(() => runResult(row)).not.toThrow();
    expect(JSON.stringify(row)).toBe(before);
  });

  test('valid synthesis passes through and does not mutate the record (flag=false)', () => {
    const row = makeSynthesis();
    const before = JSON.stringify(row);

    expect(() => runSynthesis(row)).not.toThrow();
    expect(JSON.stringify(row)).toBe(before);
  });

  test('own text fields accept their exact maxima without tightening (flag=true)', () => {
    const row = makeResult((r) => {
      r.work_item_id = 'w'.repeat(256);
      r.source_revision = 'r'.repeat(2048);
      r.scope_id = 's'.repeat(512);
      r.contour = 'c'.repeat(512);
      r.topic = 't'.repeat(512);
      r.objective = 'o'.repeat(4096);
      r.question = 'q'.repeat(4096);
      // the blocked-status completeness gate cross-checks question against required_questions
      r.completeness = makeCompleteness({
        required_questions: ['q'.repeat(4096)],
        missing_questions: ['q'.repeat(4096)],
      });
    });

    expect(() => runResult(reDigest(row))).not.toThrow();
  });

  test('id lists accept 32 items and 512-character entries without tightening', () => {
    const row = makeResult((r) => {
      r.br_ids = idList(32);
      r.sr_ids = Array.from({ length: 32 }, (_, index) => `sr-${index}`);
      r.ac_ids = Array.from({ length: 32 }, (_, index) => `ac-${index}`);
      r.gap_ids = Array.from({ length: 32 }, (_, index) => `gap-${index}`);
    });

    expect(() => runResult(reDigest(row))).not.toThrow();

    const entryRow = makeResult((r) => {
      r.br_ids = ['e'.repeat(512)];
    });

    expect(() => runResult(reDigest(entryRow))).not.toThrow();
  });

  test('empty id lists are accepted (minimum 0)', () => {
    const row = makeResult();

    expect(() => runResult(reDigest(row))).not.toThrow();
  });
});

describe('validateCommonBindings own text-field gates (flag=true via validateResult)', () => {
  const textFields: ReadonlyArray<{ field: string; maximum: number }> = [
    { field: 'work_item_id', maximum: 256 },
    { field: 'source_revision', maximum: 2048 },
    { field: 'scope_id', maximum: 512 },
    { field: 'contour', maximum: 512 },
    { field: 'topic', maximum: 512 },
    { field: 'objective', maximum: 4096 },
    { field: 'question', maximum: 4096 },
  ];

  for (const { field, maximum } of textFields) {
    test(`${field} rejects non-strings, blanks, over-maximum and CRLF values in legacy order`, () => {
      for (const bad of [5, null, true, '', '   ', 'a'.repeat(maximum + 1), 'line\nbreak', 'line\r\nbreak']) {
        expect(
          capture(() =>
            runResult(
              makeResult((r) => {
                r[field] = bad;
              }),
            ),
          ),
        ).toEqual({ message: `${field} invalid`, code: DEFAULT });
      }
    });

    test(`${field} rejects sensitive material with the privacy code`, () => {
      expect(
        capture(() =>
          runResult(
            makeResult((r) => {
              r[field] = 'agent password: hunter2';
            }),
          ),
        ),
      ).toEqual({ message: `${field} contains sensitive material`, code: PRIVACY });
    });
  }

  test('work_item_id accepts its exact maximum and rejects one character over', () => {
    expect(() =>
      runResult(
        reDigest(
          makeResult((r) => {
            r.work_item_id = 'w'.repeat(256);
          }),
        ),
      ),
    ).not.toThrow();

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.work_item_id = 'w'.repeat(257);
          }),
        ),
      ),
    ).toEqual({ message: 'work_item_id invalid', code: DEFAULT });
  });
});

describe('validateCommonBindings id-list gates (flag=true via validateResult)', () => {
  for (const field of ID_LIST_FIELDS) {
    test(`${field} rejects non-arrays, over-length lists and bad items`, () => {
      for (const bad of ['not-an-array', {}, 5, null, idList(33), [5], [''], ['   '], ['e'.repeat(513)], ['a\nb']]) {
        expect(
          capture(() =>
            runResult(
              makeResult((r) => {
                r[field] = bad;
              }),
            ),
          ),
        ).toEqual({ message: `${field} invalid`, code: DEFAULT });
      }
    });

    test(`${field} rejects sparse carriers (density gate)`, () => {
      // the sparse body skips the digest: canonicalization rejects sparse arrays at fixture time, and the delegate fires before the digest tail anyway
      expect(
        capture(() =>
          runResult(
            makeResultBody((r) => {
              r[field] = sparseIdList('br-x');
            }),
          ),
        ),
      ).toEqual({ message: `${field} invalid`, code: DEFAULT });
    });

    test(`${field} rejects sensitive items with the invalid message, not the privacy code`, () => {
      expect(
        capture(() =>
          runResult(
            makeResult((r) => {
              r[field] = ['agent password: hunter2'];
            }),
          ),
        ),
      ).toEqual({ message: `${field} invalid`, code: DEFAULT });
    });

    test(`${field} rejects duplicates with the duplicates message`, () => {
      expect(
        capture(() =>
          runResult(
            makeResult((r) => {
              r[field] = ['dup', 'dup'];
            }),
          ),
        ),
      ).toEqual({ message: `${field} contains duplicates`, code: DEFAULT });
    });

    test(`${field} accepts its exact maximum entry length`, () => {
      expect(() =>
        runResult(
          reDigest(
            makeResult((r) => {
              r[field] = ['e'.repeat(512)];
            }),
          ),
        ),
      ).not.toThrow();
    });
  }
});

describe('validateCommonBindings actor, pointer, date and ordering gates (flag=true)', () => {
  test('actor rejects structural failures and sensitive material', () => {
    for (const bad of [5, null, '', '   ', 'a'.repeat(257), 'a\nb']) {
      expect(
        capture(() =>
          runResult(
            makeResult((r) => {
              r.actor = bad;
            }),
          ),
        ),
      ).toEqual({ message: 'actor invalid', code: DEFAULT });
    }

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.actor = 'operator token: abc12345';
          }),
        ),
      ),
    ).toEqual({ message: 'actor contains sensitive material', code: PRIVACY });
  });

  test('pointer rejects structural failures, unsafe paths and sensitive material', () => {
    for (const bad of [5, null, '', '   ', 'a'.repeat(513), 'a\nb']) {
      expect(
        capture(() =>
          runResult(
            makeResult((r) => {
              r.pointer = bad;
            }),
          ),
        ),
      ).toEqual({ message: 'pointer invalid', code: DEFAULT });
    }

    for (const bad of ['/etc/passwd', 'C:\\secrets', '../secret', 'a/b/../c', 'docs/a:b', './WORK.md']) {
      expect(
        capture(() =>
          runResult(
            makeResult((r) => {
              r.pointer = bad;
            }),
          ),
        ),
      ).toEqual({ message: 'pointer unsafe', code: SECURITY });
    }

    // '=' is the only sensitive delimiter that survives the unsafe gate (':' is already unsafe)
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.pointer = 'docs/token=abc';
          }),
        ),
      ),
    ).toEqual({ message: 'pointer contains sensitive material', code: PRIVACY });
  });

  test('created_at and updated_at reject structural failures, malformed stamps and future stamps', () => {
    for (const field of ['created_at', 'updated_at'] as const) {
      for (const bad of [5, null, '', '   ', 'a'.repeat(65), 'a\nb', 'not-a-date', '2020-13-45T00:00:00Z']) {
        expect(
          capture(() =>
            runResult(
              makeResult((r) => {
                r[field] = bad;
              }),
            ),
          ),
        ).toEqual({ message: `${field} invalid`, code: DEFAULT });
      }

      expect(
        capture(() =>
          runResult(
            makeResult((r) => {
              r[field] = futureTimestamp();
            }),
          ),
        ),
      ).toEqual({ message: `${field} is in the future`, code: TIMESTAMP });
    }
  });

  test('updated_at precedes created_at fires the ordering gate', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.created_at = new Date(Date.now() - 60_000).toISOString();
            r.updated_at = new Date(Date.now() - 120_000).toISOString();
          }),
        ),
      ),
    ).toEqual({ message: 'updated_at precedes created_at', code: DEFAULT });
  });
});

describe('validateCommonBindings legacy field order and wrapper precedence (flag=true)', () => {
  test('the first failing own field in legacy order fires', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.work_item_id = 5;
            r.scope_id = 5;
          }),
        ),
      ),
    ).toEqual({ message: 'work_item_id invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.contour = 5;
            r.topic = 5;
          }),
        ),
      ),
    ).toEqual({ message: 'contour invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.topic = 5;
            r.br_ids = 'x';
          }),
        ),
      ),
    ).toEqual({ message: 'topic invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.gap_ids = ['dup', 'dup'];
            r.actor = 5;
          }),
        ),
      ),
    ).toEqual({ message: 'gap_ids contains duplicates', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.actor = 5;
            r.pointer = '/etc/passwd';
          }),
        ),
      ),
    ).toEqual({ message: 'actor invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.pointer = '/etc/passwd';
            r.created_at = 'not-a-date';
          }),
        ),
      ),
    ).toEqual({ message: 'pointer unsafe', code: SECURITY });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.created_at = 'not-a-date';
            r.updated_at = 'not-a-date';
          }),
        ),
      ),
    ).toEqual({ message: 'created_at invalid', code: DEFAULT });
  });

  test('a privacy failure in an earlier field precedes a structural failure in a later field', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.work_item_id = 'agent password: hunter2';
            r.topic = 5;
          }),
        ),
      ),
    ).toEqual({ message: 'work_item_id contains sensitive material', code: PRIVACY });

    // the reverse order: the earlier structural failure still fires before the later privacy failure
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.contour = 5;
            r.topic = 'agent password: hunter2';
          }),
        ),
      ),
    ).toEqual({ message: 'contour invalid', code: DEFAULT });
  });

  test('the future-stamp gate precedes the ordering gate', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.created_at = futureTimestamp();
            r.updated_at = new Date(Date.now() - 120_000).toISOString();
          }),
        ),
      ),
    ).toEqual({ message: 'created_at is in the future', code: TIMESTAMP });
  });

  test('wrapper gates precede the delegate; readiness mapping follows it', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.schema = 'ResearchResult/v2';
            r.work_item_id = 5;
          }),
        ),
      ),
    ).toEqual({ message: 'ResearchResult schema invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.extra = true;
            r.work_item_id = 5;
          }),
        ),
      ),
    ).toEqual({ message: 'ResearchResult contains unsupported fields', code: SCHEMA });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.result_id = 'BAD ID';
            r.work_item_id = 5;
          }),
        ),
      ),
    ).toEqual({ message: 'result_id invalid', code: DEFAULT });

    // the delegate fires before the readiness mapping issue
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.readiness = 'unknown';
            r.topic = 5;
          }),
        ),
      ),
    ).toEqual({ message: 'topic invalid', code: DEFAULT });

    // and before the wrapper digest tail: the digest is corrupted after the fixture computes it
    const digestRow = makeResult((r) => {
      r.topic = 5;
    });

    digestRow.digest = 'c'.repeat(64);

    expect(capture(() => runResult(digestRow))).toEqual({ message: 'topic invalid', code: DEFAULT });
  });
});

describe('validateCommonBindings flag=false stage (via validateSynthesis)', () => {
  test('topic is still checked when includeQuestion is false', () => {
    for (const bad of [5, null, '', '   ', 't'.repeat(513), 'a\nb']) {
      expect(
        capture(() =>
          runSynthesis(
            makeSynthesis((r) => {
              r.topic = bad;
            }),
          ),
        ),
      ).toEqual({ message: 'topic invalid', code: DEFAULT });
    }

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.topic = 'agent password: hunter2';
          }),
        ),
      ),
    ).toEqual({ message: 'topic contains sensitive material', code: PRIVACY });
  });

  test('contour, objective and question are not part of the synthesis contract, so flag=false cannot check them', () => {
    // adding any question-stage field trips the wrapper exactKeys gate first: the field never reaches the delegate
    for (const field of ['contour', 'objective', 'question'] as const) {
      expect(
        capture(() =>
          runSynthesis(
            makeSynthesis((r) => {
              r[field] = 'surprise';
            }),
          ),
        ),
      ).toEqual({ message: 'ResearchSynthesis contains unsupported fields', code: SCHEMA });
    }
  });

  test('the shared binding fields fire identically on the synthesis path', () => {
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.work_item_id = 5;
          }),
        ),
      ),
    ).toEqual({ message: 'work_item_id invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.source_revision = 'r'.repeat(2049);
          }),
        ),
      ),
    ).toEqual({ message: 'source_revision invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.scope_id = 'agent password: hunter2';
          }),
        ),
      ),
    ).toEqual({ message: 'scope_id contains sensitive material', code: PRIVACY });

    for (const field of ID_LIST_FIELDS) {
      expect(
        capture(() =>
          runSynthesis(
            makeSynthesis((r) => {
              r[field] = ['dup', 'dup'];
            }),
          ),
        ),
      ).toEqual({ message: `${field} contains duplicates`, code: DEFAULT });

      expect(
        capture(() =>
          runSynthesis(
            makeSynthesis((r) => {
              r[field] = ['agent password: hunter2'];
            }),
          ),
        ),
      ).toEqual({ message: `${field} invalid`, code: DEFAULT });
    }

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.actor = 'operator token: abc12345';
          }),
        ),
      ),
    ).toEqual({ message: 'actor contains sensitive material', code: PRIVACY });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.pointer = '/etc/passwd';
          }),
        ),
      ),
    ).toEqual({ message: 'pointer unsafe', code: SECURITY });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.created_at = futureTimestamp();
          }),
        ),
      ),
    ).toEqual({ message: 'created_at is in the future', code: TIMESTAMP });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.created_at = new Date(Date.now() - 60_000).toISOString();
            r.updated_at = new Date(Date.now() - 120_000).toISOString();
          }),
        ),
      ),
    ).toEqual({ message: 'updated_at precedes created_at', code: DEFAULT });
  });

  test('synthesis wrapper gates precede the delegate; readiness mapping follows it', () => {
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.schema = 'ResearchSynthesis/v2';
            r.topic = 5;
          }),
        ),
      ),
    ).toEqual({ message: 'ResearchSynthesis schema invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.extra = true;
            r.topic = 5;
          }),
        ),
      ),
    ).toEqual({ message: 'ResearchSynthesis contains unsupported fields', code: SCHEMA });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.bundle_id = 'BAD ID';
            r.topic = 5;
          }),
        ),
      ),
    ).toEqual({ message: 'bundle_id invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.readiness = 'unknown';
            r.topic = 5;
          }),
        ),
      ),
    ).toEqual({ message: 'topic invalid', code: DEFAULT });
  });
});
