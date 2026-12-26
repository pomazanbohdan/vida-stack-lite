import { describe, expect, test } from 'bun:test';
import {
  validateRecordInstructionActivation,
  validateResult as runResult,
  type JsonRecord,
} from '../src/research-journal-contract.ts';
import { capture, journalRecords } from './helpers/research-journal-records.ts';

const DEFAULT = 'GAP-RESEARCH-DECISION-001';
const ACTIVATION = 'GAP-RESEARCH-ACTIVATION-001';
const SCHEMA = 'GAP-RESEARCH-DECISION-SCHEMA-001';
const PRIVACY = 'GAP-RESEARCH-DECISION-PRIVACY-001';

const HASH64 = 'a'.repeat(64);
const OTHER_HASH64 = 'b'.repeat(64);
const SECRET = 'token=abcd1234secret';

function runActivation(schema: string, activation: JsonRecord | null) {
  validateRecordInstructionActivation({ schema, instruction_activation: activation });
}

function runResearchActivation(overrides: JsonRecord = {}) {
  runActivation('ResearchResult/v1', makeActivation(overrides));
}

function runDecisionActivation(overrides: JsonRecord = {}) {
  runActivation('DecisionRecord/v1', makeActivation({ trigger: 'option_selection', ...overrides }));
}

function sparseDigests() {
  const items: JsonRecord[] = [];
  items[1] = { instruction_id: 'research-protocol', source_sha256: OTHER_HASH64 };

  return items;
}

const { makeResult, makeActivation } = journalRecords('use-record-activation-harness');

describe('validateRecordInstructionActivation own fields (direct drive, research label)', () => {
  test('a valid activation passes through without mutation', () => {
    const activation = makeActivation();
    const before = JSON.stringify(activation);

    expect(() => runActivation('ResearchResult/v1', activation)).not.toThrow();
    expect(JSON.stringify(activation)).toBe(before);
  });

  test('a non-record activation fires the record-shape gate', () => {
    expect(capture(() => runActivation('ResearchResult/v1', null))).toEqual({
      message: 'instruction activation must be a plain object',
      code: SCHEMA,
    });
  });

  test.each([
    ['a missing use_id key fires the use_id gate', 'use_id', 'research instruction activation use_id invalid'],
    ['a missing risk key fires the risk gate', 'risk', 'research instruction activation risk invalid'],
    [
      'a missing required_instruction_ids key fires the strings gate',
      'required_instruction_ids',
      'research instruction activation required_instruction_ids invalid',
    ],
    [
      'a missing instruction_ids key fires the strings gate',
      'instruction_ids',
      'research instruction activation instruction_ids invalid',
    ],
  ] as const)('%s', (_title, key, message) => {
    const activation = makeActivation();
    delete activation[key];

    expect(capture(() => runActivation('ResearchResult/v1', activation))).toEqual({ message, code: DEFAULT });
  });

  test.each<[string, JsonRecord, string, string]>([
    [
      'an extra activation key fires the strict key set gate',
      { extra_key: 'x' },
      'contains unsupported fields',
      SCHEMA,
    ],
    ['a non-pattern use_id fires the use_id gate', { use_id: 'Bad Use' }, 'use_id invalid', DEFAULT],
    ['an out-of-enum risk fires the risk gate', { risk: 'extreme' }, 'risk invalid', DEFAULT],
    ['an out-of-enum phase fires the activation code', { phase: 'bogus' }, 'phase invalid', ACTIVATION],
    ['an empty lane fires the lane invalid message', { lane: '' }, 'lane invalid', DEFAULT],
    ['an over-long lane fires the lane invalid message', { lane: 'x'.repeat(129) }, 'lane invalid', DEFAULT],
    ['a multiline lane fires the lane invalid message', { lane: 'a\r\nb' }, 'lane invalid', DEFAULT],
    [
      'a sensitive lane fires the distinct privacy message',
      { lane: SECRET },
      'lane contains sensitive material',
      PRIVACY,
    ],
    [
      'a research record rejects a decision-only trigger with the research label',
      { trigger: 'option_selection' },
      'trigger invalid',
      DEFAULT,
    ],
    ['an unknown trigger fires the trigger gate', { trigger: 'bogus' }, 'trigger invalid', DEFAULT],
    [
      'a malformed registry digest fires the hash gate',
      { registry_digest: 'short' },
      'registry_digest invalid',
      DEFAULT,
    ],
  ])('%s', (_title, overrides, diagnostic, code) => {
    expect(capture(() => runResearchActivation(overrides))).toEqual({
      message: 'research instruction activation ' + diagnostic,
      code,
    });
  });

  test.each<[string, JsonRecord, string, string]>([
    [
      'a non-array required_instruction_ids fires the strings gate',
      { required_instruction_ids: 'not-an-array' },
      'required_instruction_ids invalid',
      DEFAULT,
    ],
    [
      'duplicate required instruction ids fire the distinct duplicates message',
      { required_instruction_ids: ['research-protocol', 'research-protocol'] },
      'required_instruction_ids contains duplicates',
      DEFAULT,
    ],
    [
      'an over-long required instruction id folds into the single invalid message',
      { required_instruction_ids: ['x'.repeat(129)] },
      'required_instruction_ids invalid',
      DEFAULT,
    ],
    [
      'a sensitive required instruction id folds into the single invalid message',
      { required_instruction_ids: [SECRET] },
      'required_instruction_ids invalid',
      DEFAULT,
    ],
    [
      'a non-pattern required instruction id fires the per-item id delegate',
      { required_instruction_ids: ['Bad Instruction'] },
      'required instruction_id invalid',
      DEFAULT,
    ],
    [
      'an empty instruction_ids array fires the strings gate (minimum one)',
      { instruction_ids: [] },
      'instruction_ids invalid',
      DEFAULT,
    ],
    [
      'duplicate instruction ids fire the distinct duplicates message',
      {
        instruction_ids: ['research-protocol', 'research-protocol'],
        source_digests: duplicateBindings(),
      },
      'instruction_ids contains duplicates',
      DEFAULT,
    ],
    [
      'a non-pattern instruction id fires the per-item id delegate',
      { instruction_ids: ['Bad Instruction'] },
      'instruction_id invalid',
      DEFAULT,
    ],
  ])('%s', (_title, overrides, diagnostic, code) => {
    expect(capture(() => runResearchActivation(overrides))).toEqual({
      message: 'research instruction activation ' + diagnostic,
      code,
    });
  });
});

function duplicateBindings() {
  return [
    { instruction_id: 'research-protocol', source_sha256: OTHER_HASH64 },
    { instruction_id: 'research-protocol', source_sha256: HASH64 },
  ];
}

describe('validateRecordInstructionActivation source_digests block (direct drive)', () => {
  test('a missing source_digests key fires the incomplete gate', () => {
    const activation = makeActivation();
    delete activation.source_digests;

    expect(capture(() => runActivation('ResearchResult/v1', activation))).toEqual({
      message: 'research instruction activation source_digests are incomplete',
      code: ACTIVATION,
    });
  });

  test.each<[string, JsonRecord, string, string]>([
    [
      'a non-array source_digests fires the incomplete gate',
      { source_digests: null },
      'source_digests are incomplete',
      ACTIVATION,
    ],
    [
      'a source_digests length mismatch against instruction_ids fires the incomplete gate',
      {
        source_digests: duplicateBindings(),
      },
      'source_digests are incomplete',
      ACTIVATION,
    ],
    [
      'a sparse source_digests array fires the incomplete gate even at matching length',
      {
        instruction_ids: ['research-protocol', 'second-protocol'],
        source_digests: sparseDigests(),
      },
      'source_digests are incomplete',
      ACTIVATION,
    ],
    [
      'a non-record source digest fires the per-item record-shape gate',
      { source_digests: ['not-a-record'] },
      'source digest must be a plain object',
      SCHEMA,
    ],
    [
      'an extra source digest key fires the per-item strict key gate',
      {
        source_digests: [{ instruction_id: 'research-protocol', source_sha256: OTHER_HASH64, extra: 'x' }],
      },
      'source digest contains unsupported fields',
      SCHEMA,
    ],
    [
      'a non-pattern source instruction id fires the per-item id delegate',
      {
        source_digests: [{ instruction_id: 'Bad Instruction', source_sha256: OTHER_HASH64 }],
      },
      'source instruction_id invalid',
      DEFAULT,
    ],
    [
      'a duplicate source binding fires the shared binding message',
      {
        instruction_ids: ['research-protocol', 'second-protocol'],
        source_digests: duplicateBindings(),
      },
      'source binding is invalid',
      ACTIVATION,
    ],
    [
      'an unselected source instruction fires the shared binding message',
      {
        source_digests: [{ instruction_id: 'other-protocol', source_sha256: OTHER_HASH64 }],
      },
      'source binding is invalid',
      ACTIVATION,
    ],
    [
      'a malformed source sha256 fires the per-item hash delegate',
      {
        source_digests: [{ instruction_id: 'research-protocol', source_sha256: 'short' }],
      },
      'source_sha256 invalid',
      DEFAULT,
    ],
  ])('%s', (_title, overrides, diagnostic, code) => {
    expect(capture(() => runResearchActivation(overrides))).toEqual({
      message: 'research instruction activation ' + diagnostic,
      code,
    });
  });
});

describe('validateRecordInstructionActivation flag variants (direct drive, decision label)', () => {
  test('a decision record accepts a decision-only trigger and passes through', () => {
    expect(() => runDecisionActivation()).not.toThrow();
  });

  test('a decision record rejects a research-only trigger with the decision label', () => {
    expect(capture(() => runDecisionActivation({ trigger: 'research_intent' }))).toEqual({
      message: 'decision instruction activation trigger invalid',
      code: DEFAULT,
    });
  });

  test('a missing trigger key fires the trigger gate with the decision label', () => {
    const activation = makeActivation({ trigger: 'option_selection' });
    delete activation.trigger;

    expect(capture(() => runActivation('DecisionRecord/v1', activation))).toEqual({
      message: 'decision instruction activation trigger invalid',
      code: DEFAULT,
    });
  });

  test('the decision label renames every own-field message', () => {
    expect(capture(() => runDecisionActivation({ risk: 'extreme' }))).toEqual({
      message: 'decision instruction activation risk invalid',
      code: DEFAULT,
    });

    expect(capture(() => runDecisionActivation({ phase: 'bogus' }))).toEqual({
      message: 'decision instruction activation phase invalid',
      code: ACTIVATION,
    });

    expect(capture(() => runDecisionActivation({ use_id: 'Bad Use' }))).toEqual({
      message: 'decision instruction activation use_id invalid',
      code: DEFAULT,
    });

    expect(capture(() => runDecisionActivation({ lane: SECRET }))).toEqual({
      message: 'decision instruction activation lane contains sensitive material',
      code: PRIVACY,
    });
  });
});

describe('validateRecordInstructionActivation precedence via the validateResult wrapper (bz50 battery)', () => {
  test('a valid result with an activation passes through without mutation', () => {
    const row = makeResult();
    const before = JSON.stringify(row);

    expect(() => runResult(row)).not.toThrow();
    expect(JSON.stringify(row)).toBe(before);
  });

  test('the activation delegate fires after common bindings', () => {
    // the corrupted binding list is owned by the earlier common-bindings gate, not the activation delegate
    const row = makeResult((r) => {
      r.br_ids = null;
      r.instruction_activation = makeActivation({ risk: 'extreme' });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'br_ids invalid', code: DEFAULT });
  });

  test('the activation delegate fires before sources', () => {
    // the corrupted activation wins over the later sources gate exactly as legacy runs it
    const row = makeResult((r) => {
      r.instruction_activation = makeActivation({ risk: 'extreme' });
      r.source_refs = [];
    });

    expect(capture(() => runResult(row))).toEqual({
      message: 'research instruction activation risk invalid',
      code: DEFAULT,
    });
  });

  test('the activation delegate fires before the findings block', () => {
    // an empty finding record fails the findings block, but the corrupted activation fires first
    const row = makeResult((r) => {
      r.instruction_activation = makeActivation({ trigger: 'option_selection' });
      r.findings = [{}];
    });

    expect(capture(() => runResult(row))).toEqual({
      message: 'research instruction activation trigger invalid',
      code: DEFAULT,
    });
  });
});
