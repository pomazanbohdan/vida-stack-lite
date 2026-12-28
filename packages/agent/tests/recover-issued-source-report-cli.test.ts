import { withRetainedRoot } from './helpers/retained-root.ts';
import { expect, spyOn, test } from 'bun:test';
import assert from 'node:assert/strict';
import { isPlainRecord } from '../src/contracts/canonical-json-core.ts';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { main as publicCliMain } from '../bin/vida-agent.ts';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';
import { recoverFailedPrewriterOwner } from '../bin/recover-failed-prewriter-owner.ts';
import { recoverIssuedSourceReport } from '../bin/recover-issued-source-report.ts';

const identity = {
  repository_id: 'repo',
  project_ids: ['agent'],
  integrations_digest: 'a'.repeat(64),
  work_id: 'work',
};

const version = { revision: 1, digest: 'b'.repeat(64) };

const applyVersions = {
  expectedWork: version,
  expectedLedger: version,
  expectedJournal: version,
  expectedMaintenanceGeneration: 0,
};

const commands = [
  {
    recover: recoverIssuedSourceReport,
    base: {
      schema: 'IssuedSourceReportRecoveryRequest/v1',
      identity,
      attempt: 1,
      actionId: 'action',
      issueId: 'issue',
      hostAttemptId: 'host',
      nativeSessionHandle: 'session',
      leaseGeneration: 1,
      reportPath: 'report.json',
      decisionPointer: 'decision',
    },
  },
  {
    recover: recoverFailedPrewriterOwner,
    base: { schema: 'FailedPrewriterOwnerRecoveryRequest/v1', identity, attempt: 1, nativeSessionHandle: 'session' },
  },
];

test('issued Source recovery CLI refuses switched and malformed envelopes before effects', async () => {
  await withRetainedRoot('vida-issued-recovery-refusal-', 'Retained failed recovery fixture: ', async (root) => {
    const base = commands[0]!.base;
    const apply = { ...base, ...applyVersions, expectedMaintenanceGeneration: 1 };
    const invalidOwner = 'request shape or owner invalid';

    const cases = [
      { mode: 'inspect', request: apply, reason: invalidOwner },
      { mode: 'apply', request: base, reason: invalidOwner },
      { mode: 'inspect', request: { ...base, reportPath: '../outside' }, reason: invalidOwner },
      {
        mode: 'apply',
        request: { ...apply, expectedJournal: { revision: 1, digest: 'bad' } },
        reason: 'expected Host and Journal versions invalid',
      },
    ];

    for (const { mode, request, reason } of cases) {
      const bytes = JSON.stringify(request);
      writeFileSync(path.join(root, 'request.json'), bytes);
      const before = readdirSync(root).sort();
      const exit: Partial<Pick<NodeJS.Process, 'exitCode'>> = {};
      const stdout: string[] = [];
      const stderr: string[] = [];

      const stdoutSpy = spyOn(process.stdout, 'write').mockImplementation((chunk) => {
        stdout.push(String(chunk));

        return true;
      });

      const stderrSpy = spyOn(process.stderr, 'write').mockImplementation((chunk) => {
        stderr.push(String(chunk));

        return true;
      });

      try {
        await publicCliMain({
          args: [
            'run',
            '--recover-issued-source-report',
            'true',
            '--mode',
            mode,
            '--project-root',
            root,
            '--request',
            'request.json',
          ],
          exit,
        });
      } finally {
        stderrSpy.mockRestore();
        stdoutSpy.mockRestore();
      }

      expect(exit.exitCode).toBe(1);
      expect(stdout).toEqual([]);
      const diagnostic: unknown = JSON.parse(stderr.join(''));
      assert.ok(isPlainRecord(diagnostic) && isStringValue(diagnostic.message));
      expect(diagnostic).toMatchObject({
        schema: 'VidaAgentCommandResult/v1',
        status: 'blocked',
        code: 'GAP-VIDA-CLI-001',
      });
      expect(diagnostic.message).toBe('issued Source report recovery: ' + reason);
      expect(readdirSync(root).sort()).toEqual(before);
      expect(readFileSync(path.join(root, 'request.json'), 'utf8')).toBe(bytes);
    }
  });
});

const refused = [
  { extra: 1 },
  { attempt: 0 },
  { nativeSessionHandle: 's'.repeat(257) },
  { identity: { ...identity, extra: 1 } },
  { identity: { repository_id: 'repo', project_ids: ['agent'], work_id: 'work' } },
  { identity: { ...identity, project_ids: [1] } },
  { expectedWork: { ...version, revision: 1.5 } },
  { expectedLedger: { ...version, revision: Number.MAX_SAFE_INTEGER + 1 } },
  { expectedJournal: { ...version, digest: 'B'.repeat(64) } },
  { expectedWork: { ...version, extra: 1 } },
  { expectedMaintenanceGeneration: -1 },
];

test('both recovery commands refuse the same malformed identity and version fields before effects', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-recovery-field-matrix-'));
  const args = ['--mode', 'apply', '--project-root', root, '--request', 'request.json'];

  try {
    for (const { recover, base } of commands) {
      const prefix =
        recover === recoverIssuedSourceReport ? 'issued Source report recovery' : 'failed prewriter owner recovery';

      expect(() => recover(['--mode', 'apply', '--mode', 'inspect', '--request', 'request.json'])).toThrow(
        prefix + ': arguments invalid',
      );
      expect(() => recover(['--mode', 'status', '--project-root', root, '--request', 'request.json'])).toThrow(
        prefix + ': mode invalid',
      );

      for (const change of refused) {
        const bytes = JSON.stringify({ ...base, ...applyVersions, ...change });
        const file = path.join(root, 'request.json');
        writeFileSync(file, bytes);

        expect(() => recover(args)).toThrow(
          /request shape or owner invalid|expected Host and Journal versions invalid/,
        );
        expect(readFileSync(file, 'utf8')).toBe(bytes);
        expect(readdirSync(root)).toEqual(['request.json']);
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
