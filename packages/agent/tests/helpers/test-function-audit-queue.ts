import { expect } from 'bun:test';
import { buildQueue, draftPatternProfiles } from '../../tooling/test-function-audit.js';
import { z } from 'zod';
import { runFixture, targetSource } from './test-function-audit-fixture.ts';

const allPresent = {
  contract: 'present',
  zombies: 'present',
  persistence: 'present',
  restart: 'present',
  crossSurface: 'present',
  cas: 'present',
  unknown: 'present',
  auth: 'present',
} as const;

const contractMissing = { ...allPresent, contract: 'missing' };

const targetTests = (name: string) => ({
  'target.test.mjs': `import { test, expect } from 'bun:test';\nimport { target } from '../src/subject.ts'; test('${name}', () => { expect(target()).toBe(1); });`,
});

const targetOk = targetTests('target ok');
const verified = targetTests('verified behavior');

function matrixHashes({ inputHashes }: ReturnType<typeof runFixture>) {
  return { configHash: inputHashes.config, sourceHashes: inputHashes.sources, testHashes: inputHashes.tests };
}

function captureTarget(tests: Record<string, string>) {
  const base = runFixture(targetSource, tests);
  const row = base.functions[0];

  if (!row) throw new Error('Target function was not inventoried.');

  return { identity: row.identity, ...matrixHashes(base) };
}

// Only reuse immutable input metadata. Each matrix is checked by a fresh filesystem audit.
function targetMatrix(tests: Record<string, string>) {
  let binding: ReturnType<typeof captureTarget> | undefined;

  return (cases: readonly object[], schemaVersion = 1) => {
    binding ??= captureTarget(tests);
    const { identity, ...hashes } = structuredClone(binding);

    return { schemaVersion, ...hashes, functions: [{ identity, cases }] };
  };
}

const verifiedMatrix = targetMatrix(verified);
const targetOkMatrix = targetMatrix(targetOk);
const targetCase = { file: 'tests/target.test.mjs', name: 'target ok' };

export const queueCases = {
  'accepts a reviewed matrix row only for exact hashes, identity, and a real named case'() {
    const patterns = {
      contract: 'present',
      zombies: 'present',
      persistence: 'missing',
      restart: 'missing',
      crossSurface: 'missing',
      cas: 'missing',
      unknown: 'missing',
      auth: 'missing',
    };

    const matrix = verifiedMatrix([{ file: 'tests/target.test.mjs', name: 'verified behavior', patterns }]);
    const report = runFixture(targetSource, verified, matrix);

    expect(report.functions[0]?.patterns.status).toBe('reviewed');
    expect(report.functions[0]?.patterns.present).toContain('contract');
    expect(report.functions[0]?.patterns.missing).toContain('persistence');
  },

  'rejects empty matrix case lists and keeps the function in review discovery'() {
    const report = runFixture(targetSource, {}, targetMatrix({})([]));

    const queued = buildQueue(report)[0];
    expect(report.diagnostics.some((entry) => entry.code === 'matrix-invalid')).toBe(true);
    expect(report.functions[0]?.patterns.status).toBe('unreviewed');
    expect(queued?.kind).toBe('blocked');
    expect(queued?.functions[0]?.unknownScenarioState).toBe(true);
  },

  'rejects a partial matrix row that drops another direct asserted case'() {
    const tests = {
      'first.test.mjs': `import { test, expect } from 'bun:test';\nimport { target } from '../src/subject.js'; test('first direct case', () => { expect(target()).toBe(1); });`,
      'second.test.mjs': `import { test, expect } from 'bun:test';\nimport { target } from '../src/subject.js'; test('second direct case', () => { expect(target()).toBe(1); });`,
    };

    const matrix = targetMatrix(tests)([
      { file: 'tests/first.test.mjs', name: 'first direct case', patterns: { contract: 'present' } },
    ]);

    const incomplete = runFixture(targetSource, tests, matrix);

    expect(incomplete.diagnostics.some((entry) => entry.code === 'matrix-invalid')).toBe(true);
    expect(incomplete.status).toBe('unknown');
    expect(incomplete.functions[0]?.patterns.status).toBe('unreviewed');
    expect(buildQueue(incomplete)[0]?.kind).toBe('blocked');
  },

  'rejects same-name cases before a matrix can combine their evidence'() {
    const tests = {
      'duplicate.test.mjs':
        `import { test, expect } from 'bun:test';\nimport { target } from '../src/subject.ts';\n` +
        `test('same name', () => { target(); }); test('same name', () => { expect(true).toBe(true); });`,
    };

    const matrix = targetMatrix(tests)([
      { file: 'tests/duplicate.test.mjs', name: 'same name', patterns: { contract: 'present' } },
    ]);

    const report = runFixture(targetSource, tests, matrix);

    expect(report.diagnostics.some((entry) => entry.code === 'duplicate-test-case-name')).toBe(true);
    expect(report.diagnostics.some((entry) => entry.code === 'matrix-invalid')).toBe(true);
    expect(report.functions[0]?.patterns.status).toBe('unreviewed');
  },

  'rejects stale matrix hashes and duplicate mapping rows'() {
    const matrix = verifiedMatrix([
      { file: 'tests/target.test.mjs', name: 'verified behavior', patterns: { contract: 'present' } },
    ]);

    const stale = runFixture(targetSource, verified, { ...matrix, sourceHashes: { 'src/subject.ts': '0'.repeat(64) } });

    expect(stale.diagnostics.some((entry) => entry.code === 'matrix-invalid')).toBe(true);
    expect(buildQueue(stale).every((job) => job.kind === 'blocked')).toBe(true);

    const duplicateReport = runFixture(targetSource, verified, {
      ...matrix,
      functions: [...matrix.functions, ...matrix.functions],
    });

    expect(duplicateReport.diagnostics.some((entry) => entry.code === 'matrix-invalid')).toBe(true);
  },

  'groups colliding existing test targets once and assigns disjoint deterministic worker hints'() {
    const report = runFixture('export function first() { return 1; }\nexport function second() { return 2; }', {
      'shared.test.mjs': `import { test, expect } from 'bun:test';\nimport { first, second } from '../src/subject.ts'; test('both', () => { expect(first()).toBe(1); expect(second()).toBe(2); });`,
    });

    const left = buildQueue(report, 2);
    const right = buildQueue(report, 2);
    expect(left).toEqual(right);
    expect(left).toHaveLength(1);
    expect(left[0]?.target).toEqual({ path: 'tests/shared.test.mjs', disposition: 'existing' });
    expect(left[0]?.functions).toHaveLength(2);
    expect(left[0]?.workerHint).toBe('worker-1');
    expect(left[0]?.kind).toBe('review');
    expect(left[0]?.priority).toBe('review');
  },

  'groups transitive overlapping test scopes under one deterministic writer'() {
    const report = runFixture(
      'export function f() { return 1; }\nexport function g() { return 2; }\nexport function h() { return 3; }\nexport function separate() { return 4; }',
      {
        'a.test.mjs': `import { test, expect } from 'bun:test'; import { f } from '../src/subject.ts'; test('f in a', () => { expect(f()).toBe(1); });`,
        'b.test.mjs': `import { test, expect } from 'bun:test'; import { f, g } from '../src/subject.ts'; test('f and g in b', () => { expect(f()).toBe(1); expect(g()).toBe(2); });`,
        'c.test.mjs': `import { test, expect } from 'bun:test'; import { g, h } from '../src/subject.ts'; test('g and h in c', () => { expect(g()).toBe(2); expect(h()).toBe(3); });`,
        'd.test.mjs': `import { test, expect } from 'bun:test'; import { h } from '../src/subject.ts'; test('h in d', () => { expect(h()).toBe(3); });`,
        'z.test.mjs': `import { test, expect } from 'bun:test'; import { separate } from '../src/subject.ts'; test('separate', () => { expect(separate()).toBe(4); });`,
      },
    );

    const first = buildQueue(report, 2);
    const second = buildQueue(report, 2);

    const groupedFiles = first[0]?.functions.flatMap((row) => z.array(z.string()).parse(row.scope.testFiles)) ?? [];

    const separateFiles = first[1]?.functions.flatMap((row) => z.array(z.string()).parse(row.scope.testFiles)) ?? [];

    expect(first).toEqual(second);
    expect(first).toHaveLength(2);
    expect(first[0]?.target.path).toBe('tests/a.test.mjs');
    expect(first[0]?.functions.map((row) => row.identity.split('#').at(-2))).toEqual(['fn:f', 'fn:g', 'fn:h']);
    expect(new Set(groupedFiles)).toEqual(
      new Set(['tests/a.test.mjs', 'tests/b.test.mjs', 'tests/c.test.mjs', 'tests/d.test.mjs']),
    );
    expect(first[1]?.target.path).toBe('tests/z.test.mjs');
    expect(groupedFiles.some((file) => separateFiles.includes(file))).toBe(false);
    expect(first.map((job) => job.workerHint)).toEqual(['worker-1', 'worker-2']);
  },

  'does not queue a function whose reviewed matrix has no pending patterns'() {
    const reviewed = runFixture(targetSource, targetOk, targetOkMatrix([{ ...targetCase, patterns: allPresent }]));

    expect(reviewed.functions[0]?.patterns.status).toBe('reviewed');
    expect(buildQueue(reviewed)).toEqual([]);
  },

  'keeps a shared target in review when any assigned function is unreviewed'() {
    const source = 'export function first() { return 1; }\nexport function second() { return 2; }';
    const testText = `import { test, expect } from 'bun:test';\nimport { first, second } from '../src/subject.ts'; test('both', () => { expect(first()).toBe(1); expect(second()).toBe(2); });`;
    const base = runFixture(source, { 'shared.test.mjs': testText });
    const first = base.functions.find((row) => row.name === 'fn:first');

    if (!first) throw new Error('First function was not inventoried.');

    const matrix = {
      schemaVersion: 1,
      ...matrixHashes(base),
      functions: [
        {
          identity: first.identity,
          cases: [{ file: 'tests/shared.test.mjs', name: 'both', patterns: contractMissing }],
        },
      ],
    };

    const report = runFixture(source, { 'shared.test.mjs': testText }, matrix);
    const jobs = buildQueue(report);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.kind).toBe('review');
    expect(jobs[0]?.functions.map((row) => row.identity)).toHaveLength(2);
  },

  'composes reusable profiles, scenario refinements, and exact-case overrides'() {
    const profile = {
      ...targetOkMatrix(
        [
          {
            ...targetCase,
            scenario: 'ordinary-return',
            overrides: {
              restart: 'not-applicable',
              crossSurface: 'not-applicable',
              cas: 'not-applicable',
              auth: 'not-applicable',
            },
            justification: 'This pure function has no persistent state or external surface.',
          },
        ],
        2,
      ),

      profiles: [
        {
          id: 'pure-value',
          patterns: { contract: 'present', zombies: 'present', unknown: 'not-applicable' },
          justification: 'This pure value has no asynchronous resource lifecycle.',
        },
      ],
      scenarios: [
        {
          id: 'ordinary-return',
          profile: 'pure-value',
          patterns: { persistence: 'not-applicable' },
          justification: 'This value has no persistence behavior.',
        },
      ],
    };

    const reviewed = runFixture(targetSource, targetOk, profile);
    expect(reviewed.status).toBe('reported');
    expect(reviewed.functions[0]?.patterns.status).toBe('reviewed');
    expect(reviewed.functions[0]?.patterns.notApplicable.map((entry) => entry.name)).toContain('persistence');
    expect(buildQueue(reviewed)).toEqual([]);
  },

  'preserves effective not-applicable reasons in the reviewed case and bound queue slice'() {
    const profile = (reason: string | undefined) => ({
      ...targetOkMatrix([{ ...targetCase, scenario: 'no-auth-boundary', justification: reason }], 2),

      profiles: [{ id: 'local-transform', patterns: contractMissing }],

      scenarios: [
        {
          id: 'no-auth-boundary',
          profile: 'local-transform',
          patterns: { auth: 'not-applicable' },
          justification: 'Scenario has no authorization boundary.',
        },
      ],
    });

    const inherited = runFixture(targetSource, targetOk, profile(undefined));
    expect(inherited.functions[0]?.reviewedCases?.[0]?.justification).toBe('Scenario has no authorization boundary.');
    expect(buildQueue(inherited)[0]?.functions[0]?.requiredScenarios[0]?.justification).toBe(
      'Scenario has no authorization boundary.',
    );
    const reason = 'This exact case has no identity or authorization boundary.';
    const reviewed = runFixture(targetSource, targetOk, profile(reason));
    expect(reviewed.functions[0]?.reviewedCases?.[0]).toMatchObject({
      name: 'target ok',
      justification: reason,
      patterns: { auth: 'not-applicable' },
    });
    expect(buildQueue(reviewed)[0]?.functions[0]?.requiredScenarios[0]?.justification).toBe(reason);

    const changedReason = runFixture(targetSource, targetOk, profile('Changed exact-case applicability rationale.'));

    expect(buildQueue(changedReason)[0]?.jobId).not.toBe(buildQueue(reviewed)[0]?.jobId);
  },

  'invalidates only queue jobs whose effective profile slice changes'() {
    const source = 'export function first() { return 1; }\nexport function second() { return 2; }';

    const tests = {
      'first.test.mjs': `import { test, expect } from 'bun:test';\nimport { first } from '../src/subject.ts'; test('first', () => { expect(first()).toBe(1); });`,
      'second.test.mjs': `import { test, expect } from 'bun:test';\nimport { second } from '../src/subject.ts'; test('second', () => { expect(second()).toBe(2); });`,
    };

    const base = runFixture(source, tests);
    const first = base.functions.find((row) => row.name === 'fn:first');
    const second = base.functions.find((row) => row.name === 'fn:second');

    if (!first || !second) throw new Error('Expected both functions to be inventoried.');

    const states = contractMissing;

    const matrix = (rationale: string) => ({
      schemaVersion: 1,
      ...matrixHashes(base),

      functions: [
        {
          identity: first.identity,
          risk: { reviewed: true, priority: 'P1', rationale },
          cases: [{ file: 'tests/first.test.mjs', name: 'first', patterns: states }],
        },
        { identity: second.identity, cases: [{ file: 'tests/second.test.mjs', name: 'second', patterns: states }] },
      ],
    });

    const before = buildQueue(runFixture(source, tests, matrix('Risk priority based on external dependencies.')));
    const after = buildQueue(runFixture(source, tests, matrix('Risk priority based on stable input boundaries.')));
    expect(before).toHaveLength(2);
    expect(after[0]?.jobId).not.toBe(before[0]?.jobId);
    expect(after[1]?.jobId).toBe(before[1]?.jobId);
  },

  'drafts bound unreviewed reusable profiles from a captured report without rescanning'() {
    const report = runFixture(targetSource, targetOk);

    const before = structuredClone(report.analysis);
    const draft = draftPatternProfiles(report);
    expect(report.analysis).toEqual(before);
    expect(draft.configHash).toBe(report.inputHashes.config);
    expect(draft.sourceHashes).toEqual(report.inputHashes.sources);
    expect(draft.testHashes).toEqual(report.inputHashes.tests);
    expect(draft.profiles[0]?.patterns).toEqual({});
    expect(draft.functions[0]?.cases[0]?.scenario).toBe(draft.scenarios[0]?.id);

    const reviewed = runFixture(targetSource, targetOk, { ...draft });

    expect(reviewed.status).toBe('reported');
    expect(reviewed.functions[0]?.patterns.status).toBe('unreviewed');
    expect(buildQueue(reviewed)[0]?.kind).toBe('review');
  },

  'invalid, unknown-reference, and stale reusable profiles block queue actions'() {
    const profile = {
      ...targetOkMatrix([{ ...targetCase, scenario: 'case' }], 2),

      profiles: [{ id: 'default', patterns: {} }],
      scenarios: [{ id: 'case', profile: 'missing-profile' }],
    };

    const invalid = runFixture(targetSource, targetOk, profile);
    expect(invalid.status).toBe('unknown');
    expect(buildQueue(invalid).every((job) => job.kind === 'blocked')).toBe(true);
    profile.sourceHashes = { 'src/subject.ts': '0'.repeat(64) };
    const stale = runFixture(targetSource, targetOk, profile);
    expect(stale.diagnostics.some((entry) => entry.code === 'matrix-invalid')).toBe(true);
    expect(buildQueue(stale).every((job) => job.kind === 'blocked')).toBe(true);
  },

  'proposes one deterministic new file for unmapped functions and changes job IDs when inputs change'() {
    const first = runFixture('export function alpha() { return 1; }\nexport function beta() { return 2; }', {});
    const changed = runFixture('export function alpha() { return 0; }\nexport function beta() { return 2; }', {});
    const queue = buildQueue(first, 2);
    const changedQueue = buildQueue(changed, 2);
    expect(queue).toHaveLength(1);
    expect(queue[0]?.target).toEqual({ path: 'tests/subject.test.ts', disposition: 'proposed' });
    expect(queue[0]?.functions.map((item) => item.identity)).toHaveLength(2);
    expect(queue[0]?.kind).toBe('review');
    expect(queue[0]?.jobId).not.toBe(changedQueue[0]?.jobId);
    expect(queue[0]?.functions[0]?.scope).toBeDefined();
    expect(queue[0]?.functions[0]?.prompt).toContain('UNKNOWN');
  },

  'rejects invalid worker counts'() {
    const report = runFixture('export function alpha() { return 1; }', {});
    expect(() => buildQueue(report, 0)).toThrow('--workers');
    expect(() => buildQueue(report, 1.5)).toThrow('--workers');
    expect(() => buildQueue(report, 33)).toThrow('--workers');
  },
};
