import { describe, expect, test } from 'bun:test';
import { type JsonRecord, validateResult as runResult } from '../src/research-journal-contract.ts';
import {
  capture,
  journalRecords,
  makeFinding,
  makeSource,
  makeOption,
  makeBlockedCompleteness as makeCompleteness,
} from './helpers/research-journal-records.ts';

const DEFAULT = 'GAP-RESEARCH-DECISION-001';
const SCHEMA = 'GAP-RESEARCH-DECISION-SCHEMA-001';
const PRIVACY = 'GAP-RESEARCH-DECISION-PRIVACY-001';
const ARRAY = 'GAP-RESEARCH-DECISION-ARRAY-001';
const TIMESTAMP = 'GAP-RESEARCH-DECISION-TIMESTAMP-001';
const WVP_LOCATOR = 'GAP-WVP-SOURCE-LOCATOR-001';
const WVP_TYPE = 'GAP-WVP-SOURCE-TYPE-001';
const WVP_INDEPENDENCE = 'GAP-WVP-INDEPENDENCE-001';
const { makeResult, makeActivation } = journalRecords('use-sources-harness', 'blocked');

function futureTimestamp(): string {
  return new Date(Date.now() + 600_000).toISOString();
}

function makeExternalSource(overrides: JsonRecord = {}) {
  return makeSource({
    source_id: 'source-ext',
    source_kind: 'external',
    locator: 'https://example.com/research',
    title: 'External source',
    claim: 'The external source corroborates the requirement.',
    independence_group: 'group-a',
    ...overrides,
  });
}

describe('validateSources differential via the validateResult wrapper', () => {
  type Source = ReturnType<typeof makeSource>;

  function rejectSources(sources: (Source | string | null)[], message: string, code: string) {
    const row = makeResult((r) => {
      r.source_refs = sources;
    });

    expect(capture(() => runResult(row))).toEqual({ message, code });
  }

  function acceptSource(overrides: Source) {
    const row = makeResult((r) => {
      r.source_refs = [makeSource(overrides)];
    });

    expect(() => runResult(row)).not.toThrow();
  }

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
    rejectSources([], 'source_refs invalid', DEFAULT);

    rejectSources(
      Array.from({ length: 65 }, (_, index) => makeSource({ source_id: `source-${index}` })),
      'source_refs invalid',
      DEFAULT,
    );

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
    const sparse: Source[] = [];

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
    rejectSources(['source-1'], 'source ref must be a plain object', SCHEMA);

    rejectSources([null], 'source ref must be a plain object', SCHEMA);
  });

  type SourceFailure = [overrides: Source, message: string, code: string];

  test.each<[string, SourceFailure[]]>([
    [
      'exact key set rejects an unsupported source field',
      [[{ unsupported_field: true }, 'source ref contains unsupported fields', SCHEMA]],
    ],
    [
      'source_id pattern corruption maps to source_id invalid before the cross-field gates',
      [
        [{ source_id: 'Bad Id' }, 'source_id invalid', DEFAULT],
        [{ source_id: 'Bad Id', locator: ' leading space' }, 'source_id invalid', DEFAULT],
      ],
    ],
    [
      'source_kind enum corruption maps to source_kind invalid',
      [[{ source_kind: 'bogus' }, 'source_kind invalid', DEFAULT]],
    ],
    [
      'locator text-bound corruption maps to source locator invalid',
      [
        [{ locator: '' }, 'source locator invalid', DEFAULT],
        [{ locator: 'x'.repeat(2049) }, 'source locator invalid', DEFAULT],
      ],
    ],
    [
      'locator privacy corruption maps to source locator contains sensitive material',
      [[{ locator: 'repository://api_key=secret123' }, 'source locator contains sensitive material', PRIVACY]],
    ],
    [
      'locator surrounding whitespace is a distinct cross-field gate',
      [[{ locator: ' repository://current/source' }, 'source locator contains surrounding whitespace', WVP_LOCATOR]],
    ],
    [
      'tail title corruption maps after the uniqueness gate',
      [
        [{ title: '' }, 'source title invalid', DEFAULT],
        [{ title: 'x'.repeat(513) }, 'source title invalid', DEFAULT],
        [{ title: 'token=abcdef123456' }, 'source title contains sensitive material', PRIVACY],
      ],
    ],
    [
      'tail claim corruption maps after the title gate',
      [
        [{ claim: '' }, 'source claim invalid', DEFAULT],
        [{ claim: 'x'.repeat(4097) }, 'source claim invalid', DEFAULT],
        [{ claim: 'api_key=secret123' }, 'source claim contains sensitive material', PRIVACY],
      ],
    ],
    [
      'success path re-checks tail privacy after the schema passes',
      [
        [
          { digest: 'a'.repeat(64), title: 'client_secret=abc12345' },
          'source title contains sensitive material',
          PRIVACY,
        ],
      ],
    ],
  ])('%s', (_title, checks) => {
    for (const [overrides, message, code] of checks) rejectSources([makeSource(overrides)], message, code);
  });

  test('an http locator must be typed external', () => {
    rejectSources(
      [makeSource({ locator: 'http://example.com/a' })],
      'external URL source must be typed external',
      WVP_TYPE,
    );

    // an internal non-http locator is unaffected
    acceptSource({ locator: 'ftp://example.com/a' });
  });

  test('an external locator must be a valid HTTPS URL', () => {
    rejectSources(
      [makeExternalSource({ locator: 'http://example.com/research', independence_group: 'group-a' })],
      'external source locator must be a valid HTTPS URL',
      WVP_LOCATOR,
    );

    // a username-only locator passes the privacy gate and trips the username check in the URL validation
    rejectSources(
      [makeExternalSource({ locator: 'https://user@example.com/research', independence_group: 'group-a' })],
      'external source locator must be a valid HTTPS URL',
      WVP_LOCATOR,
    );

    // a user:password locator trips the privacy gate before the URL validation ever runs
    rejectSources(
      [makeExternalSource({ locator: 'https://user:pass@example.com/research', independence_group: 'group-a' })],
      'source locator contains sensitive material',
      PRIVACY,
    );
  });

  test('external locators must be distinct', () => {
    rejectSources(
      [
        makeExternalSource({ source_id: 'source-ext-1', independence_group: 'group-a' }),
        makeExternalSource({ source_id: 'source-ext-2', independence_group: 'group-b' }),
      ].map((source) => ({ ...source, locator: 'https://example.com/research' })),
      'external source locators must be distinct',
      WVP_INDEPENDENCE,
    );
  });

  test('external independence_group is required and distinct', () => {
    rejectSources(
      [makeExternalSource({ independence_group: null })],
      'external source independence_group is required',
      WVP_INDEPENDENCE,
    );

    // distinct locators clear the locator gate so the group-distinctness gate is the one that fires
    rejectSources(
      [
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
      ],
      'external source independence groups must be distinct',
      WVP_INDEPENDENCE,
    );
  });

  test('internal independence_group is validated but not required', () => {
    // an internal source with a valid independence_group passes
    acceptSource({ independence_group: 'group-a' });

    // an internal source with an oversized independence_group fails the optional-text gate
    rejectSources([makeSource({ independence_group: 'x'.repeat(257) })], 'source independence_group invalid', DEFAULT);
  });

  test('duplicate source_id fires the uniqueness gate after the cross-field gates', () => {
    rejectSources(
      [makeSource({ source_id: 'source-1', title: 'First' }), makeSource({ source_id: 'source-1', title: 'Second' })],
      'source refs contain duplicate source_id',
      DEFAULT,
    );

    // the uniqueness gate fires before the tail title gate: a duplicate plus a bad title still reports the duplicate
    rejectSources(
      [makeSource({ source_id: 'source-1', title: 'First' }), makeSource({ source_id: 'source-1', title: '' })],
      'source refs contain duplicate source_id',
      DEFAULT,
    );
  });

  test('retrieved_at date corruption maps with the legacy message and code', () => {
    rejectSources([makeSource({ retrieved_at: 'not-a-timestamp' })], 'source retrieved_at invalid', DEFAULT);

    rejectSources([makeSource({ retrieved_at: futureTimestamp() })], 'source retrieved_at is in the future', TIMESTAMP);
  });

  test('version_or_date optional-text corruption maps after the retrieved_at gate', () => {
    rejectSources([makeSource({ version_or_date: '' })], 'source version_or_date invalid', DEFAULT);

    rejectSources([makeSource({ version_or_date: 'x'.repeat(257) })], 'source version_or_date invalid', DEFAULT);

    // version_or_date privacy fires after a valid retrieved_at
    rejectSources(
      [makeSource({ version_or_date: 'secret=abcdef123456' })],
      'source version_or_date contains sensitive material',
      PRIVACY,
    );

    // a null version_or_date is accepted (optional)
    acceptSource({ version_or_date: null });
  });

  test('digest hash corruption maps to source digest invalid', () => {
    rejectSources([makeSource({ digest: 'not-a-digest' })], 'source digest invalid', DEFAULT);

    // a null digest is accepted (optional)
    acceptSource({ digest: null });

    // a valid digest passes
    acceptSource({ digest: 'a'.repeat(64) });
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
    rejectSources(
      [makeSource({ source_id: 'Bad', title: 'First' }), makeSource({ source_id: 'source-2', title: '' })],
      'source_id invalid',
      DEFAULT,
    );

    // item 0 valid head but bad title, item 1 duplicate source_id: item 0's title fires first
    rejectSources(
      [makeSource({ source_id: 'source-1', title: '' }), makeSource({ source_id: 'source-1', title: 'Second' })],
      'source title invalid',
      DEFAULT,
    );
  });
});
