import { invokeUntrusted } from './untrusted-call.ts';
import path from 'node:path';
import assert from 'node:assert/strict';

import fc from 'fast-check';
import { assertProperty } from './assert-property.js';
import { expectReturned } from './expect-rejection.ts';
import { loadFreshEnvelopes, assertLedgerRejection } from './envelopes-boundary-fixture.ts';

export const canonicalCases = {
  async 'preserves the original canonicalization cause behind a safe envelope diagnostic'() {
    const { validateRuntimeEnvelope } = loadFreshEnvelopes();
    const primary = new Error();
    let messageReads = 0;
    Object.defineProperty(primary, 'message', {
      get() {
        messageReads++;
        throw new Error('unsafe message read');
      },
    });

    const input = new Proxy(
      { payload: null },
      {
        getOwnPropertyDescriptor(target, key) {
          if (key === 'payload') throw primary;

          return Reflect.getOwnPropertyDescriptor(target, key);
        },
      },
    );

    let caught: unknown;

    try {
      validateRuntimeEnvelope(input);
    } catch (error) {
      caught = error;
    }

    assert.ok(caught instanceof Error);
    assert.equal(caught.message, 'runtime envelope rejected: [unprintable thrown value]');
    assert.ok(caught.cause === primary, 'the exact raw canonicalization cause must be retained');
    assert.equal(messageReads, 0);
  },
  async 'distinguishes the ledger encoded byte cap from the canonical raw string cap'() {
    const { coordinationLedgerJson, validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const { MAX_CANONICAL_BYTES } = await import('../../src/contracts/canonical-json-core.js');
    // A JSON string adds two quote bytes. At the cap it reaches schema rejection;
    // one encoded byte above it must stop at the earlier ledger byte guard.
    const exact = 'a'.repeat(MAX_CANONICAL_BYTES - 2);
    const above = 'a'.repeat(MAX_CANONICAL_BYTES - 1);
    assert.throws(() => coordinationLedgerJson(exact), {
      message: 'coordination ledger rejected: ledger record must match current CoordinationLedger/v1: must be object',
    });
    assert.throws(() => coordinationLedgerJson(above), {
      message: 'coordination ledger byte budget exceeded',
    });
    const exactResult = expectReturned(() => validateCoordinationLedgerV1(exact));
    assertLedgerRejection(exactResult, 'SCHEMA_INVALID', '$');
    assert.equal(
      exactResult.issues[0]!.message,
      'ledger record must match current CoordinationLedger/v1: must be object',
    );
    const aboveResult = expectReturned(() => validateCoordinationLedgerV1(above));
    assertLedgerRejection(aboveResult, 'SCHEMA_INVALID', '$');
    assert.equal(
      aboveResult.issues[0]!.message,
      'ledger record must match current CoordinationLedger/v1: canonical JSON input is invalid',
    );
  },
  'owned paths preserve Unicode, device and historical wildcard boundaries'() {
    const { safeWorkflowOwnedPath, safeHistoricalWorkflowOwnedPath } = loadFreshEnvelopes();

    const controls = Array.from({ length: 32 }, (_, index) => String.fromCodePoint(index)).concat(
      Array.from({ length: 33 }, (_, index) => String.fromCodePoint(0x7f + index)),
    );

    for (const segment of [
      '',
      '.',
      '..',
      '.GiT',
      'trailing.',
      'trailing ',
      'CON',
      'prn.json',
      'AUX',
      'nul.txt',
      'clock$',
      'CONIN$',
      'conout$.json',
      'com1',
      'COM9.txt',
      'com¹',
      'lpt².txt',
      'LPT³',
      'NUL.foo\u2028bar',
      'CON.foo\u2029bar',
      'COM1.foo\u2028bar',
      '<',
      '>',
      '|',
      '"',
      '?',
      '*',
      ...controls,
    ])
      assert.equal(
        expectReturned(() => safeWorkflowOwnedPath(`docs/${segment}/file.txt`)),
        false,
        segment,
      );

    for (const value of [
      'docs/ї🚀.txt',
      'docs/clocK$.txt',
      'docs/ſafe.txt',
      'docs/COM10.txt',
      'docs/LPT0.txt',
      'docs/notcon',
      'docs/name.git',
      'docs/\uFFFD.txt',
      'docs/ordinary.\u2028',
      'docs/ordinary \u2029',
      'docs/.GiT\u2028',
      'docs/NUL\u2028',
      'docs/CON\u2029',
      'docs/\u2029',
    ])
      assert.equal(
        expectReturned(() => safeWorkflowOwnedPath(value)),
        true,
        value,
      );

    for (const value of [null, undefined, 1, {}, []]) {
      assert.equal(
        expectReturned(() => invokeUntrusted(safeWorkflowOwnedPath, [value])),
        false,
      );
      assert.equal(
        expectReturned(() => invokeUntrusted(safeHistoricalWorkflowOwnedPath, [value])),
        false,
      );
    }

    const ordinarySegment = fc
      .array(fc.constantFrom('a', 'Z', '0', '_', '-', 'ї', 'α', 'K', 'ſ'), {
        minLength: 1,
        maxLength: 16,
      })
      .map((characters) => `part-${characters.join('')}`);

    const ordinaryPath = fc
      .array(ordinarySegment, { minLength: 1, maxLength: 5 })
      .map((segments) => segments.join('/'));

    assertProperty(
      fc.property(ordinaryPath, fc.constantFrom(...controls), (value, control) => {
        assert.equal(
          expectReturned(() => safeWorkflowOwnedPath(value)),
          true,
        );
        assert.equal(
          expectReturned(() => safeWorkflowOwnedPath(`${value}${control}.txt`)),
          false,
        );
      }),
      { seed: 20261011, numRuns: 256 },
    );
    const probeCharacters = new Set(['*', '?', '[', ']', '{', '}']);

    const arbitraryPath = fc
      .array(fc.integer({ min: 0, max: 0x10ffff }), { maxLength: 48 })
      .map((points) => String.fromCodePoint(...points));

    assertProperty(
      fc.property(arbitraryPath, (value) => {
        const accepted = expectReturned(() => safeWorkflowOwnedPath(value));

        if (accepted) assert.equal(path.posix.normalize(value), value);
      }),
      { seed: 20261013, numRuns: 256 },
    );
    assertProperty(
      fc.property(
        fc.oneof(arbitraryPath, fc.constantFrom('src/**', 'docs/[a-z]/{x,y}.?', 'a\\b', '.git/**')),
        (value) => {
          const probe = Array.from(value, (character) => (probeCharacters.has(character) ? 'x' : character)).join('');
          const historical = expectReturned(() => safeHistoricalWorkflowOwnedPath(value));
          const current = expectReturned(() => safeWorkflowOwnedPath(probe));
          assert.equal(historical, current);
        },
      ),
      { seed: 20261012, numRuns: 256 },
    );
  },
};
