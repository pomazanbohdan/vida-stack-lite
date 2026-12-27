import { afterEach, expect, spyOn, test } from 'bun:test';
import * as fc from 'fast-check';
import * as fs from 'node:fs';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readDispositionProposal } from '../../../tooling/agent/release-local.ts';
import {
  parseReleaseFileIdentity,
  releaseSourceInputs,
  type SourceObservation,
} from '../bin/local-release-artifacts.ts';
import { recheckNativeRetargetCandidate } from '../bin/repair-release-retarget.ts';
import {
  captureReleaseEntry,
  releaseStatIdentity,
  sameReleaseFileImage,
} from '../src/config/local-release-artifacts-boundary.ts';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import { assertProperty } from './helpers/assert-property.js';

test('release identity copies exactly five finite numbers and rejects malformed entries in order', () => {
  assertProperty(
    fc.property(
      fc.array(fc.double({ noNaN: true, noDefaultInfinity: true }), { minLength: 5, maxLength: 5 }),
      (values) => {
        const identity = parseReleaseFileIdentity(values);
        const fileId = (value: number) => (Number.isSafeInteger(value) && value >= 0 ? String(value) : value);
        expect([...identity]).toEqual([...values.slice(0, 2).map(fileId), ...values.slice(2)]);
        expect(Object.is(identity, values)).toBe(false);
      },
    ),
    { seed: 20261220, numRuns: 64 },
  );

  for (const value of [null, [], [1, 2, 3, 4], [1, 2, 3, 4, 5, 6]]) {
    expect(() => parseReleaseFileIdentity(value)).toThrow('Local release: release file identity invalid');
  }

  const invalid = [NaN, 2, 3, 4, 5];
  Object.defineProperty(invalid, '1', {
    get() {
      throw Error('read past first invalid entry');
    },
  });
  expect(() => parseReleaseFileIdentity(invalid)).toThrow('Local release: release file identity number invalid');

  for (const value of [NaN, Infinity, -Infinity, '5', undefined]) {
    expect(() => parseReleaseFileIdentity([1, 2, 3, 4, value])).toThrow(
      'Local release: release file identity number invalid',
    );
  }
});

// Adjacent ids that collapse to one double.
const LOW = 2n ** 53n;
const HIGH = LOW + 1n;

const restores: (() => void)[] = [];
const roots: string[] = [];

afterEach(() => {
  for (const restore of restores.splice(0)) restore();

  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-file-id-'));
  roots.push(root);
  mkdirSync(path.join(root, 'source'));
  const file = path.join(root, 'source', 'member.txt');
  writeFileSync(file, 'member');

  return { root, file };
}

const withId = (file: string, ino: bigint) => Object.assign(fs.lstatSync(file, { bigint: true }), { ino });

function onBigIntStat(target: string, observe: () => bigint | void): void {
  const real = fs.realpathSync(target);
  const lstat = fs.lstatSync;

  const spy = spyOn(fs, 'lstatSync').mockImplementation(
    new Proxy(lstat, {
      apply(original, _receiver, args: [fs.PathLike, fs.StatSyncOptions?]) {
        const stat: unknown = original(...args);
        const [file, options] = args;

        if (file === real && isRecord(stat) && options?.bigint === true) {
          const ino = observe();

          if (ino !== undefined) Object.assign(stat, { ino });
        }

        return stat;
      },
    }),
  );

  restores.push(() => spy.mockRestore());
}

function reportIds(target: string, ids: readonly bigint[]): void {
  let call = 0;

  onBigIntStat(target, () => ids[Math.min(call++, ids.length - 1)]);
}

test('adjacent file ids above 2^53 stay distinct in saved and compared identities', () => {
  expect(Number(LOW)).toBe(Number(HIGH));
  const { file } = fixture();

  const lowStat = withId(file, LOW);
  const highStat = withId(file, HIGH);
  const low = releaseStatIdentity(lowStat);
  const high = releaseStatIdentity(highStat);

  expect(low[1]).toBe('9007199254740992');
  expect(high[1]).toBe('9007199254740993');
  expect(parseReleaseFileIdentity(JSON.parse(JSON.stringify(high)))).toEqual(high);
  expect(sameReleaseFileImage(highStat, withId(file, HIGH))).toBe(true);
  expect(sameReleaseFileImage(lowStat, highStat)).toBe(false);
});

test('disposition rejects a byte-identical replacement with an adjacent file id above 2^53', () => {
  const { root, file } = fixture();
  writeFileSync(file, '{"approved":false}');
  expect(readDispositionProposal(root, 'source/member.txt')).toEqual({ approved: false });
  reportIds(file, [LOW, HIGH]);
  expect(() => readDispositionProposal(root, 'source/member.txt')).toThrow(
    'Disposition proposal changed or is unsafe.',
  );
});

test('a saved rounded id stays readable and never matches an observed file', () => {
  const { file } = fixture();
  const observed = releaseStatIdentity(withId(file, HIGH));
  const rounded = parseReleaseFileIdentity([1, Number(HIGH), 6, 1.5, 2.5]);
  const exact = parseReleaseFileIdentity([1, Number.MAX_SAFE_INTEGER, 6, 1.5, 2.5]);

  expect(rounded[1]).toBe(Number(LOW));
  expect(rounded[1]).not.toBe(observed[1]);
  expect(rounded[1]).not.toBe(releaseStatIdentity(withId(file, LOW))[1]);
  expect(exact.slice(0, 2)).toEqual(['1', '9007199254740991']);

  for (const value of ['', '01', '-1', '1.0', '1e3', ' 1']) {
    expect(() => parseReleaseFileIdentity([value, '1', 1, 1, 1])).toThrow('release file identity number invalid');
  }
});

test('a replacement whose id differs only above 2^53 is refused while the Source is read', () => {
  const { root, file } = fixture();
  reportIds(file, [LOW, HIGH]);

  const observations: SourceObservation[] = [];
  expect(() => releaseSourceInputs(root, 'source', observations)).toThrow('Source changed during read');
  expect(observations).toEqual([]);
});

test('a captured entry replaced by an adjacent id above 2^53 is refused', () => {
  const { root, file } = fixture();
  reportIds(file, [LOW, HIGH]);

  const entry = captureReleaseEntry(root, 'source/member.txt');
  expect(entry.stat.ino).toBe(LOW);
  expect(() => entry.read(64)).toThrow(/release file changed|repair input changed/);
});

test('retarget observation sweep refuses parent replacement before returning', () => {
  const { root } = fixture();
  const directory = fs.realpathSync(path.join(root, 'source'));
  writeFileSync(path.join(directory, 'second.txt'), 'second');
  const recorded: SourceObservation[] = [];
  releaseSourceInputs(root, 'source', recorded);
  const observations = recorded.filter((entry) => entry.path !== 'source');
  expect(observations.map((entry) => entry.path)).toEqual(['source/member.txt', 'source/second.txt']);
  recheckNativeRetargetCandidate(root, { observations });

  onBigIntStat(path.join(directory, 'second.txt'), () => {
    fs.renameSync(directory, path.join(root, 'retained'));
    mkdirSync(directory);
  });
  expect(() => recheckNativeRetargetCandidate(root, { observations })).toThrow(/repair input changed: source$/u);
});
