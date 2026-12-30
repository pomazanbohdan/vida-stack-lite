import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { assertCliSubprocess } from '../tooling/mutation-cli-child.ts';
import { runCompletedReadOnlyCapture } from '../bin/capture-completed-readonly.ts';
import { preparedFixture } from './helpers/documentation-policy-fixture.ts';
import { rejectionReason } from './helpers/expect-rejection.ts';

async function deniedCapture(
  { f, baseline }: Awaited<ReturnType<typeof preparedFixture>>,
  input: Omit<Parameters<typeof runCompletedReadOnlyCapture>[0], 'root'>,
) {
  const snapshot = () =>
    ['.agent/work/session-handoff.v1.sqlite', baseline.path, f.policyPath].map((file) =>
      readFileSync(path.join(f.root, file)),
    );

  const before = snapshot();
  const phases: string[] = [];

  const failure = await rejectionReason(
    runCompletedReadOnlyCapture({ ...input, root: f.root }, { onPhase: (phase) => phases.push(phase) }),
  );

  expect(phases).toEqual([]);
  expect(snapshot()).toEqual(before);

  return failure;
}

test('completed readonly capture denies unadmitted source before observation or owner effects', async () => {
  const fixture = await preparedFixture();
  const { f } = fixture;
  const operationId = 'unapproved-capture';
  const admissionIntent = path.join(f.root, '.agent/cutover', operationId, 'forward-intent.v1.json');
  mkdirSync(path.dirname(admissionIntent), { recursive: true });
  expect(existsSync(admissionIntent)).toBe(false);
  const requestPath = '.agent/work/unapproved-capture/request.json';
  const report = '.agent/work/unapproved-capture/report.json';
  const reportPath = path.join(f.root, report);
  expect(existsSync(reportPath)).toBe(false);
  f.put(
    requestPath,
    f.json({
      work_id: f.work,
      project_ids: ['fixture-project'],
      attempt: 1,
      native_session_handle: 'fixture-session',
      user_request_pointer: 'TEST SETUP: authorized policy addition',
      expected_work: { revision: 1, digest: 'a'.repeat(64) },
      expected_ledger: { revision: 1, digest: 'b'.repeat(64) },
      expected_journal: { revision: 1, digest: 'c'.repeat(64) },
      reports: [report],
    }),
  );
  const failure = await deniedCapture(fixture, { payloadRoot: path.dirname(f.bundle), operationId, requestPath });
  expect(failure).toMatchObject({ code: 'ENOENT', path: admissionIntent });
  expect(existsSync(admissionIntent)).toBe(false);
  expect(existsSync(reportPath)).toBe(false);
  expect(readFileSync(path.join(f.root, f.policyPath), 'utf8')).toBe(f.json(f.oldPolicy));
}, 30000);

test('completed readonly capture rejects an invalid active selector before reading its request', async () => {
  const fixture = await preparedFixture();
  const { f } = fixture;
  f.put(
    '.agent/active-runtime-selector.v1.json',
    f.json({
      schema: 'ActiveRuntimeSelector/v1',
      generation: '../outside-selected-generation',
      payload_manifest_sha256: '1'.repeat(64),
    }),
  );
  const requestPath = '.agent/work/missing-capture-request.json';
  const entry = path.resolve(import.meta.dir, '../bin/capture-completed-readonly.ts');

  const args = [
    '--project-root',
    f.root,
    '--payload-root',
    f.bundle,
    '--forward-operation',
    'selector-boundary',
    '--capture-request',
    requestPath,
  ];

  for (const extra of [[], ['--dangling'], ['--unknown', 'other'], ['--project-root', f.root]]) {
    assertCliSubprocess(
      {
        executable: process.execPath,
        argv: ['--no-env-file', '--no-install', entry, ...args, ...extra],
        options: { encoding: 'utf8', windowsHide: true, timeout: 10000 },
      },
      (result) => {
        expect(result.status).toBe(1);
        expect(result.stderr).toContain(
          extra.length ? 'capture arguments are malformed' : 'selected generation invalid',
        );
        expect(result.stdout).toBe('');
      },
    );
  }

  const failure = await deniedCapture(fixture, {
    payloadRoot: f.bundle,
    operationId: 'selector-boundary',
    requestPath,
  });

  expect(failure).toBeInstanceOf(Error);

  if (!(failure instanceof Error)) throw failure;
  expect(failure.message).toContain('selected generation invalid');
  expect(existsSync(path.join(f.root, requestPath))).toBe(false);
}, 30000);
