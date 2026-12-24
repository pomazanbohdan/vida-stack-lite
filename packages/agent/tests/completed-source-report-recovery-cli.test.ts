import { expect, test } from 'bun:test';

import { recoverCompletedSourceReport } from '../bin/recover-completed-source-report.ts';
import { validateCompletedSourceReportRecoveryRequest } from '../src/orchestration/completed-source-report-recovery.ts';

const cases: ReadonlyArray<{ name: string; args: string[]; cause: string }> = [
  {
    name: 'empty argument list',
    args: [],
    cause: 'mode, project root and request are required',
  },
  {
    name: 'unsupported mode',
    args: ['--mode', 'resume', '--project-root', '/tmp/vida-project', '--request', 'request.json'],
    cause: 'mode invalid',
  },
  {
    name: 'duplicate option',
    args: ['--mode', 'inspect', '--mode', 'plan', '--project-root', '/tmp/vida-project'],
    cause: 'argument is duplicated',
  },
  {
    name: 'unknown option set',
    args: ['--mode', 'inspect', '--project-root', '/tmp/vida-project', '--unexpected', 'value'],
    cause: 'unexpected argument set',
  },
  {
    name: 'relative project root',
    args: ['--mode', 'inspect', '--project-root', 'relative/project', '--request', 'request.json'],
    cause: 'project root must be absolute',
  },
  {
    name: 'noncanonical absolute project root',
    args: ['--mode', 'inspect', '--project-root', '/tmp/vida-project/../vida-project', '--request', 'request.json'],
    cause: 'project root must be canonical',
  },
];

test('completed Source report recovery rejects invalid CLI ingress before filesystem or recovery effects', () => {
  for (const { name, args, cause } of cases) {
    let message: string | undefined;

    try {
      recoverCompletedSourceReport(args);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }

    expect(message, name).toBe(`completed Source report recovery: ${cause}`);
  }
});

test('completed Source report request envelope rejects symbol, hidden and accessor fields without reading them', () => {
  const keys =
    'schema identity attempt actionId issueId hostAttemptId nativeSessionHandle leaseGeneration expectedWork expectedLedger expectedJournal expectedMaintenanceGeneration initialContinuationId initialContinuationRequestDigest frontierReceiptId frontierRequestDigest sourceReservationDigest originalSourceAuthorizationDigest originalSourceScopeDigest evolvedJournalSourceScopeDigest reportId reportDigest sourceDiffDigest reportSourcePaths nextJournal sourceSnapshotRef sourceDiffRef changedPaths oldRuntimeCodeDigest oldRuntimeCodePaths currentRuntimeCodeDigest currentRuntimeCodePaths oldManifestRef oldManifestDigest oldInstallRef currentManifestRef currentManifestDigest currentInstallRef systemUpdateRef systemUpdateOperationId nativeSelfAttestationDigest terminalCallerObservationRef terminalCommandReceiptRef';

  let reads = 0;

  const envelope = () => Object.fromEntries(keys.split(' ').map((key) => [key, null]));

  const getter = Object.defineProperty(envelope(), 'attempt', { enumerable: true, get: () => (reads += 1) });
  const hidden = Object.defineProperty(envelope(), 'attempt', { enumerable: false });

  for (const [value, cause] of [
    [{ ...envelope(), [Symbol('extra')]: 1 }, 'request fields differ'],
    [Object.defineProperty(envelope(), 'extra', { value: 1 }), 'request fields differ'],
    [hidden, 'request fields must be data properties'],
    [getter, 'request fields must be data properties'],
  ] as const)
    expect(() => validateCompletedSourceReportRecoveryRequest(value)).toThrow(cause);
  expect(reads).toBe(0);
});
