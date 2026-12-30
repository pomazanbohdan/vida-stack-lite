import * as fs from 'node:fs';
import path from 'node:path';
import {
  timestamp,
  type PhaseBudget,
  runRepairCase,
  runReconcileArtifacts,
  cleanupRepairCase,
  fixture,
  repairChild,
} from './helpers/repair-cli-behavior-fixture.ts';
import { parseRecord, stringField } from './helpers/repair-cli-behavior-plans.ts';
import { planRewrites, rejectForeignBytes, publish, resume } from './helpers/repair-cli-behavior-publication.ts';
import { freeze, replay, partialPublication } from './helpers/repair-cli-behavior-qualification.ts';
import {
  lockProbe,
  planClose,
  lockClose,
  journalClose,
  databaseClose,
  pendingCleanup,
  foreignPending,
  rename,
} from './helpers/repair-cli-behavior-failure.ts';
import { rejectJournalDrift } from './helpers/repair-cli-behavior-cas.ts';
import { collision, prepareIssue, rejectInvalidCorrectionPointer } from './helpers/repair-cli-behavior-observation.ts';
import { afterEach, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { runReconcileArtifacts as executeReconcileArtifacts } from '../bin/reconcile-artifacts.ts';
import { sessionHandoffDatabaseRelativePath } from '../src/config/project-paths.ts';
import { expectRejection } from './helpers/expect-rejection.ts';

afterEach(cleanupRepairCase);

const cases: [string, (budget: PhaseBudget) => Promise<void>, number?][] = [
  [
    'research identity dispatcher plans exact rewrites and rejects dependencies without overwriting records',
    planRewrites,
  ],
];

cases.push([
  'research identity default CLI reports malformed parser inputs through public errors',
  async () => {
    const root = path.resolve(tmpdir());

    for (const args of [['--mode'], ['--unknown', 'value'], ['--mode', 'inspect', '--mode', 'plan']]) {
      await Promise.resolve(expect(executeReconcileArtifacts(args)).rejects.toThrow('invalid arguments'));
    }

    const inspect = (project: string, id: string) => [
      '--mode',
      'inspect',
      '--project-root',
      project,
      '--repair-id',
      id,
      '--actor',
      'test',
      '--timestamp',
      timestamp,
      '--records',
      path.join(root, 'records.json'),
    ];

    for (const args of [
      ['--project-root', root, '--repair-id', 'repair-test'],
      inspect(root, 'BAD'),
      inspect('relative-root', 'repair-test'),
    ]) {
      await Promise.resolve(expect(executeReconcileArtifacts(args)).rejects.toThrow('mode, root or repair id invalid'));
    }
  },
]);

for (const missingOption of ['--project-root', '--repair-id'] as const) {
  cases.push([
    `research identity repair rejects missing ${missingOption} before project effects`,
    async () => {
      const root = path.join(tmpdir(), `artifact-repair-missing-option-${randomUUID()}`);

      const args = [
        '--mode',
        'inspect',
        ...(missingOption === '--project-root' ? [] : ['--project-root', root]),
        ...(missingOption === '--repair-id' ? [] : ['--repair-id', 'repair-test']),
      ];

      expect(fs.existsSync(root)).toBe(false);
      await expectRejection(executeReconcileArtifacts(args), 'vida repair artifacts: mode, root or repair id invalid');
      expect(fs.existsSync(root)).toBe(false);
    },
  ]);
}

for (const cutoffPresent of [false, true]) {
  cases.push([
    `public repair CLI blocks restore without effects (cutoff present: ${cutoffPresent})`,
    async (budget: PhaseBudget) => {
      const context = fixture();
      const selectorPath = path.join(context.root, '.agent/active-runtime-selector.v1.json');
      const selectorBefore = readFileSync(selectorPath);
      const cutoffPath = path.join(context.root, '.agent/cutover/test-setup/cutoff-witness.json');

      if (cutoffPresent) {
        mkdirSync(path.dirname(cutoffPath), { recursive: true });
        // Presence alone denies restore; these bytes grant no cutoff authority.
        writeFileSync(cutoffPath, 'untrusted cutoff marker\n');
      }

      const cutoffBefore = cutoffPresent ? readFileSync(cutoffPath) : undefined;
      const repairRoot = path.join(context.root, '.agent/work/repair-test');
      const databasePath = path.resolve(context.root, sessionHandoffDatabaseRelativePath(context.config));
      const restoreArgs = ['--mode', 'restore', '--project-root', context.root, '--repair-id', 'repair-test'];

      const expectedMessage = cutoffPresent
        ? 'vida repair artifacts: restore is forbidden after the first-work cutoff; resume forward'
        : 'vida reconcile artifacts: pre-cutoff restore requires a separately bound undo plan';

      await expectRejection(runReconcileArtifacts(restoreArgs), expectedMessage);

      const terminalResult = parseRecord(
        repairChild(restoreArgs, budget, 'research repair restore guard'),
        'research repair restore terminal result',
      );

      expect(stringField(terminalResult, 'status', 'research repair restore terminal result')).toBe('blocked');
      expect(stringField(terminalResult, 'message', 'research repair restore terminal result')).toBe(expectedMessage);
      expect(readFileSync(selectorPath)).toEqual(selectorBefore);
      expect(fs.existsSync(repairRoot)).toBe(false);
      expect(fs.existsSync(databasePath)).toBe(false);

      if (cutoffBefore !== undefined) expect(readFileSync(cutoffPath)).toEqual(cutoffBefore);
      else expect(fs.existsSync(cutoffPath)).toBe(false);
    },
    20_000,
  ]);
}

for (const [kind, diagnostic, extra] of [
  ['native-delivery-evidence', 'native evidence repair arguments differ from declaration', []],
  [
    'delivered-work-continuation',
    'vida repair delivered-work-continuation: mode, project root or repair id invalid',
    [],
  ],
  ['release-retarget', 'retarget arguments differ from declaration', []],
  ['release-preparation', 'release preparation options differ from declaration', []],
  ['work-state', 'vida work-state repair: kind, mode or absolute project root missing', []],
  [
    'documentation-policy',
    'documentation policy transition: CLI contract or mode is absent',
    [
      '--repair-id',
      'repair-test',
      '--work-id',
      'work-test',
      '--repository',
      'repository-test',
      '--project',
      'project-test',
    ],
  ],
  ['runtime-code', 'vida runtime-code rebind: kind, mode, root or repair ID invalid', []],
] as const) {
  cases.push([
    `artifact dispatcher routes ${kind} invalid mode to its owner before project effects`,
    async () => {
      const root = path.join(tmpdir(), `artifact-dispatch-no-effect-${randomUUID()}`);
      expect(fs.existsSync(root)).toBe(false);
      await Promise.resolve(
        expect(
          executeReconcileArtifacts(['--kind', kind, '--mode', 'invalid', '--project-root', root, ...extra]),
        ).rejects.toThrow(diagnostic),
      );
      expect(fs.existsSync(root)).toBe(false);
    },
  ]);
}

cases.push(
  ['research identity dispatcher fails closed on third-party post-plan bytes', rejectForeignBytes],
  ['research identity dispatcher publishes both transformed records and exactly two lineage events', publish],
  [
    'synthesis qualification dispatcher freezes qualified observation and rejects active owners before any write',
    freeze,
  ],
  [
    'synthesis observation dispatcher plans the real provenance collision and preserves the reported native outcome',
    collision,
  ],
  ['synthesis qualification dispatcher applies its database projection and replays the same receipt', replay, 30_000],
  [
    'synthesis qualification database CAS rejects a journal revision changed after file publication',
    rejectJournalDrift,
    30_000,
  ],
  ['research identity dispatcher resumes an interrupted exact two-record publication', resume],
  [
    'synthesis qualification dispatcher resumes partial publication without duplicating lineage',
    partialPublication,
    30_000,
  ],
  [
    'synthesis observation dispatcher prepares a new issue while keeping the original native report immutable',
    prepareIssue,
  ],
  ['public research repair retains non-ENOENT lock probe failure after acquiring its maintenance fence', lockProbe],
  ['public research repair plan retains write and real-close failures at first plan publication', planClose],
  ['public research repair lock retains undefined write and real-close failures before Source effects', lockClose],
  [
    'public research repair journal retains fsync and real-close failures after one exact record replacement',
    journalClose,
  ],
  ['public research repair preserves record-phase and admitted database close failures', databaseClose],
  [
    'public research repair pending cleanup retains write, real-close and unlink failures without replacement',
    pendingCleanup,
  ],
  ['public research repair preserves a foreign pending file when exclusive creation loses ownership', foreignPending],
  ['public research repair releases pending-path ownership when rename consumes the owned file', rename],
);

for (const [name, execute, timeout = 5_000] of cases) test(name, () => runRepairCase(name, execute, timeout), timeout);

test('synthesis correction rejects blank or multiline owner attribution before publication', () =>
  runRepairCase('invalid synthesis correction pointer', rejectInvalidCorrectionPointer, 5_000));
