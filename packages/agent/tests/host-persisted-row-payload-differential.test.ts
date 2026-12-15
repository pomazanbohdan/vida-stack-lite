import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { MAX_CANONICAL_BYTES, MAX_CANONICAL_DEPTH, MAX_CANONICAL_NODES } from '../src/contracts/canonical-json-core.ts';
import { decodeWorkspaceSqlPayload } from '../src/config/host-persisted-row.ts';

const TABLE = 'agent_host_state';

const encoder = new TextEncoder();

function throwsMessage<T>(fn: () => T): string {
  try {
    fn();
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }

  throw new Error('expected function to throw');
}

describe('decodeWorkspaceSqlPayload legacy golden behaviors', () => {
  test('valid payloads decode across JSON shapes', () => {
    const object = '{"a":1}';
    const decodedObject = decodeWorkspaceSqlPayload(object, encoder.encode(object), TABLE);

    expect(decodedObject.payload).toBe(object);
    expect(decodedObject.value).toEqual({ a: 1 });

    const array = '[1,2]';

    expect(decodeWorkspaceSqlPayload(array, encoder.encode(array), TABLE).value).toEqual([1, 2]);

    const text = '"text"';

    expect(decodeWorkspaceSqlPayload(text, encoder.encode(text), TABLE).value).toBe('text');

    const numeric = '123';

    expect(decodeWorkspaceSqlPayload(numeric, encoder.encode(numeric), TABLE).value).toBe(123);

    const nothing = 'null';

    expect(decodeWorkspaceSqlPayload(nothing, encoder.encode(nothing), TABLE).value).toBe(null);
  });

  test('unicode payloads decode through canonical UTF-8 bytes', () => {
    const payload = '{"u":"\u00e9\u4e2d\ud83d\ude00"}';
    const decoded = decodeWorkspaceSqlPayload(payload, encoder.encode(payload), TABLE);

    expect(decoded.value).toEqual({ u: '\u00e9\u4e2d\ud83d\ude00' });
  });

  test('Buffer inputs decode like any other Uint8Array instance', () => {
    const payload = '{"b":true}';
    const decoded = decodeWorkspaceSqlPayload(payload, Buffer.from(payload), TABLE);

    expect(decoded.value).toEqual({ b: true });
    expect(decoded.payloadBytes).toBeInstanceOf(Uint8Array);
    expect(decoded.payloadBytes).toEqual(encoder.encode(payload));
  });

  test('returned payloadBytes is a fresh copy isolated from the input', () => {
    const payload = '{"fresh":true}';
    const bytes = encoder.encode(payload);
    const decoded = decodeWorkspaceSqlPayload(payload, bytes, TABLE);
    const second = decodeWorkspaceSqlPayload(payload, bytes, TABLE);

    expect(decoded.payloadBytes).not.toBe(bytes);
    expect(decoded.payloadBytes).toEqual(bytes);
    // value is freshly parsed per call (legacy JSON.parse semantics)
    expect(second.value).not.toBe(decoded.value);

    // legacy copies before decoding: later input mutations must not leak through
    bytes[0] = 0x20;
    expect(decoded.payloadBytes[0]).toBe(0x7b);
    expect(decoded.payload).toBe(payload);
  });

  test('non-string payloads are rejected with the legacy text message', () => {
    const bytes = new Uint8Array();
    const bad: unknown[] = [null, undefined, 42, 1.5, true, {}, [], new String('x'), Symbol('s'), () => 1];

    for (const value of bad) {
      expect(throwsMessage(() => decodeWorkspaceSqlPayload(value, bytes, TABLE))).toBe(
        `workspace SQL ${TABLE}.payload must be text`,
      );
    }
  });

  test('oversized payload text is rejected before bytes are inspected', () => {
    const oversized = 'x'.repeat(MAX_CANONICAL_BYTES + 1);

    expect(throwsMessage(() => decodeWorkspaceSqlPayload(oversized, new Uint8Array(), TABLE))).toBe(
      `workspace SQL ${TABLE} payload text is oversized`,
    );

    // stage order: the text budget wins over a wrong-typed bytes value
    expect(throwsMessage(() => decodeWorkspaceSqlPayload(oversized, 'not-bytes', TABLE))).toBe(
      `workspace SQL ${TABLE} payload text is oversized`,
    );
  });

  test('payload text at the exact code-unit budget decodes', () => {
    // JSON string literal of exactly MAX_CANONICAL_BYTES code units
    const payload = `"${'a'.repeat(MAX_CANONICAL_BYTES - 2)}"`;

    expect(payload.length).toBe(MAX_CANONICAL_BYTES);

    const decoded = decodeWorkspaceSqlPayload(payload, encoder.encode(payload), TABLE);

    expect(decoded.value).toBe('a'.repeat(MAX_CANONICAL_BYTES - 2));
  });

  test('the text budget counts code units, not UTF-8 bytes', () => {
    // MAX_CANONICAL_BYTES code units of two-byte characters pass the text budget,
    // then the empty input fails the byte round trip (legacy compares decoded text)
    const payload = '\u00e9'.repeat(MAX_CANONICAL_BYTES);

    expect(throwsMessage(() => decodeWorkspaceSqlPayload(payload, new Uint8Array(), TABLE))).toBe(
      `workspace SQL ${TABLE} payload bytes differ from text`,
    );
  });

  test('non-bytes values are rejected with the legacy bytes message', () => {
    const payload = '{}';
    const bad: unknown[] = [null, undefined, 'x', 42, {}, [], new ArrayBuffer(0)];

    for (const value of bad) {
      expect(throwsMessage(() => decodeWorkspaceSqlPayload(payload, value, TABLE))).toBe(
        `workspace SQL ${TABLE} payload bytes are invalid or oversized`,
      );
    }
  });

  test('oversized bytes are rejected', () => {
    expect(throwsMessage(() => decodeWorkspaceSqlPayload('{}', new Uint8Array(MAX_CANONICAL_BYTES + 1), TABLE))).toBe(
      `workspace SQL ${TABLE} payload bytes are invalid or oversized`,
    );
  });

  test('invalid UTF-8 byte sequences are rejected', () => {
    const payload = '{"u":1}';

    const invalid: Uint8Array[] = [
      new Uint8Array([0xff]),
      new Uint8Array([0xfe]),
      new Uint8Array([0xc0, 0x80]), // overlong NUL
      new Uint8Array([0xed, 0xa0, 0x80]), // encoded surrogate
      new Uint8Array([0xe4, 0xb8]), // truncated three-byte sequence
    ];

    for (const bytes of invalid) {
      expect(throwsMessage(() => decodeWorkspaceSqlPayload(payload, bytes, TABLE))).toBe(
        `workspace SQL ${TABLE} payload UTF-8 is invalid`,
      );
    }
  });

  test('bytes differing from the payload text are rejected', () => {
    expect(throwsMessage(() => decodeWorkspaceSqlPayload('{"a":1}', encoder.encode('{"a":2}'), TABLE))).toBe(
      `workspace SQL ${TABLE} payload bytes differ from text`,
    );

    // equal length, different bytes: the per-byte comparison must fire
    expect(throwsMessage(() => decodeWorkspaceSqlPayload('ab', new Uint8Array([0x61, 0x63]), TABLE))).toBe(
      `workspace SQL ${TABLE} payload bytes differ from text`,
    );

    // extra trailing byte
    expect(throwsMessage(() => decodeWorkspaceSqlPayload('{}', encoder.encode('{} '), TABLE))).toBe(
      `workspace SQL ${TABLE} payload bytes differ from text`,
    );

    // empty bytes decode to empty text
    expect(throwsMessage(() => decodeWorkspaceSqlPayload('{}', new Uint8Array(), TABLE))).toBe(
      `workspace SQL ${TABLE} payload bytes differ from text`,
    );
  });

  test('malformed JSON propagates the raw SyntaxError unwrapped', () => {
    let caught: unknown;

    try {
      decodeWorkspaceSqlPayload('{bad', encoder.encode('{bad'), TABLE);
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(SyntaxError);

    // empty text passes every earlier stage and fails JSON.parse('')
    let emptyCaught: unknown;

    try {
      decodeWorkspaceSqlPayload('', new Uint8Array(), TABLE);
    } catch (e) {
      emptyCaught = e;
    }

    expect(emptyCaught).toBeInstanceOf(SyntaxError);
  });

  test('database preflight runs after the byte pipeline and before JSON.parse', () => {
    const database = new Database(':memory:');

    try {
      const valid = decodeWorkspaceSqlPayload('{}', encoder.encode('{}'), TABLE, database);

      expect(valid.value).toEqual({});

      // node budget: more than MAX_CANONICAL_NODES json_tree nodes
      const manyNodes = JSON.stringify(Array.from({ length: MAX_CANONICAL_NODES + 1 }, (_, index) => index));

      expect(
        throwsMessage(() => decodeWorkspaceSqlPayload(manyNodes, encoder.encode(manyNodes), TABLE, database)),
      ).toBe(`workspace SQL ${TABLE} JSON structural budget exceeded`);

      // depth budget: deeper than MAX_CANONICAL_DEPTH
      let deepJson = '1';

      for (let level = 0; level < MAX_CANONICAL_DEPTH + 1; level++) deepJson = `[${deepJson}]`;

      expect(throwsMessage(() => decodeWorkspaceSqlPayload(deepJson, encoder.encode(deepJson), TABLE, database))).toBe(
        `workspace SQL ${TABLE} JSON structural budget exceeded`,
      );

      // depth boundary: exactly MAX_CANONICAL_DEPTH nesting passes
      let edgeJson = '1';

      for (let level = 0; level < MAX_CANONICAL_DEPTH; level++) edgeJson = `[${edgeJson}]`;

      expect(Array.isArray(decodeWorkspaceSqlPayload(edgeJson, encoder.encode(edgeJson), TABLE, database).value)).toBe(
        true,
      );

      // ordering: invalid UTF-8 precedes the preflight
      expect(throwsMessage(() => decodeWorkspaceSqlPayload('{}', new Uint8Array([0xff]), TABLE, database))).toBe(
        `workspace SQL ${TABLE} payload UTF-8 is invalid`,
      );

      // malformed JSON: json_tree rejects before JSON.parse (raw Bun SQLite error)
      expect(throwsMessage(() => decodeWorkspaceSqlPayload('{bad', encoder.encode('{bad'), TABLE, database))).toBe(
        'malformed JSON',
      );
    } finally {
      database.close();
    }
  });

  test('the table label interpolates into every legacy message', () => {
    const label = 'agent_host_maintenance';
    const payload = '{}';

    expect(throwsMessage(() => decodeWorkspaceSqlPayload(null, new Uint8Array(), label))).toBe(
      `workspace SQL ${label}.payload must be text`,
    );
    expect(
      throwsMessage(() => decodeWorkspaceSqlPayload('x'.repeat(MAX_CANONICAL_BYTES + 1), new Uint8Array(), label)),
    ).toBe(`workspace SQL ${label} payload text is oversized`);
    expect(throwsMessage(() => decodeWorkspaceSqlPayload(payload, 'x', label))).toBe(
      `workspace SQL ${label} payload bytes are invalid or oversized`,
    );
    expect(throwsMessage(() => decodeWorkspaceSqlPayload(payload, new Uint8Array([0xff]), label))).toBe(
      `workspace SQL ${label} payload UTF-8 is invalid`,
    );
    expect(throwsMessage(() => decodeWorkspaceSqlPayload(payload, encoder.encode('{} '), label))).toBe(
      `workspace SQL ${label} payload bytes differ from text`,
    );
  });

  test('stage order pins: the first legacy corruption wins', () => {
    // non-string payload beats oversized bytes
    expect(throwsMessage(() => decodeWorkspaceSqlPayload(7, new Uint8Array(MAX_CANONICAL_BYTES + 1), TABLE))).toBe(
      `workspace SQL ${TABLE}.payload must be text`,
    );

    // oversized text beats invalid UTF-8 bytes
    expect(
      throwsMessage(() =>
        decodeWorkspaceSqlPayload('x'.repeat(MAX_CANONICAL_BYTES + 1), new Uint8Array([0xff]), TABLE),
      ),
    ).toBe(`workspace SQL ${TABLE} payload text is oversized`);

    // all earlier stages pass: malformed JSON is the final failure
    let caught: unknown;

    try {
      decodeWorkspaceSqlPayload('{oops', encoder.encode('{oops'), TABLE);
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(SyntaxError);
  });
});
