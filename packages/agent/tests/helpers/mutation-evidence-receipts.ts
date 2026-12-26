import {
  buildMutationTestCommand,
  executionIdentityDigest,
  type mutationReceiptMatches,
} from '../../tooling/mutation-evidence.ts';

const sandboxRoot = '/tmp/mutation-evidence/stryker-tmp';
const cwd = `${sandboxRoot}/sandbox-123abc`;
const command = buildMutationTestCommand('/opt/bun', ['tests/one.test.mjs'], '/tmp/mutation-evidence/one.xml');

const identity = {
  schema: 'MutationExecutionIdentity/v2',
  bun_executable: '/opt/bun',
  bun_executable_file: { device: '1', inode: '2', size: '3', modified_ns: '4' },
  bun_version: '1.4.2',
  platform: 'linux',
  arch: 'x64',
  cwd,
  package_root: cwd,
  sandbox_root: sandboxRoot,
  command,
  test_files: ['tests/one.test.mjs'],
  source_fingerprint: 'a'.repeat(64),
  test_fingerprint: 'b'.repeat(64),
  tool_fingerprint: 'c'.repeat(64),
};

const inputs = {
  source_fingerprint: identity.source_fingerprint,
  test_fingerprint: identity.test_fingerprint,
  tool_fingerprint: identity.tool_fingerprint,
};

const identityDigest = executionIdentityDigest(identity);

const receipt = () => ({
  schema: 'MutationRunnerReceipt/v3',
  run_id: '123e4567-e89b-12d3-a456-426614174000',
  partition: 'sample',
  active_mutant_id: null,
  test_files: ['tests/one.test.mjs'],
  input_fingerprint: 'd'.repeat(64),
  ...inputs,
  command: [...command.slice(0, -1), '--reporter-outfile=<one.xml>'],
  execution_identity: identity,
  execution_identity_digest: identityDigest,
  execution_identity_after_digest: identityDigest,
  spawn_error: null,
  timed_out: false,
  signal: null,
  exit_code: 0,
  process_custody: {
    pid: 54321,
    terminationObserved: true,
    unrefCalled: false,
    attempts: [],
  },
  junit_file: 'sample-dry-run.xml',
  junit_sha256: 'e'.repeat(64),
  junit_bytes: 10,
  body_events_file: 'sample-dry-run.body.jsonl',
  body_events_sha256: 'a'.repeat(64),
  body_events_bytes: 0,
  stdout_file: 'sample-dry-run.stdout.log',
  stderr_file: 'sample-dry-run.stderr.log',
  stdout_capture: { bytes: 0, sha256: 'f'.repeat(64), retained_bytes: 0, truncated: false },
  stderr_capture: { bytes: 0, sha256: 'f'.repeat(64), retained_bytes: 0, truncated: false },
});

const expected = {
  runId: '123e4567-e89b-12d3-a456-426614174000',
  partition: 'sample',
  mutantId: null,
  tests: ['tests/one.test.mjs'],
  inputs,
  fingerprint: 'd'.repeat(64),
  junitFile: 'sample-dry-run.xml',
  bodyEventsFile: 'sample-dry-run.body.jsonl',
  stdoutFile: 'sample-dry-run.stdout.log',
  stderrFile: 'sample-dry-run.stderr.log',
  command,
  sandboxRoot,
  executionIdentity: { ...identity, cwd: sandboxRoot, package_root: sandboxRoot },
};

const capture = {
  mode: 'diagnostic-v2' as const,
  file: 'per-test-coverage.json' as const,
  bytes: 123,
  sha256: '9'.repeat(64),
};

const testContext = {
  root: '/tmp/mutation-evidence/sample-dry-run.adapters/configured-test-context',
  inputs: [{ path: '_repository/test-context/AGENTS.md', sha256: '1'.repeat(64) }],
};

const withCapture = { ...expected, perTestCapture: capture };
const withContext = { ...expected, testContext };

type Row = [...Parameters<typeof mutationReceiptMatches>, boolean];

export const receipts = {
  'binds baseline receipt to the exact test, command, runtime, cwd and sandbox': [[receipt(), expected, true]],
  'per-test capture receipt is parent-opt-in, fixed-name and byte-digest bound': [
    [{ ...receipt(), per_test_capture: capture }, expected, false],
    [receipt(), withCapture, false],
    [{ ...receipt(), per_test_capture: capture }, withCapture, true],
    ...[
      undefined,
      null,
      { ...capture, mode: 'other' },
      { ...capture, file: 'foreign.json' },
      { ...capture, bytes: 0 },
      { ...capture, bytes: 4 * 1024 * 1024 + 1 },
      { ...capture, bytes: 1.5 },
      { ...capture, sha256: 'A'.repeat(64) },
      { ...capture, sha256: 'f'.repeat(63) },
      { ...capture, extra: true },
      { ...capture, sha256: '8'.repeat(64) },
    ].map((per_test_capture): Row => [{ ...receipt(), per_test_capture }, withCapture, false]),
  ],
  'rejects a changed after-execution identity digest with the original identity otherwise intact': [
    [{ ...receipt(), execution_identity_after_digest: '0'.repeat(64) }, expected, false],
  ],
  'binds a configured context receipt to its private root and exact captured inputs': [
    [{ ...receipt(), test_context: testContext }, withContext, true],
    ...[
      undefined,
      null,
      { ...testContext, root: '/tmp/shared-context' },
      { ...testContext, inputs: [] },
      { ...testContext, inputs: [{ ...testContext.inputs[0], sha256: '2'.repeat(64) }] },
    ].map((test_context): Row => [{ ...receipt(), test_context }, withContext, false]),
  ],
  'rejects stale IDs, changed selection, runtime/cwd drift, command and fingerprints': [
    { run_id: 'stale' },
    { partition: 'other' },
    { active_mutant_id: 'mutant-1' },
    { test_files: ['tests/other.test.mjs'] },
    { input_fingerprint: 'f'.repeat(64) },
    { command: ['bun', 'test', 'tests/other.test.mjs'] },
    { execution_identity: { ...identity, platform: 'darwin' } },
    {
      execution_identity: { ...identity, cwd: '/tmp/foreign/sandbox-abc', package_root: '/tmp/foreign/sandbox-abc' },
    },
    { timed_out: true },
    { signal: 9 },
    { signal: 0 },
    { spawn_error: 'ENOENT' },
    { process_custody: { pid: 54321, terminationObserved: false, unrefCalled: true, attempts: [] } },
  ].map((change): Row => [{ ...receipt(), ...change }, expected, false]),
} satisfies Record<string, Row[]>;
