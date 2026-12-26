import assert from 'node:assert/strict';
import { expect } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { run } from '../../bin/run.ts';
import type { RuntimeInitializationReceipt } from '../../src/config/initialization-record.js';
import { matchesRunError, createFixture } from './run-entrypoint-shared.ts';
import {
  withDecoderRoot,
  decoderFiles,
  stoppedDecoderArgs,
  expectNoDecoderWorkspace,
} from './run-entrypoint-decoder.ts';

const stoppedSourceDecoderRequest = (
  initialization: Pick<
    RuntimeInitializationReceipt,
    'workspace_id' | 'repository_id' | 'project_ids' | 'integrations_digest'
  >,
) => ({
  workspace_id: initialization.workspace_id,
  identity: {
    repository_id: initialization.repository_id,
    project_ids: [...initialization.project_ids],
    integrations_digest: initialization.integrations_digest,
    work_id: 'decoder-prefix-only',
  },
  attempt: 1,
  expectedWork: { revision: 1, digest: 'a'.repeat(64) },
  expectedLedger: { revision: 1, digest: 'b'.repeat(64) },
  expectedJournal: { revision: 1, digest: 'c'.repeat(64) },
  nativeSessionHandle: 'decoder-prefix-only',
  observation: {
    schema: 'VidaSessionObservation/v1',
    status: 'reported_complete',
    summary: 'decoder prefix only',
    output_digest: 'd'.repeat(64),
    action_id: 'decoder-prefix-only',
    host_attempt_id: 'decoder-prefix-only',
    issue_id: 'decoder-prefix-only',
    agent_id: 'decoder-prefix-only',
    tool_call_ref: 'decoder-prefix-only',
    changed_paths: [],
    evidence_refs: [],
  },
  terminalEvidence: {
    schema: 'StoppedSourceTerminalEvidence/v1',
    native_actor: 'decoder-prefix-only',
    observation_ref: 'missing-terminal-record.json',
    owner_decision_ref: 'missing-owner-record.json',
    terminal: 'partial_stopped',
  },
  candidateSnapshot: { schema: 'UnverifiedSourceSnapshot/v1', entries: [] },
});

type StoppedDecoderPrefix = ReturnType<typeof stoppedSourceDecoderRequest>;

const checkTerminalCapture = async () => {
  await withDecoderRoot('vida-run-stopped-terminal-', `Retained failed stopped-source terminal root`, async (root) => {
    const { config, initialization, initializationPath } = createFixture(root),
      requestPath = path.join(root, 'request.json'),
      terminalPath = path.join(root, 'terminal-record.json'),
      baseRequest = stoppedSourceDecoderRequest(initialization),
      request = {
        ...baseRequest,
        terminalEvidence: {
          ...baseRequest.terminalEvidence,
          observation_ref: 'terminal-record.json',
        },
      },
      requestBytes = Buffer.from(JSON.stringify(request)),
      terminalBytes = Buffer.from('{}\n'),
      assertFiles = decoderFiles(root, initializationPath);

    writeFileSync(requestPath, requestBytes);

    for (const [byteLength, message] of [
      [terminalBytes.length, 'actual terminal fixture evidence differs'],
      [65536, 'actual terminal fixture evidence differs'],
      [65537, 'Terminal evidence exceeds bound'],
    ] as const) {
      const candidateBytes = Buffer.alloc(byteLength, 0x20);
      terminalBytes.copy(candidateBytes);
      writeFileSync(terminalPath, candidateBytes);
      await assert.rejects(run(stoppedDecoderArgs(root)), matchesRunError(message));

      assertFiles(requestBytes);
      expect(readFileSync(terminalPath)).toEqual(candidateBytes);
      expectNoDecoderWorkspace(root, config, true);
    }
  });
};

export { type StoppedDecoderPrefix, stoppedSourceDecoderRequest, checkTerminalCapture };
