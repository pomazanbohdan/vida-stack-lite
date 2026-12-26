import assert from 'node:assert/strict';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { run } from '../bin/run.ts';
import {
  matchesRunError,
  createFixture,
  packageRoot,
  setupFixture,
  teardownFixture,
} from './helpers/run-entrypoint-shared.ts';
import { checkAbsentSession, checkConsistentSession } from './helpers/run-entrypoint-inspection.ts';
import {
  checkCompletedRelease,
  checkResearchReference,
  checkRecoveryOperation,
  checkHistoricalRelease,
  checkActionContext,
  checkScopedSnapshot,
  checkSelectors,
  checkReadonlyPlan,
  checkObservedFrontier,
  checkActionHelpers,
} from './helpers/run-entrypoint-guards.ts';
import { checkLeaseRecovery, checkUncertainGroup } from './helpers/run-entrypoint-lease.ts';
import { checkCutoffOwner } from './helpers/run-entrypoint-cutoff.ts';
import { checkMalformedSignals, checkTaskSourceOptions } from './helpers/run-entrypoint-options.ts';
import { checkBundleCache } from './helpers/run-entrypoint-cache.ts';
import { checkForwardParser } from './helpers/run-entrypoint-forward.ts';
import {
  checkRepeatedGeneration,
  checkMalformedRepair,
  checkMalformedRepairEvidence,
  checkMalformedForward,
  checkLinkedForwardRecords,
} from './helpers/run-entrypoint-refusals.ts';
import {
  checkSpecialHelperModes,
  checkInterruptedRetirement,
  checkEmptyRequests,
} from './helpers/run-entrypoint-requests.ts';
import { checkDurablePublication } from './helpers/run-entrypoint-durability.ts';
import { checkDeliveryProposal } from './helpers/run-entrypoint-proposal.ts';
import { checkPublicContinuation } from './helpers/run-entrypoint-continuation.ts';
import { checkClearJournal } from './helpers/run-entrypoint-journal.ts';
import { checkAuthorityInputIntegrity } from './helpers/run-entrypoint-integrity.ts';
import { checkRecoveryCallerHistory } from './helpers/run-entrypoint-caller.ts';
import { checkHistoricalOwnerDecoders } from './helpers/run-entrypoint-historical.ts';
import { checkRetiredDecoderFields } from './helpers/run-entrypoint-retired.ts';
import {
  type StoppedDecoderPrefix,
  stoppedSourceDecoderRequest,
  checkTerminalCapture,
} from './helpers/run-entrypoint-stopped.ts';
import {
  withDecoderRoot,
  decoderFiles,
  stoppedDecoderArgs,
  expectNoDecoderWorkspace,
} from './helpers/run-entrypoint-decoder.ts';
import { checkStoppedSourceAuthorization } from './helpers/run-entrypoint-authorization.ts';
import {
  checkUntrustedRetiredDecoder,
  retiredSourceNativeGroups,
  checkRetiredNativeCase,
} from './helpers/run-entrypoint-native.ts';
import { checkFailedDelivery, checkFailedOwner } from './helpers/run-entrypoint-delivery.ts';

setupFixture();

afterAll(teardownFixture);

const mutationMode = process.env.AGENT_RUNTIME_MUTATION_PART === 'bun';
const v8CoverageMode = process.env.AGENT_RUNTIME_V8_COVERAGE === '1';
const nativeCoverageMode = process.env.AGENT_RUNTIME_NATIVE_COVERAGE_MAIN === '1';

const checks = [
  [
    'readonly local inspection validates decoded rows and retains uncertain journal custody without writes',
    checkAbsentSession,
  ],
  ['readonly local inspection keeps Work, Ledger and Journal on one committed snapshot', checkConsistentSession],
  ['completed readonly release guard blocks only a matching current-work release', checkCompletedRelease],
  ['research source reference guards the JSON record and source_id string type', checkResearchReference],
  ['recovery operation guard returns a retained operation and rejects a missing one', checkRecoveryOperation],
  ['historical release inspection selects supplied CAS only for apply mode', checkHistoricalRelease],
  ['historical context guards preserve only configured action context records', checkActionContext],
  ['historical scoped snapshot guard validates ordered entries and readonly owner records', checkScopedSnapshot],
  ['run filesystem and selector guards preserve caller-visible decisions', checkSelectors],
  ['readonly release validators preserve plans, unique matches, arrays and CLI errors', checkReadonlyPlan],
  ['observed readonly frontier rejects the exact finite negative matrix', checkObservedFrontier],
  ['run action helpers preserve packet-only, observation, and non-research decisions', checkActionHelpers],
  [
    'lease recovery eligibility denies repeat advice while retaining expiry, CAS and redaction diagnostics',
    checkLeaseRecovery,
  ],
  ['unknown prepared group retains native raw output when post-return diagnostics fail', checkUncertainGroup],
  [
    'cutoff SQLite exclusion rejects a live owner and recovers after process termination without an orphan marker',
    checkCutoffOwner,
    20000,
  ],
  ['run special commands reject malformed separate signals before helper dispatch', checkMalformedSignals],
  [
    'task-source routing rejects mixed, invalid and incomplete options before project side effects',
    checkTaskSourceOptions,
  ],
  ['owned run fixtures pin the selected bundle before the child starts', checkBundleCache],
  ['forward journal parser returns JSON records and rejects non-record lines', checkForwardParser],
  [
    'forward authority rejects a repeated generation and an eight-record parent chain before reading',
    checkRepeatedGeneration,
  ],
  ['repair authority rejects malformed first controller records without writes', checkMalformedRepair],
  [
    'repair authority rejects malformed review evidence at its evidence boundary without writes',
    checkMalformedRepairEvidence,
  ],
  ['forward authority rejects malformed first controller records without writes', checkMalformedForward],
  ['run special helper tops reject malformed argv and modes before repository effects', checkSpecialHelperModes],
] as const;

for (const [name, check, timeout] of checks) test(name, check, timeout);

test.serial('durable controller publication preserves cleanup and afterimage failures', checkDurablePublication);

if (!mutationMode && !v8CoverageMode && !nativeCoverageMode) {
  test(
    'validates an accepted delivery proposal through public run in ordinary integration',
    checkDeliveryProposal,
    90_000,
  );
}

if (mutationMode || v8CoverageMode || nativeCoverageMode) {
  test(
    'public run handles delivered-work inspect, issue retry, report retry and conflict without opening the old engine',
    checkPublicContinuation,
  );

  test(
    'forward authority parses an admitted CLEAR journal and rejects a noncanonical mapped-document identity',
    checkClearJournal,
    120000,
  );

  test(
    'forward authority refuses linked malformed records before reading review receipts or writing',
    checkLinkedForwardRecords,
  );

  test('repair and forward authority validate evidence without mutating inputs', checkAuthorityInputIntegrity);

  test(
    'interrupted source retirement decoders reject malformed requests before database access',
    checkInterruptedRetirement,
  );

  test(
    'run special helper request decoders refuse empty records before opening a workspace database',
    checkEmptyRequests,
  );

  test(
    'recovery review caller-history decoder refuses malformed nested shapes before workspace effects',
    checkRecoveryCallerHistory,
  );

  test(
    'historical owner release decoders reject malformed requests before authority or effects',
    checkHistoricalOwnerDecoders,
  );

  test(
    'run retired-source decoder rejects deeper malformed request fields before native reads or workspace writes',
    checkRetiredDecoderFields,
  );

  const stoppedSourceDecoderMalformedCases = [
    [
      'request byte bounds',
      [
        {
          label: 'exact request limit still validates the decoded binding',
          byteLength: 1048576,
          change: (r: StoppedDecoderPrefix) => ({ ...r, identity: { ...r.identity, repository_id: 7 } }),
        },
        {
          label: 'request beyond one MiB',
          byteLength: 1048577,
          change: (r: StoppedDecoderPrefix) => ({ ...r, identity: { ...r.identity, repository_id: 7 } }),
          message: 'Capture request exceeds bound',
        },
      ],
    ],
    [
      'context',
      [
        {
          label: 'repository binding',
          change: (r: StoppedDecoderPrefix) => ({ ...r, identity: { ...r.identity, repository_id: 7 } }),
        },
        {
          label: 'revision',
          change: (r: StoppedDecoderPrefix) => ({ ...r, expectedWork: { ...r.expectedWork, revision: '1' } }),
        },
        { label: 'attempt', change: (r: StoppedDecoderPrefix) => ({ ...r, attempt: '1' }) },
        { label: 'owner handle', change: (r: StoppedDecoderPrefix) => ({ ...r, nativeSessionHandle: 7 }) },
      ],
    ],
    [
      'observation',
      [
        {
          label: 'action binding',
          change: (r: StoppedDecoderPrefix) => ({ ...r, observation: { ...r.observation, action_id: 7 } }),
        },
        {
          label: 'status',
          change: (r: StoppedDecoderPrefix) => ({ ...r, observation: { ...r.observation, status: 'unknown' } }),
        },
        {
          label: 'changed paths',
          change: (r: StoppedDecoderPrefix) => ({ ...r, observation: { ...r.observation, changed_paths: [7] } }),
        },
      ],
    ],
    [
      'evidence',
      [
        {
          label: 'terminal state',
          change: (r: StoppedDecoderPrefix) => ({
            ...r,
            terminalEvidence: { ...r.terminalEvidence, terminal: 'completed' },
          }),
        },
        {
          label: 'entry collection',
          change: (r: StoppedDecoderPrefix) => ({ ...r, candidateSnapshot: { ...r.candidateSnapshot, entries: {} } }),
        },
        {
          label: 'entry size',
          change: (r: StoppedDecoderPrefix) => ({
            ...r,
            candidateSnapshot: {
              ...r.candidateSnapshot,
              entries: [{ path: 'candidate.ts', sha256: 'e'.repeat(64), size: null }],
            },
          }),
        },
      ],
    ],
  ] as const;

  test.each(stoppedSourceDecoderMalformedCases)(
    'run stopped-source request %s rejects malformed nested predicates before workspace access',
    async (_group, cases) => {
      for (const [index, entry] of cases.entries()) {
        await withDecoderRoot(
          'vida-run-stopped-decoder-',
          `Retained failed stopped-source decoder root (${entry.label})`,
          async (root) => {
            const { config, initialization, initializationPath } = createFixture(root);
            const requestPath = path.join(root, 'request.json');

            const assertFiles = decoderFiles(root, initializationPath);
            const request = stoppedSourceDecoderRequest(initialization);
            const args = stoppedDecoderArgs(root);

            if (index === 0) {
              writeFileSync(requestPath, JSON.stringify(request));
              await assert.rejects(
                run(args),
                (error: unknown): error is NodeJS.ErrnoException =>
                  error instanceof Error &&
                  'code' in error &&
                  error.code === 'ENOENT' &&
                  'path' in error &&
                  error.path === path.join(root, 'missing-terminal-record.json'),
              );
            }

            const payload = Buffer.from(JSON.stringify(entry.change(request)));
            const requestBytes = 'byteLength' in entry ? Buffer.alloc(entry.byteLength, 0x20) : payload;

            if ('byteLength' in entry) {
              expect(payload.length).toBeLessThanOrEqual(entry.byteLength);
              payload.copy(requestBytes);
            }

            writeFileSync(requestPath, requestBytes);
            const message = 'message' in entry ? entry.message : 'Capture workspace/root binding differs';
            await assert.rejects(run(args), matchesRunError(message));
            assertFiles(requestBytes);
            expectNoDecoderWorkspace(root, config, true);
          },
        );
      }
    },
  );

  test(
    'run stopped-source capture rejects an unrecognized terminal record before workspace access',
    checkTerminalCapture,
  );

  describe(() => {
    let expectedCandidateBinding: string;
    beforeAll(async () => {
      const { developmentControllerBinding } = await import('../bin/development-controller.ts');
      expectedCandidateBinding = developmentControllerBinding(packageRoot);
    });

    test('run stopped-source apply rejects an escaping authorization path before validating review receipts', () =>
      checkStoppedSourceAuthorization(expectedCandidateBinding));
  });

  test(
    'untrusted retired-source decoder reaches missing workspace refusal without accepting a capture',
    checkUntrustedRetiredDecoder,
  );

  test.each(retiredSourceNativeGroups.map(({ name, cases }) => [name, cases] as const))(
    'run retired-source native decoder rejects %s before persistence',
    async (_name, cases) => {
      for (const [index, entry] of cases.entries()) {
        await checkRetiredNativeCase(index, entry);
      }
    },
  );
}

test('persists a terminal failed delivery report without delivery preparation', checkFailedDelivery, 90_000);

test('failed prewriter owner recovery rejects non-string arguments before repository access', checkFailedOwner);
