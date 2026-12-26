import { describe, expect, test } from 'bun:test';
import {
  type JsonRecord,
  validateResult as runResult,
  validateSynthesis as runSynthesis,
} from '../src/research-journal-contract.ts';
import {
  capture,
  journalRecords,
  makeBlockedCompleteness as makeCompleteness,
} from './helpers/research-journal-records.ts';

const DEFAULT = 'GAP-RESEARCH-DECISION-001';
const SCHEMA = 'GAP-RESEARCH-DECISION-SCHEMA-001';
const PRIVACY = 'GAP-RESEARCH-DECISION-PRIVACY-001';
const TIMESTAMP = 'GAP-RESEARCH-DECISION-TIMESTAMP-001';
const SECURITY = 'GAP-RESEARCH-DECISION-SECURITY-001';
const { makeResultBody, makeResult, makeSynthesis } = journalRecords('use-common-bindings-harness', 'blocked');

function futureTimestamp(): string {
  return new Date(Date.now() + 600_000).toISOString();
}

function sparseIdList(value: string): string[] {
  const rows: string[] = [];

  rows[2] = value;

  return rows;
}

function idList(maximum: number): string[] {
  return Array.from({ length: maximum }, (_, index) => `id-${index}`);
}

const ID_LIST_FIELDS = ['br_ids', 'sr_ids', 'ac_ids', 'gap_ids'] as const;

describe('validateCommonBindings valid pass-through (both flag values)', () => {
  test.each<[string, typeof makeResult, typeof runResult]>([
    ['valid result passes through and does not mutate the record (flag=true)', makeResult, runResult],
    ['valid synthesis passes through and does not mutate the record (flag=false)', makeSynthesis, runSynthesis],
  ])('%s', (_title, make, run) => {
    const row = make();
    const before = JSON.stringify(row);

    expect(() => run(row)).not.toThrow();
    expect(JSON.stringify(row)).toBe(before);
  });

  test.each<[string, JsonRecord[]]>([
    [
      'own text fields accept their exact maxima without tightening (flag=true)',
      [
        {
          work_item_id: 'w'.repeat(256),
          source_revision: 'r'.repeat(2048),
          scope_id: 's'.repeat(512),
          contour: 'c'.repeat(512),
          topic: 't'.repeat(512),
          objective: 'o'.repeat(4096),
          question: 'q'.repeat(4096),
          // the blocked-status completeness gate cross-checks question against required_questions
          completeness: makeCompleteness({
            required_questions: ['q'.repeat(4096)],
            missing_questions: ['q'.repeat(4096)],
          }),
        },
      ],
    ],
    [
      'id lists accept 32 items and 512-character entries without tightening',
      [
        {
          br_ids: idList(32),
          sr_ids: Array.from({ length: 32 }, (_, index) => `sr-${index}`),
          ac_ids: Array.from({ length: 32 }, (_, index) => `ac-${index}`),
          gap_ids: Array.from({ length: 32 }, (_, index) => `gap-${index}`),
        },
        {
          br_ids: ['e'.repeat(512)],
        },
      ],
    ],
    ['empty id lists are accepted (minimum 0)', [{}]],
  ])('%s', (_title, cases) => {
    for (const fields of cases) {
      const row = makeResult((r) => {
        Object.assign(r, fields);
      });

      expect(() => runResult(row)).not.toThrow();
    }
  });
});

function expectResultError(fields: JsonRecord, message: string, code: string) {
  const row = makeResult((r) => {
    Object.assign(r, fields);
  });

  expect(capture(() => runResult(row))).toEqual({ message, code });
}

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
        expectResultError({ [field]: bad }, `${field} invalid`, DEFAULT);
      }
    });

    test(`${field} rejects sensitive material with the privacy code`, () => {
      expectResultError({ [field]: 'agent password: hunter2' }, `${field} contains sensitive material`, PRIVACY);
    });
  }

  test('work_item_id accepts its exact maximum and rejects one character over', () => {
    const row = makeResult((r) => {
      r.work_item_id = 'w'.repeat(256);
    });

    expect(() => runResult(row)).not.toThrow();

    expectResultError({ work_item_id: 'w'.repeat(257) }, 'work_item_id invalid', DEFAULT);
  });
});

describe('validateCommonBindings id-list gates (flag=true via validateResult)', () => {
  for (const field of ID_LIST_FIELDS) {
    test(`${field} rejects non-arrays, over-length lists and bad items`, () => {
      for (const bad of ['not-an-array', {}, 5, null, idList(33), [5], [''], ['   '], ['e'.repeat(513)], ['a\nb']]) {
        expectResultError({ [field]: bad }, `${field} invalid`, DEFAULT);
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
      expectResultError({ [field]: ['agent password: hunter2'] }, `${field} invalid`, DEFAULT);
    });

    test(`${field} rejects duplicates with the duplicates message`, () => {
      expectResultError({ [field]: ['dup', 'dup'] }, `${field} contains duplicates`, DEFAULT);
    });

    test(`${field} accepts its exact maximum entry length`, () => {
      const row = makeResult((r) => {
        r[field] = ['e'.repeat(512)];
      });

      expect(() => runResult(row)).not.toThrow();
    });
  }
});

describe('validateCommonBindings actor, pointer, date and ordering gates (flag=true)', () => {
  test('actor rejects structural failures and sensitive material', () => {
    for (const bad of [5, null, '', '   ', 'a'.repeat(257), 'a\nb']) {
      expectResultError({ actor: bad }, 'actor invalid', DEFAULT);
    }

    expectResultError({ actor: 'operator token: abc12345' }, 'actor contains sensitive material', PRIVACY);
  });

  test('pointer rejects structural failures, unsafe paths and sensitive material', () => {
    for (const bad of [5, null, '', '   ', 'a'.repeat(513), 'a\nb']) {
      expectResultError({ pointer: bad }, 'pointer invalid', DEFAULT);
    }

    for (const bad of ['/etc/passwd', 'C:\\secrets', '../secret', 'a/b/../c', 'docs/a:b', './WORK.md']) {
      expectResultError({ pointer: bad }, 'pointer unsafe', SECURITY);
    }

    // '=' is the only sensitive delimiter that survives the unsafe gate (':' is already unsafe)
    expectResultError({ pointer: 'docs/token=abc' }, 'pointer contains sensitive material', PRIVACY);
  });

  test('created_at and updated_at reject structural failures, malformed stamps and future stamps', () => {
    for (const field of ['created_at', 'updated_at'] as const) {
      for (const bad of [5, null, '', '   ', 'a'.repeat(65), 'a\nb', 'not-a-date', '2020-13-45T00:00:00Z']) {
        expectResultError({ [field]: bad }, `${field} invalid`, DEFAULT);
      }

      expectResultError({ [field]: futureTimestamp() }, `${field} is in the future`, TIMESTAMP);
    }
  });

  test('updated_at precedes created_at fires the ordering gate', () => {
    expectResultError(
      {
        created_at: new Date(Date.now() - 60_000).toISOString(),
        updated_at: new Date(Date.now() - 120_000).toISOString(),
      },
      'updated_at precedes created_at',
      DEFAULT,
    );
  });
});

describe('validateCommonBindings legacy field order and wrapper precedence (flag=true)', () => {
  test.each<[string, [JsonRecord, string, string][]]>([
    [
      'the first failing own field in legacy order fires',
      [
        [{ work_item_id: 5, scope_id: 5 }, 'work_item_id invalid', DEFAULT],

        [{ contour: 5, topic: 5 }, 'contour invalid', DEFAULT],

        [{ topic: 5, br_ids: 'x' }, 'topic invalid', DEFAULT],

        [{ gap_ids: ['dup', 'dup'], actor: 5 }, 'gap_ids contains duplicates', DEFAULT],

        [{ actor: 5, pointer: '/etc/passwd' }, 'actor invalid', DEFAULT],

        [{ pointer: '/etc/passwd', created_at: 'not-a-date' }, 'pointer unsafe', SECURITY],

        [{ created_at: 'not-a-date', updated_at: 'not-a-date' }, 'created_at invalid', DEFAULT],
      ],
    ],
    [
      'a privacy failure in an earlier field precedes a structural failure in a later field',
      [
        [{ work_item_id: 'agent password: hunter2', topic: 5 }, 'work_item_id contains sensitive material', PRIVACY],

        // the reverse order: the earlier structural failure still fires before the later privacy failure
        [{ contour: 5, topic: 'agent password: hunter2' }, 'contour invalid', DEFAULT],
      ],
    ],
    [
      'the future-stamp gate precedes the ordering gate',
      [
        [
          { created_at: futureTimestamp(), updated_at: new Date(Date.now() - 120_000).toISOString() },
          'created_at is in the future',
          TIMESTAMP,
        ],
      ],
    ],
  ])('%s', (_title, failures) => {
    for (const [fields, message, code] of failures) {
      expectResultError(fields, message, code);
    }
  });

  test('wrapper gates precede the delegate; readiness mapping follows it', () => {
    expectResultError({ schema: 'ResearchResult/v2', work_item_id: 5 }, 'ResearchResult schema invalid', DEFAULT);

    expectResultError({ extra: true, work_item_id: 5 }, 'ResearchResult contains unsupported fields', SCHEMA);

    expectResultError({ result_id: 'BAD ID', work_item_id: 5 }, 'result_id invalid', DEFAULT);

    // the delegate fires before the readiness mapping issue
    expectResultError({ readiness: 'unknown', topic: 5 }, 'topic invalid', DEFAULT);

    // and before the wrapper digest tail: the digest is corrupted after the fixture computes it
    const digestRow = makeResult((r) => {
      r.topic = 5;
    });

    digestRow.digest = 'c'.repeat(64);

    expect(capture(() => runResult(digestRow))).toEqual({ message: 'topic invalid', code: DEFAULT });
  });
});

function expectSynthesisError(fields: JsonRecord, message: string, code: string) {
  const row = makeSynthesis((r) => {
    Object.assign(r, fields);
  });

  expect(capture(() => runSynthesis(row))).toEqual({ message, code });
}

describe('validateCommonBindings flag=false stage (via validateSynthesis)', () => {
  test('topic is still checked when includeQuestion is false', () => {
    for (const bad of [5, null, '', '   ', 't'.repeat(513), 'a\nb']) {
      expectSynthesisError({ topic: bad }, 'topic invalid', DEFAULT);
    }

    expectSynthesisError({ topic: 'agent password: hunter2' }, 'topic contains sensitive material', PRIVACY);
  });

  test('contour, objective and question are not part of the synthesis contract, so flag=false cannot check them', () => {
    // adding any question-stage field trips the wrapper exactKeys gate first: the field never reaches the delegate
    for (const field of ['contour', 'objective', 'question'] as const) {
      expectSynthesisError({ [field]: 'surprise' }, 'ResearchSynthesis contains unsupported fields', SCHEMA);
    }
  });

  test('the shared binding fields fire identically on the synthesis path', () => {
    expectSynthesisError({ work_item_id: 5 }, 'work_item_id invalid', DEFAULT);

    expectSynthesisError({ source_revision: 'r'.repeat(2049) }, 'source_revision invalid', DEFAULT);

    expectSynthesisError({ scope_id: 'agent password: hunter2' }, 'scope_id contains sensitive material', PRIVACY);

    for (const field of ID_LIST_FIELDS) {
      expectSynthesisError({ [field]: ['dup', 'dup'] }, `${field} contains duplicates`, DEFAULT);

      expectSynthesisError({ [field]: ['agent password: hunter2'] }, `${field} invalid`, DEFAULT);
    }

    expectSynthesisError({ actor: 'operator token: abc12345' }, 'actor contains sensitive material', PRIVACY);

    expectSynthesisError({ pointer: '/etc/passwd' }, 'pointer unsafe', SECURITY);

    expectSynthesisError({ created_at: futureTimestamp() }, 'created_at is in the future', TIMESTAMP);

    expectSynthesisError(
      {
        created_at: new Date(Date.now() - 60_000).toISOString(),
        updated_at: new Date(Date.now() - 120_000).toISOString(),
      },
      'updated_at precedes created_at',
      DEFAULT,
    );
  });

  test('synthesis wrapper gates precede the delegate; readiness mapping follows it', () => {
    expectSynthesisError({ schema: 'ResearchSynthesis/v2', topic: 5 }, 'ResearchSynthesis schema invalid', DEFAULT);

    expectSynthesisError({ extra: true, topic: 5 }, 'ResearchSynthesis contains unsupported fields', SCHEMA);

    expectSynthesisError({ bundle_id: 'BAD ID', topic: 5 }, 'bundle_id invalid', DEFAULT);

    expectSynthesisError({ readiness: 'unknown', topic: 5 }, 'topic invalid', DEFAULT);
  });
});
