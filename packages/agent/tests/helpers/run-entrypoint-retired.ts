import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { run } from '../../bin/run.ts';
import type { AgentRuntimeConfig } from '../../src/config/runtime-config.ts';
import { matchesRunError, createFixture } from './run-entrypoint-shared.ts';
import { deriveWorkspaceId } from '../../src/index.ts';
import {
  decoderIdentity,
  withDecoderRoot,
  decoderFiles,
  retiredDecoderArgs,
  expectNoDecoderWorkspace,
} from './run-entrypoint-decoder.ts';

const retiredSourceDecoderRequest = (config: AgentRuntimeConfig, root: string, ownerHandle: string) => ({
  schema: 'RetiredSourceCapture/v1',
  workspace_id: deriveWorkspaceId(config.repository.repository_id, root),
  operatorHandle: ownerHandle,
  nativeTurnEvidenceRef: 'unread-fixture-native-turn',
  identity: decoderIdentity(config, 'unaccepted-fixture-work'),
  attempt: 1,
  actionId: 'unaccepted-fixture-action',
  issueId: 'unaccepted-fixture-issue',
  expectedWork: { revision: 1, digest: 'fixture-work-digest' },
  expectedLedger: { revision: 1, digest: 'fixture-ledger-digest' },
  expectedJournal: { revision: 1, digest: 'fixture-journal-digest' },
  expectedMaintenanceGeneration: 0,
  retirementOperationId: 'unaccepted-fixture-operation',
  retirementClaimId: 'unaccepted-fixture-claim',
  observation: { host_attempt_id: 'unaccepted-fixture-host-attempt' },
  terminalEvidence: {
    schema: 'RetiredSourceTerminalEvidence/v1',
    source_thread_id: 'fixture-thread',
    source_turn_id: 'fixture-turn',
    source_thread_status: 'interrupted',
    source_turn_status: 'interrupted',
    operator_thread_id: 'fixture-operator-thread',
    original_actor_id: 'fixture-actor',
    final_message_id: null,
    action_id: 'unaccepted-fixture-action',
    issue_id: 'unaccepted-fixture-issue',
    host_attempt_id: 'unaccepted-fixture-host-attempt',
    active_source_writer_ids: [],
    observed_commands: [],
    original_tool_records: [],
    later_grants: [],
  },
  candidateSnapshot: { schema: 'UnverifiedSourceSnapshot/v1', entries: [] },
});

async function checkRetiredDecoderFields() {
  const expectedMessage = 'Retired-source request workspace or owner binding differs';

  type DecoderPrefix = ReturnType<typeof retiredSourceDecoderRequest>;

  const cases = [
    {
      name: 'maintenance generation type',
      change: (request: DecoderPrefix) => ({ ...request, expectedMaintenanceGeneration: '0' }),
    },
    {
      name: 'safe positive attempt',
      change: (request: DecoderPrefix) => ({ ...request, attempt: 1.5 }),
    },
    {
      name: 'observation host attempt type',
      change: (request: DecoderPrefix) => ({ ...request, observation: { host_attempt_id: 1 } }),
    },
    {
      name: 'terminal evidence schema',
      change: (request: DecoderPrefix) => ({
        ...request,
        terminalEvidence: { ...request.terminalEvidence, schema: 'RetiredSourceTerminalEvidence/v0' },
      }),
    },
    {
      name: 'terminal final message nullability',
      change: (request: DecoderPrefix) => ({
        ...request,
        terminalEvidence: { ...request.terminalEvidence, final_message_id: 'message' },
      }),
    },
    {
      name: 'observed command truncation flag',
      change: (request: DecoderPrefix) => ({
        ...request,
        terminalEvidence: {
          ...request.terminalEvidence,
          observed_commands: [
            {
              ref: 'command-ref',
              status: 'completed',
              exit_code: 0,
              command_sha256: 'command-digest',
              output_sha256: null,
              output_present: false,
            },
          ],
        },
      }),
    },
    {
      name: 'candidate entry nonnegative size',
      change: (request: DecoderPrefix) => ({
        ...request,
        candidateSnapshot: {
          ...request.candidateSnapshot,
          entries: [{ path: 'candidate.ts', sha256: 'candidate-digest', size: -1 }],
        },
      }),
    },
    {
      name: 'original tool record must be completed',
      change: (request: DecoderPrefix) => ({
        ...request,
        terminalEvidence: {
          ...request.terminalEvidence,
          original_tool_records: [
            {
              call_ref: 'untrusted-record',
              actor_id: 'untrusted-actor',
              action_id: request.actionId,
              issue_id: request.issueId,
              host_attempt_id: request.observation.host_attempt_id,
              status: 'failed',
              changed_paths: [],
            },
          ],
        },
      }),
    },
    {
      name: 'original tool record changed paths must be strings',
      change: (request: DecoderPrefix) => ({
        ...request,
        terminalEvidence: {
          ...request.terminalEvidence,
          original_tool_records: [
            {
              call_ref: 'untrusted-record',
              actor_id: 'untrusted-actor',
              action_id: request.actionId,
              issue_id: request.issueId,
              host_attempt_id: request.observation.host_attempt_id,
              status: 'completed',
              changed_paths: [null],
            },
          ],
        },
      }),
    },
    {
      name: 'later grant requires a string evidence reference',
      change: (request: DecoderPrefix) => ({
        ...request,
        terminalEvidence: {
          ...request.terminalEvidence,
          later_grants: [
            {
              work_id: 'untrusted-work',
              ticket_id: 'untrusted-ticket',
              claim_id: 'untrusted-claim',
              actor_id: 'untrusted-actor',
              action_id: request.actionId,
              issue_id: request.issueId,
              host_attempt_id: request.observation.host_attempt_id,
              changed_paths: [],
              evidence_ref: 7,
            },
          ],
        },
      }),
    },
  ];

  for (const entry of cases) {
    await withDecoderRoot(
      'vida-run-retired-decoder-',
      `Retained failed retired-source decoder root (${entry.name})`,
      async (root) => {
        const { config, initializationPath } = createFixture(root),
          requestPath = path.join(root, 'request.json'),
          ownerHandle = `fixture-owner-${randomUUID()}`,
          base = retiredSourceDecoderRequest(config, root, ownerHandle),
          requestBytes = Buffer.from(`${JSON.stringify(entry.change(base))}\n`),
          assertFiles = decoderFiles(root, initializationPath);

        const args = retiredDecoderArgs(root, ownerHandle);
        writeFileSync(requestPath, JSON.stringify(base));
        await assert.rejects(run(args), { name: 'ZodError' });
        writeFileSync(requestPath, requestBytes);
        await assert.rejects(run(args), matchesRunError(expectedMessage));
        assertFiles(requestBytes);
        expectNoDecoderWorkspace(root, config);
      },
    );
  }
}

export { checkRetiredDecoderFields, retiredSourceDecoderRequest };
