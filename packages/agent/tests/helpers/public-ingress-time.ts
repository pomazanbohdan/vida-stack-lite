import { readFileSync } from 'node:fs';
import path from 'node:path';
import { isPlainRecord } from '../../src/contracts/public-ingress.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';

export const terminators = ['\n', '\r', '\r\n', '\u2028', '\u2029'];

export const leapDates = [
  '1972-06-30',
  '1972-12-31',
  '1973-12-31',
  '1974-12-31',
  '1975-12-31',
  '1976-12-31',
  '1977-12-31',
  '1978-12-31',
  '1979-12-31',
  '1981-06-30',
  '1982-06-30',
  '1983-06-30',
  '1985-06-30',
  '1987-12-31',
  '1989-12-31',
  '1990-12-31',
  '1992-06-30',
  '1993-06-30',
  '1994-06-30',
  '1995-12-31',
  '1997-06-30',
  '1998-12-31',
  '2005-12-31',
  '2008-12-31',
  '2012-06-30',
  '2015-06-30',
  '2016-12-31',
] as const;

export const equivalentInstants = [
  ['1990-12-31T15:59:60-08:00', '1990-12-31T23:59:60Z'],
  ['2017-01-01T00:59:60+01:00', '2016-12-31T23:59:60Z'],
  ['2016-12-31T18:59:60-05:00', '2016-12-31T23:59:60Z'],
  ['2016-12-31T23:59:60+00:00', '2016-12-31T23:59:60Z'],
  ['2016-12-31T23:59:60-00:00', '2016-12-31T23:59:60Z'],
  ['1990-12-31T15:59:60.123456789-08:00', '1990-12-31T23:59:60.123456789Z'],
  ['2017-01-01T00:59:60.5+01:00', '2016-12-31T23:59:60.5Z'],
] as const;

export const rejected = [
  '2016-12-31T23:58:60Z', // wrong UTC minute
  '2016-12-31T22:59:60Z', // wrong UTC hour
  '2016-12-30T23:59:60Z', // not a UTC leap date
  '2017-01-01T00:58:60+01:00', // positive-offset minute relation is wrong
  '2017-01-02T00:59:60+01:00', // positive-offset local date is wrong
  '2016-12-31T18:58:60-05:00', // negative-offset minute relation is wrong
  '2017-01-01T18:59:60-05:00', // negative-offset local date is wrong
  '2016-12-31T23:59:60+00:01', // zero-hour positive offset maps to next date
  '2016-12-31T23:59:60+24:00',
  ...terminators.map((suffix) => '2016-12-31T23:59:60Z' + suffix),
];

export const acceptedDates = [
  '2026-08-30T10:00:00Z',
  '2026-08-30T10:00:00.12Z',
  '2026-08-30T10:00:00+00:00',
  '2024-02-29T10:00:00Z',
  '2016-12-31T23:59:60Z',
  '2016-12-31T23:59:60+00:00',
];

export const invalidDates = [
  '2024-01-01T00:00:60Z',
  '2024-01-01T23:59:60Z',
  '2016-12-31T23:59:60+01:00',
  '2026-08-30T10:00:00.1234567890Z',
  '2026-02-29T10:00:00Z',
  '2026-02-31T10:00:00Z',
  '2026-04-31T10:00:00Z',
  '2026-13-30T10:00:00Z',
  '2026-08-30T24:00:00Z',
  '2026-08-30T10:00:00+24:00',
  'x2026-08-30T10:00:00Z',
  '2026-08-30T10:00:00Zx',
  null,
];

export const schemaSpecs = [
  ['research-synthesis.v1.schema.json', ['created_at', 'updated_at']],
  ['research-result.v1.schema.json', ['retrieved_at', 'created_at', 'updated_at']],
  ['instruction-registry.v1.schema.json', ['updated_at']],
  ['instruction-activation-use.v1.schema.json', ['timestamp']],
  ['governed-write.v1.schema.json', ['issued_at', 'approved_at', 'expires_at', 'verified_at']],
  ['governed-write-intent.v1.schema.json', ['approved_at', 'expires_at']],
  ['decision-record.v1.schema.json', ['created_at', 'updated_at']],
  ['agent-runtime-config.v1.schema.json', ['updated_at']],
] as const;

export function schemaLeaves() {
  const packageRoot = path.resolve(import.meta.dirname, '../..');
  const leaves: Array<{ readonly file: string; readonly key: string; readonly pattern: string }> = [];

  for (const [file] of schemaSpecs) {
    const root: unknown = JSON.parse(readFileSync(path.join(packageRoot, 'schemas', file), 'utf8'));
    const pending = [{ key: '', value: root }];

    for (const { key, value } of pending) {
      if (isPlainRecord(value)) {
        if (isStringValue(value.pattern) && value.pattern.includes('T') && value.pattern.includes(':60')) {
          leaves.push({ file, key, pattern: value.pattern });
        }
      } else if (!Array.isArray(value)) continue;

      for (const [childKey, child] of Object.entries(value)) pending.push({ key: childKey, value: child });
    }
  }

  return leaves;
}

export function* offsets() {
  for (const date of leapDates) {
    const [year, month, day] = date.split('-').map(Number);
    const expected = Date.UTC(year!, month! - 1, day!, 23, 59, 59) + 1_123;

    for (const zone of ['Z', '+00:00', '-00:00']) yield point(`${date}T23:59:60.123456789${zone}`, expected);
  }

  const utcMinute = Date.UTC(2016, 11, 31, 23, 59);

  for (let offset = -1439; offset <= 1439; offset++) {
    const absolute = Math.abs(offset);
    const zone = `${offset < 0 ? '-' : '+'}${String(Math.floor(absolute / 60)).padStart(2, '0')}:${String(absolute % 60).padStart(2, '0')}`;
    // Independent instant arithmetic produces local wall time without Date.parse.
    const localMinute = new Date(utcMinute + offset * 60_000).toISOString().slice(0, 16);
    yield point(`${localMinute}:60.123456789${zone}`, Date.UTC(2017, 0, 1) + 123);

    if ([-1439, -330, -1, 1, 90, 1439].includes(offset)) {
      for (const drift of [60_000, 3_600_000, 86_400_000]) {
        const wrongMinute = new Date(utcMinute + offset * 60_000 + drift).toISOString().slice(0, 16);
        yield point(`${wrongMinute}:60.123456789${zone}`, null);
      }
    }
  }

  for (const value of [
    '2016-12-31T23:59:60+24:00',
    '2016-12-31T23:59:60.1234567890Z',
    '1900-02-29T00:00:00Z',
    ...terminators.map((suffix) => '2016-12-31T23:59:60Z' + suffix),
  ])
    yield point(value, null);
  yield point('2000-02-29T00:00:00Z', Date.UTC(2000, 1, 29));
  yield point('0000-02-29T00:00:00Z', -62_162_121_600_000);
}

function point(value: string, expected: number | null) {
  return { value, expected };
}
