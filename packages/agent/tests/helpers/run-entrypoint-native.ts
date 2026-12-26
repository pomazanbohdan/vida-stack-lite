import assert from 'node:assert/strict';
import { expect } from 'bun:test';
import { sessionHandoffDatabasePath } from '../../src/orchestration/persistent-session-handoff.ts';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { run } from '../../bin/run.ts';
import { matchesRunError, createFixture } from './run-entrypoint-shared.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { isObjectValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';
import {
  withDecoderRoot,
  retiredDecoderArgs,
  decoderFiles,
  expectNoDecoderWorkspace,
} from './run-entrypoint-decoder.ts';
import { retiredSourceDecoderRequest } from './run-entrypoint-retired.ts';

type RetiredSourceNativeCase = {
  name: string;
  artifact: unknown;
  message: string;
  patch?: string;
  requestByteLength?: number;
  reference?: string;
  fileKind?: 'symlink' | 'hardlink' | 'directory' | 'oversized';
};

type RetiredSourceNativeGroup = {
  name: string;
  cases: readonly RetiredSourceNativeCase[];
};

const retiredDecoderTurn = (items: unknown[], turnId = 'fixture-turn') => ({
  id: turnId,
  status: 'interrupted',
  items,
});

const retiredDecoderArtifact = (
  turns: unknown[],
  threadId = 'fixture-thread',
  schema = 'RetiredSourceTurnRead/v1',
) => ({
  schema,
  data: { thread: { id: threadId, status: { type: 'interrupted' } }, turns },
});

const retiredDecoderCommand = (outputText = 'fixture readonly output') => ({
  id: 'fixture-command',
  type: 'commandExecution',
  command: 'fixture readonly output',
  status: 'completed',
  exitCode: 0,
  output: { text: outputText, truncated: false },
});

const untrustedIssuedAction = {
  request: { action_id: 'foreign-action', stage_id: 'foreign-stage', scope_digest: 'd'.repeat(64) },
  action: { action_id: 'foreign-action', stage_id: 'foreign-stage', scope_digest: 'd'.repeat(64) },
  issue_id: 'foreign-issue',
  host_attempt_id: 'foreign-attempt',
  development_packet: {
    schema: 'DevelopmentTaskPacket/v1',
    work_item_id: 'foreign-work',
    attempt: 1,
    packet_id: 'foreign-packet',
    digest: 'e'.repeat(64),
  },
};

const unmatchedRequest = { ...untrustedIssuedAction.request, action_id: 'a'.repeat(64) };
const unmatchedAction = { ...untrustedIssuedAction.action, action_id: 'a'.repeat(64) };

const noIssuedActionOutput = JSON.stringify([
  null,
  { status: 'wave_issued', issue_id: 'foreign-issue', host_attempt_id: 'foreign-attempt' },
  {
    status: 'wave_issued',
    issue_id: '00000000-0000-4000-8000-000000000001',
    host_attempt_id: 'foreign-attempt',
  },
  {
    schema: 'VidaAgentRunResult/v1',
    issued_actions: [
      null,
      {},
      { ...untrustedIssuedAction, development_packet: null },
      untrustedIssuedAction,
      { ...untrustedIssuedAction, request: unmatchedRequest },
      { ...untrustedIssuedAction, request: unmatchedRequest, action: unmatchedAction },
      {
        ...untrustedIssuedAction,
        request: unmatchedRequest,
        action: unmatchedAction,
        issue_id: '00000000-0000-4000-8000-000000000001',
      },
    ],
    stdout: '{invalid-json',
  },
  0,
]);

const retiredDecoderBaselineArtifact = retiredDecoderArtifact([
  retiredDecoderTurn([retiredDecoderCommand(noIssuedActionOutput)]),
]);

const retiredDecoderBaselineBytes = Buffer.from(JSON.stringify(retiredDecoderBaselineArtifact));
// These matching strings are untrusted decoder inputs, never an admitted issue or native witness.

const untrustedBoundAction = {
  ...untrustedIssuedAction,
  request: unmatchedRequest,
  action: unmatchedAction,
  issue_id: '00000000-0000-4000-8000-000000000001',
  host_attempt_id: 'b'.repeat(64),
  development_packet: { ...untrustedIssuedAction.development_packet, work_item_id: 'unaccepted-fixture-work' },
};

const untrustedBoundWave = {
  status: 'wave_issued',
  issue_id: untrustedBoundAction.issue_id,
  host_attempt_id: untrustedBoundAction.host_attempt_id,
  packet_id: untrustedBoundAction.development_packet.packet_id,
};

const retiredDecoderIssuedArtifact = (actions: unknown[], waves: unknown[], extraItems: unknown[] = []) =>
  retiredDecoderArtifact([
    retiredDecoderTurn([
      retiredDecoderCommand(JSON.stringify([{ schema: 'VidaAgentRunResult/v1', issued_actions: actions }, ...waves])),
      ...extraItems,
    ]),
  ]);

const untrustedEditCommand =
  'def edit(file,transform):\n p=root/file\n p.write_bytes(transform(p.read_bytes()))\nedit("docs/untrusted.ts", transform)';

async function checkUntrustedRetiredDecoder() {
  await withDecoderRoot(
    'vida-retired-decoder-scope-',
    `Retained untrusted retired-source decoder fixture`,
    async (root) => {
      const { config, initializationPath } = createFixture(root);
      const sourcePath = 'docs/untrusted.ts';
      const candidatePath = path.join(root, sourcePath);
      const candidateBytes = Buffer.from('export const untrustedFixture = true;\n');
      writeFileSync(candidatePath, candidateBytes);
      const ownerHandle = `fixture-owner-${randomUUID()}`;
      const base = retiredSourceDecoderRequest(config, root, ownerHandle);
      const summary = 'Untrusted parser input, never an admitted native outcome';

      const request = {
        ...base,
        nativeTurnEvidenceRef: '.tmp/untrusted-turn.json',
        actionId: untrustedBoundAction.request.action_id,
        issueId: untrustedBoundAction.issue_id,
        expectedWork: { revision: 1, digest: 'c'.repeat(64) },
        expectedLedger: { revision: 1, digest: 'd'.repeat(64) },
        expectedJournal: { revision: 1, digest: 'e'.repeat(64) },
        observation: {
          schema: 'VidaSessionObservation/v1',
          action_id: untrustedBoundAction.request.action_id,
          issue_id: untrustedBoundAction.issue_id,
          host_attempt_id: untrustedBoundAction.host_attempt_id,
          agent_id: base.terminalEvidence.original_actor_id,
          tool_call_ref: 'fixture:untrusted-decoder',
          status: 'reported_failed',
          summary,
          output_digest: canonicalJsonDigest(summary),
          changed_paths: [sourcePath],
          evidence_refs: ['local://fixture/untrusted-decoder'],
        },
        terminalEvidence: {
          ...base.terminalEvidence,
          operator_thread_id: ownerHandle,
          action_id: untrustedBoundAction.request.action_id,
          issue_id: untrustedBoundAction.issue_id,
          host_attempt_id: untrustedBoundAction.host_attempt_id,
        },
        candidateSnapshot: {
          ...base.candidateSnapshot,
          entries: [
            {
              path: sourcePath,
              exists: true,
              size: candidateBytes.length,
              sha256: createHash('sha256').update(candidateBytes).digest('hex'),
            },
          ],
        },
      };

      const artifact = retiredDecoderIssuedArtifact(
        [untrustedBoundAction],
        [untrustedBoundWave],
        [
          {
            id: 'untrusted-source-path',
            type: 'fileChange',
            status: 'completed',
            changes: [{ path: candidatePath, diff: { text: 'untrusted fixture diff', truncated: false } }],
          },
        ],
      );

      const artifactPath = path.join(root, '.tmp/untrusted-turn.json');
      const requestPath = path.join(root, 'request.json');
      const requestBytes = Buffer.from(JSON.stringify(request));
      const artifactBytes = Buffer.from(JSON.stringify(artifact));
      const configPath = path.join(root, 'agent-runtime.config.v1.yaml');
      const configBytes = readFileSync(configPath);
      const initializationBytes = readFileSync(initializationPath);
      mkdirSync(path.dirname(artifactPath), { recursive: true });
      writeFileSync(artifactPath, artifactBytes);
      writeFileSync(requestPath, requestBytes);
      expect(existsSync(path.join(root, config.control.work_root))).toBe(false);

      const args = retiredDecoderArgs(root, ownerHandle);
      const alteredCandidate = Buffer.from(candidateBytes);
      alteredCandidate[0] = alteredCandidate[0]! ^ 1;

      try {
        writeFileSync(candidatePath, alteredCandidate);
        await assert.rejects(run(args), { message: 'Retired-source candidate changed after attribution' });
        expect(existsSync(sessionHandoffDatabasePath(root, config))).toBe(false);
        expect(existsSync(path.join(root, config.control.work_root))).toBe(false);
      } finally {
        writeFileSync(candidatePath, candidateBytes);
      }

      await assert.rejects(run(args), (error: unknown): error is { code: 'ENOENT'; path: string } => {
        assert.ok(error && isObjectValue(error) && 'code' in error && 'path' in error);
        assert.equal(error.code, 'ENOENT');
        assert.ok(isStringValue(error.path));
        assert.equal(path.basename(error.path), path.basename(config.control.work_root));

        return true;
      });
      expect(readFileSync(requestPath)).toEqual(requestBytes);
      expect(readFileSync(artifactPath)).toEqual(artifactBytes);
      expect(readFileSync(candidatePath)).toEqual(candidateBytes);
      expect(readFileSync(configPath)).toEqual(configBytes);
      expect(readFileSync(initializationPath)).toEqual(initializationBytes);
      expect(existsSync(sessionHandoffDatabasePath(root, config))).toBe(false);
      expect(existsSync(path.join(root, config.control.work_root))).toBe(false);
    },
  );
}

const retiredSourceNativeGroups: readonly RetiredSourceNativeGroup[] = [
  {
    name: 'raw request byte bounds',
    cases: [
      {
        name: 'request at one MiB still reaches issue mapping',
        requestByteLength: 1048576,
        artifact: retiredDecoderBaselineArtifact,
        message: 'Retired-source original issue mapping differs',
      },
      {
        name: 'request beyond one MiB is rejected before decoding',
        requestByteLength: 1048577,
        artifact: retiredDecoderBaselineArtifact,
        message: 'Retired-source request exceeds bound',
      },
    ],
  },
  {
    name: 'untrusted patch descriptor guards',
    cases: [
      {
        name: 'retained patch has no path headers',
        patch: 'untrusted non-patch text\n',
        message: 'Retired-source patch paths are missing',
      },
      {
        name: 'retained patch path is outside scope',
        patch: 'diff --git a/docs/untrusted.ts b/docs/untrusted.ts\n',
        message: 'Retired-source mutation path is outside the original scope',
      },
      {
        name: 'excluded patch path cannot hide a remaining out-of-scope path',
        patch: 'diff --git a/docs/skipped.ts b/docs/skipped.ts\ndiff --git a/docs/untrusted.ts b/docs/untrusted.ts\n',
        command: 'git apply --exclude="docs/skipped.ts" .tmp/untrusted.patch',
        message: 'Retired-source mutation path is outside the original scope',
      },
    ].map(({ name, patch, command = 'git apply .tmp/untrusted.patch', message }) => ({
      name,
      patch,
      artifact: retiredDecoderIssuedArtifact(
        [untrustedBoundAction],
        [untrustedBoundWave],
        [{ ...retiredDecoderCommand(), id: 'untrusted-patch-descriptor', command }],
      ),
      message,
    })),
  },
  {
    name: 'untrusted source path guards',
    cases: ['docs/untrusted.ts', '/untrusted-source.ts'].map((sourcePath) => ({
      name: `file change outside the empty decoder scope: ${sourcePath}`,
      artifact: retiredDecoderIssuedArtifact(
        [untrustedBoundAction],
        [untrustedBoundWave],
        [
          {
            id: 'untrusted-source-path',
            type: 'fileChange',
            status: 'completed',
            changes: [{ path: sourcePath, diff: { text: 'untrusted diff text', truncated: false } }],
          },
        ],
      ),
      message: 'Retired-source mutation path is outside the original scope',
    })),
  },
  {
    name: 'untrusted command attribution guards',
    cases: [
      {
        name: 'write syntax without resolved paths',
        command: 'writeFileSync("docs/untrusted.ts", "untrusted")',
        message: 'Retired-source command mutation paths are unresolved: untrusted-command-attribution',
      },
      {
        name: 'direct Path write is outside scope',
        command: 'Path("docs/untrusted.ts").write_text("untrusted")',
      },
      {
        name: 'bound Path variable write is outside scope',
        command: 'p = Path("docs/untrusted.ts")\np.write_text("untrusted")',
      },
      {
        name: 'Path writable context is outside scope',
        command: 'with Path("docs/untrusted.ts").open("w") as stream: pass',
      },
      {
        name: 'root-relative writable context is outside scope',
        command: 'with (root/"docs/untrusted.ts").open("w") as stream: pass',
      },
      {
        name: 'failed command is unresolved',
        command: 'Path("docs/untrusted.ts").write_text("untrusted")',
        exitCode: 1,
        message: 'Retired-source command effect is unresolved',
      },
      {
        name: 'patch command has no retained reference',
        command: 'git apply',
        message: 'Retired-source patch outcome is unresolved',
      },
      {
        name: 'patch command has ambiguous retained references',
        command: 'git apply .tmp/first.patch .tmp/second.patch',
        message: 'Retired-source patch outcome is unresolved',
      },
      {
        name: 'failed patch command is unresolved',
        command: 'git apply .tmp/untrusted.patch',
        exitCode: 1,
        message: 'Retired-source patch outcome is unresolved',
      },
      {
        name: 'patch check cannot conceal an out-of-scope write',
        command: 'git apply --check .tmp/untrusted.patch; Path("docs/untrusted.ts").write_text("untrusted")',
      },
    ].map(
      ({ name, command, exitCode = 0, message = 'Retired-source mutation path is outside the original scope' }) => ({
        name,
        artifact: retiredDecoderIssuedArtifact(
          [untrustedBoundAction],
          [untrustedBoundWave],
          [{ ...retiredDecoderCommand(), id: 'untrusted-command-attribution', command, exitCode }],
        ),
        message,
      }),
    ),
  },
  {
    name: 'untrusted edit report guards',
    cases: [
      {
        name: 'edit report is not JSON',
        output: 'untrusted non-JSON output',
        message: 'Retired-source document edit result is unresolved',
      },
      {
        name: 'edit report is not an object',
        output: 'null',
        message: 'Retired-source document edit paths differ from the recorded command',
      },
      {
        name: 'edit report claims an undeclared path',
        output: JSON.stringify({ updated: ['docs/foreign.ts'] }),
        message: 'Retired-source document edit paths differ from the recorded command',
      },
      {
        name: 'declared edit path remains outside the original scope',
        output: JSON.stringify({ updated: ['docs/untrusted.ts'] }),
        message: 'Retired-source mutation path is outside the original scope',
      },
    ].map(({ name, output, message }) => ({
      name,
      artifact: retiredDecoderIssuedArtifact(
        [untrustedBoundAction],
        [untrustedBoundWave],
        [{ ...retiredDecoderCommand(output), id: 'untrusted-edit-report', command: untrustedEditCommand }],
      ),
      message,
    })),
  },
  {
    name: 'untrusted issue mapping cardinality guards',
    cases: [
      { name: 'matching action without matching wave', actions: [untrustedBoundAction], waves: [] },
      { name: 'matching wave without matching action', actions: [], waves: [untrustedBoundWave] },
      {
        name: 'ambiguous matching actions',
        actions: [untrustedBoundAction, untrustedBoundAction],
        waves: [untrustedBoundWave],
      },
      {
        name: 'ambiguous matching waves',
        actions: [untrustedBoundAction],
        waves: [untrustedBoundWave, untrustedBoundWave],
      },
    ].map(({ name, actions, waves }) => ({
      name,
      artifact: retiredDecoderIssuedArtifact(actions, waves),
      message: 'Retired-source original issue mapping differs',
    })),
  },
  {
    name: 'untrusted packet binding guards',
    cases: [
      {
        name: 'packet belongs to another work',
        candidate: {
          ...untrustedBoundAction,
          development_packet: { ...untrustedBoundAction.development_packet, work_item_id: 'foreign-work' },
        },
      },
      {
        name: 'packet belongs to another attempt',
        candidate: {
          ...untrustedBoundAction,
          development_packet: { ...untrustedBoundAction.development_packet, attempt: 2 },
        },
      },
      {
        name: 'packet differs from the issued wave',
        candidate: {
          ...untrustedBoundAction,
          development_packet: { ...untrustedBoundAction.development_packet, packet_id: 'foreign-packet-id' },
        },
      },
      {
        name: 'packet digest is not a SHA-256 value',
        candidate: {
          ...untrustedBoundAction,
          development_packet: { ...untrustedBoundAction.development_packet, digest: 'untrusted-digest' },
        },
      },
      {
        name: 'action stage differs from its request',
        candidate: { ...untrustedBoundAction, action: { ...untrustedBoundAction.action, stage_id: 'other-stage' } },
      },
      {
        name: 'action scope differs from its request',
        candidate: {
          ...untrustedBoundAction,
          action: { ...untrustedBoundAction.action, scope_digest: 'f'.repeat(64) },
        },
      },
    ].map(({ name, candidate }) => ({
      name,
      artifact: retiredDecoderIssuedArtifact([candidate], [untrustedBoundWave]),
      message: 'Retired-source original issued packet binding differs',
    })),
  },
  {
    name: 'untrusted file change guards',
    cases: [
      { name: 'file change status is unresolved', status: 'unknown', changes: [] },
      { name: 'file change collection is absent', changes: null },
      { name: 'file change entry is not an object', changes: [null] },
      { name: 'file change path is not a string', changes: [{ path: null, diff: { text: '', truncated: false } }] },
      { name: 'file change diff is not an object', changes: [{ path: 'src/probe.ts', diff: null }] },
      {
        name: 'file change diff text is not a string',
        changes: [{ path: 'src/probe.ts', diff: { text: null, truncated: false } }],
      },
      {
        name: 'file change truncation is not a boolean',
        changes: [{ path: 'src/probe.ts', diff: { text: '', truncated: null } }],
      },
      {
        name: 'file change diff is truncated',
        changes: [{ path: 'src/probe.ts', diff: { text: 'untrusted partial diff', truncated: true } }],
        message: 'Retired-source file-change evidence is incomplete',
      },
    ].map(({ name, status = 'completed', changes, message = 'Retired-source file-change event is unresolved' }) => ({
      name,
      artifact: retiredDecoderIssuedArtifact(
        [untrustedBoundAction],
        [untrustedBoundWave],
        [{ id: 'untrusted-file-change', type: 'fileChange', status, changes }],
      ),
      message,
    })),
  },
  {
    name: 'artifact and item shape guards',
    cases: [
      {
        name: 'unsupported read schema',
        artifact: retiredDecoderArtifact([retiredDecoderTurn([])], 'fixture-thread', 'RetiredSourceTurnRead/v0'),
        message: 'Retired-source native evidence contract differs',
      },
      {
        name: 'turn cardinality',
        artifact: retiredDecoderArtifact([]),
        message: 'Retired-source native evidence contract differs',
      },
      {
        name: 'turn item collection',
        artifact: retiredDecoderArtifact([{ id: 'fixture-turn', status: 'interrupted', items: null }]),
        message: 'Retired-source turn is invalid',
      },
      {
        name: 'item record shape',
        artifact: retiredDecoderArtifact([retiredDecoderTurn([null])]),
        message: 'Retired-source thread item is invalid',
      },
    ],
  },
  {
    name: 'thread and turn binding guards',
    cases: [
      {
        name: 'thread identity',
        artifact: retiredDecoderArtifact([retiredDecoderTurn([])], 'unbound-thread'),
        message: 'Retired-source original thread or interrupted turn differs',
      },
      {
        name: 'turn identity',
        artifact: retiredDecoderArtifact([retiredDecoderTurn([], 'unbound-turn')]),
        message: 'Retired-source original thread or interrupted turn differs',
      },
      {
        name: 'forbidden final agent message',
        artifact: retiredDecoderArtifact([
          retiredDecoderTurn([{ id: 'fixture-final', type: 'agentMessage', phase: 'final' }]),
        ]),
        message: 'Retired-source original thread or interrupted turn differs',
      },
    ],
  },
  {
    name: 'command inventory guards',
    cases: [
      {
        name: 'empty command inventory',
        artifact: retiredDecoderArtifact([retiredDecoderTurn([])]),
        message: 'Retired-source complete command inventory is absent',
      },
      {
        name: 'unresolved command outcome',
        artifact: retiredDecoderArtifact([retiredDecoderTurn([{ ...retiredDecoderCommand(), status: 'unknown' }])]),
        message: 'Retired-source command inventory has a duplicate or unresolved outcome',
      },
      {
        name: 'duplicate command identity',
        artifact: retiredDecoderArtifact([retiredDecoderTurn([retiredDecoderCommand(), retiredDecoderCommand()])]),
        message: 'Retired-source command inventory has a duplicate or unresolved outcome',
      },
      {
        name: 'incomplete command output',
        artifact: retiredDecoderArtifact([
          retiredDecoderTurn([{ ...retiredDecoderCommand(), output: { text: 1, truncated: false } }]),
        ]),
        message: 'Retired-source command output is incomplete',
      },
    ],
  },
  {
    name: 'command evidence guards',
    cases: [
      {
        name: 'truncated command output remains incomplete evidence',
        artifact: retiredDecoderArtifact([
          retiredDecoderTurn([
            { ...retiredDecoderCommand(), output: { text: 'untrusted partial output', truncated: true } },
          ]),
        ]),
        message: 'Retired-source truncated command output could hide an effect',
      },
      {
        name: 'truncated command with a write command remains unsafe',
        artifact: retiredDecoderArtifact([
          retiredDecoderTurn([
            {
              ...retiredDecoderCommand(),
              command: 'Get-Content source.ts | Set-Content source.ts',
              output: { text: 'partial read', truncated: true },
            },
          ]),
        ]),
        message: 'Retired-source truncated command output could hide an effect',
      },
    ],
  },
  {
    name: 'remaining artifact and command shape bounds',
    cases: [
      {
        name: 'decoded artifact must be an object',
        artifact: [],
        message: 'Retired-source native evidence must be an object',
      },
      {
        name: 'thread status type must be nonempty',
        artifact: {
          ...retiredDecoderArtifact([retiredDecoderTurn([retiredDecoderCommand()])]),
          data: {
            ...retiredDecoderArtifact([retiredDecoderTurn([retiredDecoderCommand()])]).data,
            thread: { id: 'fixture-thread', status: { type: '' } },
          },
        },
        message: 'Retired-source original thread or interrupted turn differs',
      },
      {
        name: 'turn status must remain interrupted',
        artifact: retiredDecoderArtifact([{ ...retiredDecoderTurn([retiredDecoderCommand()]), status: 'completed' }]),
        message: 'Retired-source original thread or interrupted turn differs',
      },
      {
        name: 'turn item count is bounded',
        artifact: retiredDecoderArtifact([
          retiredDecoderTurn(
            Array.from({ length: 4097 }, (_, index) => ({
              ...retiredDecoderCommand(),
              id: `fixture-command-${index}`,
            })),
          ),
        ]),
        message: 'Retired-source original thread or interrupted turn differs',
      },
    ],
  },
  {
    name: 'remaining command inventory bounds',
    cases: [
      {
        name: 'item identity must be a string',
        artifact: retiredDecoderArtifact([retiredDecoderTurn([{ ...retiredDecoderCommand(), id: null }])]),
        message: 'Retired-source thread item is invalid',
      },
      {
        name: 'command text must be a string',
        artifact: retiredDecoderArtifact([retiredDecoderTurn([{ ...retiredDecoderCommand(), command: null }])]),
        message: 'Retired-source command inventory has a duplicate or unresolved outcome',
      },
      {
        name: 'command exit code must be an integer',
        artifact: retiredDecoderArtifact([retiredDecoderTurn([{ ...retiredDecoderCommand(), exitCode: 0.5 }])]),
        message: 'Retired-source command inventory has a duplicate or unresolved outcome',
      },
      {
        name: 'command inventory has a maximum size',
        artifact: retiredDecoderArtifact([
          retiredDecoderTurn(
            Array.from({ length: 513 }, (_, index) => ({
              ...retiredDecoderCommand(),
              id: `fixture-command-${index}`,
            })),
          ),
        ]),
        message: 'Retired-source complete command inventory is absent',
      },
    ],
  },
  {
    name: 'native evidence reference guards',
    cases: [
      {
        name: 'reference must name retained temporary evidence',
        artifact: retiredDecoderArtifact([retiredDecoderTurn([retiredDecoderCommand()])]),
        reference: 'request.json',
        message: 'Retired-source native evidence must reference a retained .tmp read',
      },
      {
        name: 'reference must remain inside the project root',
        artifact: retiredDecoderArtifact([retiredDecoderTurn([retiredDecoderCommand()])]),
        reference: '.tmp/../..',
        message: 'Retired-source native evidence path differs',
      },
    ],
  },
  {
    name: 'native evidence file identity guards',
    cases: [
      {
        name: 'symbolic link is refused',
        artifact: retiredDecoderArtifact([retiredDecoderTurn([retiredDecoderCommand()])]),
        fileKind: 'symlink',
        message: 'Retired-source native evidence path differs',
      },
      {
        name: 'hard link is refused',
        artifact: retiredDecoderArtifact([retiredDecoderTurn([retiredDecoderCommand()])]),
        fileKind: 'hardlink',
        message: 'Retired-source native evidence path differs',
      },
      {
        name: 'directory is refused as evidence',
        artifact: retiredDecoderArtifact([retiredDecoderTurn([retiredDecoderCommand()])]),
        fileKind: 'directory',
        message: 'Retired-source native evidence path differs',
      },
    ],
  },
  {
    name: 'native evidence byte bound',
    cases: [
      {
        name: 'artifact exceeds five MiB',
        artifact: null,
        fileKind: 'oversized',
        message: 'Retired-source native evidence changed or exceeds its bound',
      },
    ],
  },
  {
    name: 'command forms accepted up to original issue mapping',
    cases: [
      {
        name: 'missing output remains a valid absent output',
        artifact: retiredDecoderArtifact([retiredDecoderTurn([{ ...retiredDecoderCommand(), output: undefined }])]),
        message: 'Retired-source original issue mapping differs',
      },
      {
        name: 'truncated read-only command remains prefix-accepted',
        artifact: retiredDecoderArtifact([
          retiredDecoderTurn([
            {
              ...retiredDecoderCommand(),
              command: 'Get-Content source.ts',
              output: { text: 'partial read', truncated: true },
            },
          ]),
        ]),
        message: 'Retired-source original issue mapping differs',
      },
    ],
  },
];

async function checkRetiredNativeCase(index: number, entry: RetiredSourceNativeCase) {
  await withDecoderRoot(
    'vida-run-retired-native-',
    `Retained failed retired-source native decoder root (${entry.name})`,
    async (root) => {
      const { config, initializationPath } = createFixture(root),
        requestPath = path.join(root, 'request.json'),
        artifactPath = path.join(root, '.tmp', 'untrusted-turn.json'),
        targetPath = path.join(root, '.tmp', 'private-target.json'),
        patchPath = path.join(root, '.tmp', 'untrusted.patch'),
        patchBytes = entry.patch === undefined ? undefined : Buffer.from(entry.patch),
        ownerHandle = `fixture-owner-${randomUUID()}`,
        actionId = 'a'.repeat(64),
        hostAttemptId = 'b'.repeat(64),
        issueId = '00000000-0000-4000-8000-000000000001',
        base = retiredSourceDecoderRequest(config, root, ownerHandle),
        request = {
          ...base,
          nativeTurnEvidenceRef: '.tmp/untrusted-turn.json',
          actionId,
          issueId,
          observation: {
            schema: 'VidaSessionObservation/v1',
            action_id: actionId,
            host_attempt_id: hostAttemptId,
            issue_id: issueId,
            agent_id: 'fixture:decoder-only',
            tool_call_ref: 'fixture:decoder-only',
            status: 'reported_failed',
            summary: 'Untrusted decoder fixture',
            output_digest: 'c'.repeat(64),
            evidence_refs: [],
          },
          terminalEvidence: {
            ...base.terminalEvidence,
            action_id: actionId,
            issue_id: issueId,
            host_attempt_id: hostAttemptId,
          },
        },
        requestBytes = Buffer.from(JSON.stringify(request)),
        artifactBytes = Buffer.from(JSON.stringify(entry.artifact)),
        assertFiles = decoderFiles(root, initializationPath),
        args = retiredDecoderArgs(root, ownerHandle);

      let expectedRequestBytes = requestBytes;

      const assertUnchanged = (
        expectedArtifact: typeof artifactBytes,
        fileKind?: RetiredSourceNativeCase['fileKind'],
      ) => {
        assertFiles(expectedRequestBytes);

        if (fileKind === 'directory') {
          expect(lstatSync(artifactPath).isDirectory()).toBe(true);
          expect(readdirSync(artifactPath)).toEqual([]);
        } else expect(readFileSync(artifactPath)).toEqual(expectedArtifact);

        if (fileKind === 'symlink') {
          expect(lstatSync(artifactPath).isSymbolicLink()).toBe(true);
          expect(readlinkSync(artifactPath)).toBe(targetPath);
        }

        if (fileKind === 'hardlink') {
          expect(lstatSync(artifactPath).nlink).toBe(2);
          expect(lstatSync(artifactPath).ino).toBe(lstatSync(targetPath).ino);
        }

        if (fileKind === 'symlink' || fileKind === 'hardlink') expect(readFileSync(targetPath)).toEqual(artifactBytes);

        if (patchBytes !== undefined) expect(readFileSync(patchPath)).toEqual(patchBytes);
        expectNoDecoderWorkspace(root, config);
      };

      mkdirSync(path.dirname(artifactPath), { recursive: true });
      writeFileSync(requestPath, requestBytes);

      if (patchBytes !== undefined) writeFileSync(patchPath, patchBytes);

      if (index === 0) {
        // Each group checks the shared control once; candidate fixtures stay isolated.
        writeFileSync(artifactPath, retiredDecoderBaselineBytes);
        await assert.rejects(run(args), matchesRunError('Retired-source original issue mapping differs'));
        assertUnchanged(retiredDecoderBaselineBytes);
      }

      let candidateBytes = artifactBytes;

      if (entry.reference !== undefined) {
        expectedRequestBytes = Buffer.from(JSON.stringify({ ...request, nativeTurnEvidenceRef: entry.reference }));
        writeFileSync(requestPath, expectedRequestBytes);
      }

      if (entry.requestByteLength !== undefined) {
        expect(requestBytes.length).toBeLessThanOrEqual(entry.requestByteLength);
        expectedRequestBytes = Buffer.alloc(entry.requestByteLength, 0x20);
        requestBytes.copy(expectedRequestBytes);
        writeFileSync(requestPath, expectedRequestBytes);
      }

      if (entry.fileKind !== undefined && index === 0) unlinkSync(artifactPath);

      if (entry.fileKind === 'symlink' || entry.fileKind === 'hardlink') {
        writeFileSync(targetPath, artifactBytes);

        if (entry.fileKind === 'symlink') symlinkSync(targetPath, artifactPath);
        else linkSync(targetPath, artifactPath);
      } else if (entry.fileKind === 'directory') {
        mkdirSync(artifactPath);
      } else if (entry.fileKind === 'oversized') {
        candidateBytes = Buffer.alloc(5 * 1024 * 1024 + 1, 0x20);
        writeFileSync(artifactPath, candidateBytes);
      } else {
        writeFileSync(artifactPath, artifactBytes);
      }

      await assert.rejects(run(args), matchesRunError(entry.message));
      assertUnchanged(candidateBytes, entry.fileKind);
    },
  );
}

export { checkUntrustedRetiredDecoder, retiredSourceNativeGroups, checkRetiredNativeCase };
