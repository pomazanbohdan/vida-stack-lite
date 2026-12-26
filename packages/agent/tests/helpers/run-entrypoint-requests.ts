import assert from 'node:assert/strict';
import { expect } from 'bun:test';
import { sessionHandoffDatabasePath } from '../../src/orchestration/persistent-session-handoff.ts';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { run } from '../../bin/run.ts';
import { requireRecord } from './run-entrypoint-test-support.ts';
import { matchesRunError, createFixture, record, snapshotAuthorityFixture } from './run-entrypoint-shared.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import type { CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { readRuntimeInitializationReceipt } from '../../src/config/initialization-record.js';

async function checkSpecialHelperModes() {
  const cases = [
    {
      selector: '--capture-stopped-source',
      wrong: (root: string) => ['--request', 'request.json', '--mode', 'inspect', '--project-root', root],
      wrongMessage:
        'Usage: run.mjs --capture-stopped-source true --mode inspect|plan|apply|resume --project-root ABS --request REL',
      invalid: (root: string) => ['--mode', 'invalid', '--project-root', root, '--request', 'request.json'],
      invalidMessage: 'Capture operation mode invalid',
    },
    {
      selector: '--recover-unprepared-work',
      wrong: (root: string) => [
        '--project-root',
        root,
        '--mode',
        'inspect',
        '--native-session-handle',
        'owner',
        '--request',
        'request.json',
      ],
      wrongMessage: 'Unprepared recovery requires mode, exact root, original owner handle and request',
      invalid: (root: string) => [
        '--mode',
        'invalid',
        '--project-root',
        root,
        '--native-session-handle',
        'owner',
        '--request',
        'request.json',
      ],
      invalidMessage: 'Unprepared recovery mode invalid',
    },
    {
      selector: '--capture-retired-source',
      wrong: (root: string) => [
        '--native-session-handle',
        'owner',
        '--project-root',
        root,
        '--request',
        'request.json',
      ],
      wrongMessage: 'Retired-source capture requires exact root, current owner handle and request',
    },
    {
      selector: '--retire-interrupted-source-owner',
      wrong: (root: string) => [
        '--project-root',
        root,
        '--mode',
        'inspect',
        '--native-session-handle',
        'owner',
        '--request',
        'request.json',
      ],
      wrongMessage: 'Interrupted Source retirement requires mode, exact root, current owner handle and request',
      invalid: (root: string) => [
        '--mode',
        'invalid',
        '--project-root',
        root,
        '--native-session-handle',
        'owner',
        '--request',
        'request.json',
      ],
      invalidMessage: 'Interrupted Source retirement mode invalid',
    },
    {
      selector: '--release-completed-readonly',
      wrong: (root: string) => ['--project-root', root, '--mode', 'inspect', '--request', 'request.json'],
      wrongMessage: 'Readonly release requires mode, exact root and request',
      invalid: (root: string) => ['--mode', 'invalid', '--project-root', root, '--request', 'request.json'],
      invalidMessage: 'Readonly release mode invalid',
    },
    {
      selector: '--recovery-review',
      wrong: (root: string) => ['--mode', 'inspect', '--project-root', root],
      wrongMessage: 'Recovery review requires exact mode, root and caller-history export',
      invalid: (root: string) => ['--mode', 'invalid', '--project-root', root, '--request', 'request.json'],
      invalidMessage: 'Recovery review mode or argument set invalid',
      missingMode: (root: string) => [
        '--project-root',
        root,
        '--request',
        'request.json',
        '--unexpected-option',
        'value',
      ],
    },
  ];

  for (const entry of cases) {
    const refuseOnEmptyRoot = async (argsForRoot: (root: string) => string[], message: string) => {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-run-special-empty-'));
      let complete = false;

      try {
        await assert.rejects(run([entry.selector, 'true', ...argsForRoot(root)]), matchesRunError(message));
        expect(readdirSync(root)).toEqual([]);
        complete = true;
      } finally {
        if (complete) rmSync(root, { recursive: true, force: true });
        else process.stderr.write(`Retained failed run-special empty root: ${root}\n`);
      }
    };

    await refuseOnEmptyRoot(entry.wrong, entry.wrongMessage);

    if (entry.invalid && entry.invalidMessage) await refuseOnEmptyRoot(entry.invalid, entry.invalidMessage);

    if ('missingMode' in entry)
      await refuseOnEmptyRoot(entry.missingMode, 'Recovery review mode or argument set invalid');
  }
}

async function checkInterruptedRetirement() {
  type Mode = 'inspect' | 'apply';

  // Producer: makeInput() below builds the JSON.parse-representable request literal; each change case perturbs
  // only canonical members, and the mutated input round-trips through record() into the CLI's JSON.parse gate.
  type DecoderCase = { mode: Mode; change: (input: Record<string, CanonicalJsonValue>) => void };

  const cases: DecoderCase[] = [];

  for (const mode of ['inspect', 'apply'] as const) {
    cases.push(
      {
        mode,
        change: (input) => {
          input.extra = true;
        },
      },
      {
        mode,
        change: (input) => {
          delete input.identity;
        },
      },
      {
        mode,
        change: (input) => {
          input.identity = null;
        },
      },
      {
        mode,
        change: (input) => {
          requireRecord(input.identity, 'identity').extra = true;
        },
      },
      {
        mode,
        change: (input) => {
          requireRecord(input.identity, 'identity').project_ids = [1];
        },
      },
    );

    for (const attempt of ['1', 0, 1.5, 9007199254740992])
      cases.push({
        mode,
        change: (input) => {
          input.attempt = attempt;
        },
      });
  }

  for (const field of ['actionId', 'issueId', 'decisionPointer']) {
    cases.push(
      {
        mode: 'apply',
        change: (input) => {
          delete input[field];
        },
      },
      {
        mode: 'apply',
        change: (input) => {
          input[field] = 1;
        },
      },
    );
  }

  for (const field of ['expectedWork', 'expectedLedger', 'expectedJournal']) {
    for (const malformed of [
      null,
      { revision: 1 },
      { revision: 1, digest: 'fixture', extra: true },
      { revision: '1', digest: 'fixture' },
      { revision: 1, digest: 1 },
    ])
      cases.push({
        mode: 'apply',
        change: (input) => {
          input[field] = malformed;
        },
      });
  }

  for (const generation of ['0', -1, 0.5, 9007199254740992])
    cases.push({
      mode: 'apply',
      change: (input) => {
        input.expectedMaintenanceGeneration = generation;
      },
    });

  for (const [field, value] of [
    ['extra', true],
    ['schema', 'wrong-schema'],
    ['source_thread_id', 1],
    ['source_thread_status', 'running'],
    ['read_thread_ref', 1],
    ['list_agents_ref', 1],
    ['active_source_writer_ids', null],
    ['active_source_writer_ids', [1]],
  ] as const)
    cases.push({
      mode: 'apply',
      change: (input) => {
        requireRecord(input.evidence, 'evidence')[field] = value;
      },
    });

  const root = mkdtempSync(path.join(tmpdir(), 'vida-run-interrupted-decoder-'));
  let complete = false;

  try {
    const { config, initializationPath } = createFixture(root);

    const configPath = path.join(root, 'agent-runtime.config.v1.yaml'),
      requestPath = path.join(root, 'request.json');

    const configBefore = readFileSync(configPath),
      initializationBefore = readFileSync(initializationPath);

    writeFileSync(requestPath, '');
    const fixtureBefore = snapshotAuthorityFixture(root);

    const makeInput = (mode: Mode) => {
      const input = {
        identity: {
          repository_id: `${config.repository.repository_id}-foreign`,
          project_ids: config.projects.map((project) => project.project_id),
          integrations_digest: canonicalJsonDigest(config.integrations),
          work_id: 'unaccepted-retirement-fixture',
        },
        attempt: 1,
      };

      if (mode === 'apply')
        Object.assign(input, {
          actionId: 'unaccepted-action',
          issueId: 'unaccepted-issue',
          expectedWork: { revision: 1, digest: 'fixture-work' },
          expectedLedger: { revision: 1, digest: 'fixture-ledger' },
          expectedJournal: { revision: 1, digest: 'fixture-journal' },
          expectedMaintenanceGeneration: 0,
          decisionPointer: 'fixture:decision',
          evidence: {
            schema: 'InterruptedSourceRetirementEvidence/v1',
            source_thread_id: 'fixture-thread',
            source_thread_status: 'interrupted',
            read_thread_ref: 'fixture:read',
            list_agents_ref: 'fixture:list',
            active_source_writer_ids: [],
          },
        });

      return input;
    };

    let finalBytes = '';

    for (const entry of [
      ...cases,
      { mode: 'inspect' as const, change: null },
      { mode: 'apply' as const, change: null },
    ]) {
      const input = makeInput(entry.mode);
      entry.change?.(input);
      finalBytes = record(input);
      writeFileSync(requestPath, finalBytes);
      await assert.rejects(
        run([
          '--retire-interrupted-source-owner',
          'true',
          '--mode',
          entry.mode,
          '--project-root',
          root,
          '--native-session-handle',
          'fixture-owner',
          '--request',
          'request.json',
        ]),
        {
          message: entry.change
            ? 'Interrupted Source retirement request shape differs'
            : 'Interrupted Source retirement identity differs',
        },
      );
      expect(readFileSync(requestPath, 'utf8')).toBe(finalBytes);
      expect(readFileSync(configPath)).toEqual(configBefore);
      expect(readFileSync(initializationPath)).toEqual(initializationBefore);
      expect(existsSync(sessionHandoffDatabasePath(root, config))).toBe(false);
      expect(existsSync(path.join(root, '.agent', 'work'))).toBe(false);
    }

    expect(snapshotAuthorityFixture(root)).toEqual(
      fixtureBefore.map((entry) =>
        entry.path === 'request.json' ? { ...entry, bytes: Buffer.from(finalBytes).toString('base64') } : entry,
      ),
    );
    complete = true;
  } finally {
    if (complete) rmSync(root, { recursive: true, force: true });
    else process.stderr.write(`Retained failed interrupted-retirement decoder root: ${root}\n`);
  }
}

const checkEmptyRequests = async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-run-special-request-'));
  let complete = false;

  try {
    const { config, initialization, initializationPath } = createFixture(root);
    const configPath = path.join(root, 'agent-runtime.config.v1.yaml');
    const requestPath = path.join(root, 'request.json');
    const configBefore = readFileSync(configPath);
    const initializationBefore = readFileSync(initializationPath);
    const requestBytes = Buffer.from('{}');
    writeFileSync(requestPath, requestBytes);

    // Verify the same paths and file contents before reusing the workspace.
    const fixtureBefore = snapshotAuthorityFixture(root);
    const request = ['--request', 'request.json'];
    const project = ['--project-root', root];
    const owner = ['--native-session-handle', 'owner'];
    const inspect = ['--mode', 'inspect', ...project];

    const cases = [
      { selector: '--capture-stopped-source', args: inspect, message: 'Capture workspace/root binding differs' },
      {
        selector: '--recover-unprepared-work',
        args: [...inspect, ...owner],
        message: 'Unprepared recovery request shape differs',
      },
      {
        selector: '--capture-retired-source',
        args: [...project, ...owner],
        message: 'Retired-source request workspace or owner binding differs',
      },
      {
        selector: '--retire-interrupted-source-owner',
        args: [...inspect, ...owner],
        message: 'Interrupted Source retirement request shape differs',
      },
      { selector: '--release-completed-readonly', args: inspect, message: 'Readonly release identity differs' },
      { selector: '--recovery-review', args: inspect, message: 'Recovery caller-history export shape invalid' },
    ];

    for (const [index, entry] of cases.entries()) {
      // createFixture already verifies the initial receipt before the first decoder.
      if (index > 0)
        expect(readRuntimeInitializationReceipt(requireSafeRepositoryAccess(root)).receipt).toEqual(initialization);
      await assert.rejects(run([entry.selector, 'true', ...entry.args, ...request]), matchesRunError(entry.message));
      expect(readFileSync(configPath)).toEqual(configBefore);
      expect(readFileSync(initializationPath)).toEqual(initializationBefore);
      expect(readFileSync(requestPath)).toEqual(requestBytes);
      expect(existsSync(sessionHandoffDatabasePath(root, config))).toBe(false);
      expect(existsSync(path.join(root, '.agent', 'work'))).toBe(false);

      assert.deepEqual(snapshotAuthorityFixture(root), fixtureBefore, entry.selector);
    }

    complete = true;
  } finally {
    if (complete) rmSync(root, { recursive: true, force: true });
    else process.stderr.write(`Retained failed run-special request root: ${root}\n`);
  }
};

export { checkSpecialHelperModes, checkInterruptedRetirement, checkEmptyRequests };
