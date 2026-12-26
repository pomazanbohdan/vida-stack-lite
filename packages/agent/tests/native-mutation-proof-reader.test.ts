import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readNativeMutationPartitionProof } from '../tooling/native-mutation-proof-reader.ts';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import { expectAsyncReturned, expectRejection } from './helpers/expect-rejection.ts';
import { canonicalJson } from '../src/contracts/canonical-json-core.ts';
import { qualityFingerprint, sha256, testSelectionFingerprint } from '../tooling/bun-coverage-evidence.ts';
import {
  buildMutationTestCommand,
  executionIdentityDigest,
  executionIdentityForInvocation,
  junitOutcome,
  parseMutationBodyEvents,
  recordedMutationCommand,
} from '../tooling/mutation-evidence.ts';
import { mutationPartitionSourceBinding, mutationTestContextBinding } from '../tooling/mutation-command-runner.ts';
import {
  mutationGeneratedUniverse,
  planMutationBatches,
  validateNativeMutationPartitionProof,
  type NativeMutationBatchResult,
  type NativeMutationProofEvidence,
  type NativeMutationReceiptReference,
} from '../tooling/mutation-map.ts';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

const reportFields = {
  schema: 'CandidateNativeMutationReport/v1',
  producer_kind: 'native-instrumenter-batches/v1',
  qualification_scope: 'partition',
  full_qualification: false,
  status: 'pilot-pass',
  required_effective_score: 1,
  effective_score: 1,
  mutants: 1,
  killed: 1,
  non_killed: [],
  unknown_mutants: [],
};

async function withRoot(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'native-proof-reader-'));
  const deadline = performance.now() + 5_000;

  try {
    await run(root);

    if (performance.now() >= deadline) throw new Error('Native mutation proof fixture exceeded its cleanup deadline.');
  } catch (error) {
    console.error('Retained failed native mutation proof fixture: ' + root);
    throw error;
  }

  try {
    await rm(root, { recursive: true, force: true });
  } catch (cleanup) {
    console.error(`Retained native mutation proof fixture after cleanup failure: ${root}`);
    throw cleanup;
  }
}

async function writeRecord(root: string, file: string, value: unknown, flag: 'wx' | 'w' = 'wx') {
  const bytes = await writeRaw(root, file, JSON.stringify(value) + '\n', flag);

  return { file, bytes: bytes.length, sha256: digest(bytes) };
}

async function writeRaw(root: string, file: string, value: string, flag: 'wx' | 'w' = 'wx') {
  const bytes = Buffer.from(value);
  await writeFile(path.join(root, file), bytes, { flag });

  return bytes;
}

async function prepareInputs(root: string, invocationExecutable: string, scope: 'global' | 'partition') {
  const sourceText = 'export const enabled = true;\n';
  const test = 'import { expect, test } from "bun:test"; test("enabled", () => expect(true).toBe(true));\n';

  for (const directory of ['src', 'tests', 'stryker-tmp']) await mkdir(path.join(root, directory), { recursive: true });
  await writeFile(path.join(root, 'src/runtime-kernel.ts'), sourceText);
  await writeFile(path.join(root, 'tests/runtime-kernel-boundary.test.ts'), test);
  const tests = [...partition.tests];

  const testSelection =
    scope === 'partition'
      ? { mode: 'focused-diagnostic' as const, contour: partition.name, sources: [...partition.sources].sort(), tests }
      : { mode: 'full-current-test-set' as const, tests };

  const sourceInputs = [{ path: 'src/runtime-kernel.ts', sha256: digest(Buffer.from(sourceText)) }];
  const testInputs = [{ path: tests[0]!, sha256: digest(Buffer.from(test)) }];
  const toolInputs: Array<{ path: string; sha256: string }> = [];

  const fingerprints = {
    source_fingerprint: sha256(canonicalJson(sourceInputs)!),
    test_fingerprint: testSelectionFingerprint(testSelection, testInputs),
    tool_fingerprint: sha256(canonicalJson(toolInputs)!),
  };

  const partitionSource = mutationPartitionSourceBinding(partition.name, partition.sources, sourceInputs)!;
  const selection = { partition: partition.name, input_fingerprint: qualityFingerprint(fingerprints), ...fingerprints };
  const binding = { run_id: 'synthetic-run', ...selection, partition_sources: partitionSource.sourceInputs };

  const descriptor = {
    schema: scope === 'partition' ? 'MutationInputDescriptor/v4' : 'MutationInputDescriptor/v3',
    ...selection,
    partition_sources: partitionSource.sources,
    partition_source_inputs: partitionSource.sourceInputs,
    partition_source_fingerprint: partitionSource.fingerprint,
    tests,
    test_selection: testSelection,
    test_inputs: testInputs,
    tool_inputs: toolInputs,
  };

  const image = {
    universe: mutationGeneratedUniverse(root, binding, [
      {
        fileName: 'src/runtime-kernel.ts',
        location: { start: { line: 0, column: 0 }, end: { line: 0, column: 1 } },
        mutatorName: 'BooleanLiteral',
        replacement: 'false',
        id: 'mutant-1',
      },
    ]),
  };

  const plan = planMutationBatches(root, binding, image.universe, 1);

  const artifacts = {
    generated_image: await writeRecord(root, 'generated-image.json', image),
    batch_plan: await writeRecord(root, 'batch-plan.json', plan),
    input_descriptor: await writeRecord(root, 'input-descriptor.json', descriptor),
  };

  const sandboxRoot = path.join(root, 'stryker-tmp');

  const parentIdentity = {
    schema: 'MutationExecutionIdentity/v2',
    bun_executable: process.execPath,
    bun_executable_sha256: '1'.repeat(64),
    bun_executable_file: { device: '1', inode: '2', size: '3', modified_ns: '4', changed_ns: '5' },
    bun_version: 'synthetic',
    platform: process.platform,
    arch: process.arch,
    cwd: sandboxRoot,
    package_root: sandboxRoot,
    sandbox_root: sandboxRoot,
    command: [],
    test_files: tests,
    ...fingerprints,
  };

  const runner = { root, invocationExecutable, binding, parentIdentity, toolInputs, selection };

  return { runner, sourceInputs, artifacts, image, plan };
}

type Runner = Awaited<ReturnType<typeof prepareInputs>>['runner'];

const capture = (bytes: Buffer) => ({
  bytes: bytes.length,
  sha256: digest(bytes),
  retained_bytes: bytes.length,
  truncated: false,
});

async function rawRun(inputs: Runner, id: string | null) {
  const { root, invocationExecutable, binding, parentIdentity, toolInputs } = inputs;
  const { test_files: tests, sandbox_root: sandboxRoot } = parentIdentity;
  const failures = id === null ? 0 : 1;
  const suffix = id === null ? 'dry-run' : sha256(id);
  const base = `${partition.name}-${suffix}`;
  const junitFile = `${base}.xml`;
  const stdoutFile = `${base}.stdout.log`;
  const stderrFile = `${base}.stderr.log`;
  const bodyFile = `${base}.body.jsonl`;

  const event =
    id === null ? '' : JSON.stringify({ ...assertionEvent, activation: { mutant_id: id, hit_count: 1 } }) + '\n';

  const counts = `tests="1" assertions="1" failures="${failures}" errors="0" skipped="0"`;
  const label = id === null ? 'baseline' : '[mutation-body:1] assertion';
  const ending = id === null ? '/>' : '><failure type="AssertionError">assertion failed</failure></testcase>';
  const junit = `<testsuites ${counts}><testsuite name="selected" file="${tests[0]}" ${counts}><testcase name="${label}" classname="selected" file="${tests[0]}" assertions="1"${ending}</testsuite></testsuites>`;

  const junitBytes = await writeRaw(root, junitFile, junit);
  const stdout = await writeRaw(root, stdoutFile, 'synthetic runtime stdout\n');
  const stderr = await writeRaw(root, stderrFile, '');
  const body = await writeRaw(root, bodyFile, event);
  const launcherStdout = await writeRaw(root, 'launcher-' + suffix + '.stdout.log', '');
  const launcherStderr = await writeRaw(root, 'launcher-' + suffix + '.stderr.log', '');
  const command = buildMutationTestCommand(invocationExecutable, tests, path.join(root, junitFile));

  const childIdentity = {
    ...executionIdentityForInvocation(parentIdentity, command, tests),
    cwd: path.join(sandboxRoot, 'sandbox-native'),
    package_root: path.join(sandboxRoot, 'sandbox-native'),
  };

  const identityDigest = executionIdentityDigest(childIdentity);
  const processCustody = { pid: 123, terminationObserved: true, unrefCalled: false, attempts: [] };

  const receipt = {
    schema: 'MutationRunnerReceipt/v3',
    run_id: binding.run_id,
    ...inputs.selection,
    active_mutant_id: id,
    test_files: tests,
    command: recordedMutationCommand(command),
    execution_identity: childIdentity,
    execution_identity_digest: identityDigest,
    execution_identity_after_digest: identityDigest,
    test_context: mutationTestContextBinding(path.join(root, junitFile), toolInputs),
    spawn_error: null,
    timed_out: false,
    signal: null,
    exit_code: failures,
    process_custody: processCustody,
    junit_file: junitFile,
    junit_sha256: digest(junitBytes),
    junit_bytes: junitBytes.length,
    body_events_file: bodyFile,
    body_events_sha256: digest(body),
    body_events_bytes: body.length,
    stdout_file: stdoutFile,
    stderr_file: stderrFile,
    stdout_capture: capture(stdout),
    stderr_capture: capture(stderr),
  };

  const launcher = {
    exitCode: failures,
    signal: null,
    spawnError: null,
    timedOut: false,
    processCustody: {
      ...processCustody,
      scope: 'owned-process-group' as const,
      processGroupTerminationObserved: true,
    },
    output_capture: { complete: true as const, stdout: capture(launcherStdout), stderr: capture(launcherStderr) },
  };

  const result = await writeRecord(root, `${base}.runner.json`, receipt);
  const launcherRef = await writeRecord(root, `${base}.launcher.json`, launcher);
  const events = parseMutationBodyEvents(body, tests);
  const observed = junitOutcome(junit, tests, [], events, undefined, id !== null);

  if (observed.outcome !== (id === null ? 'passed' : 'killed'))
    throw new Error('Synthetic runner fixture did not prove its expected semantic outcome.');

  return {
    artifact: result,
    launcher: { artifact: launcherRef, result: launcher },
    binding,
    tests,
    active_mutant_id: id,
    activation_hit_count: id === null ? 0 : 1,
  } satisfies NativeMutationReceiptReference;
}

async function syntheticClosure(
  root: string,
  invocationExecutable = process.execPath,
  scope: 'global' | 'partition' = 'global',
) {
  const { runner, sourceInputs, artifacts, image, plan } = await prepareInputs(root, invocationExecutable, scope);
  const { binding, parentIdentity } = runner;
  const tests = parentIdentity.test_files;
  const baseline = await rawRun(runner, null);
  const mutant = await rawRun(runner, 'mutant-1');
  const cases = [{ test_file: tests[0]!, name: 'baseline', outcome: 'passed' as const }];
  const baselineRecord = { status: 'passed' as const, cases, native_receipt: baseline };
  const baselineArtifact = await writeRecord(root, 'baseline.json', baselineRecord);

  const batchValue: NativeMutationBatchResult = {
    schema: 'MutationBatchPilotResult/v2',
    binding,
    universe_sha256: plan.universe_sha256,
    index: 0,
    elapsed_ms: 1,
    complete: true,
    interrupted: false,
    budget_exhausted: false,
    resource_blocked: null,
    results: [{ identity: image.universe.mutants[0]!.identity, local_id: 'mutant-1', status: 'killed' }],
  };

  const batchRef = await writeRecord(root, 'batch-0.json', batchValue);

  const evidence: NativeMutationProofEvidence = {
    tests,
    artifacts,
    baseline: { ...baselineRecord, artifact: baselineArtifact },
    batches: [{ artifact: batchRef, value: batchValue }],
    receipts: new Map([['mutant-1', mutant]]),
  };

  const canonical = validateNativeMutationPartitionProof(root, binding, image.universe, plan, evidence);

  const context = {
    schema: 'NativeMutationValidationContext/v1',
    binding,
    invocation_executable: invocationExecutable,
    parent_identity_before: parentIdentity,
    parent_identity_after: parentIdentity,
    hook_files: [],
    source_inputs: sourceInputs,
  };

  const contextRef = await writeRecord(root, 'validation-context.json', context);
  const proof = { ...canonical, schema: 'NativeMutationPartitionProof/v2', validation_context: contextRef };
  const proofRef = await writeRecord(root, 'proof.json', proof);

  const candidate = { ...reportFields, binding, tests, native_partition_proof: proofRef };
  const read = () => readProof(root, candidate);

  async function rejectProof(changes: Partial<typeof proof>, diagnostic: string | RegExp) {
    const ref = await writeRecord(root, 'proof.json', { ...proof, ...changes }, 'w');
    await expectRejection(readProof(root, { ...candidate, native_partition_proof: ref }), diagnostic);
  }

  const row = proof.mutants[0]!;

  type EditedRecord = Awaited<ReturnType<typeof readRecord>>;

  async function rejectContext(record: EditedRecord, diagnostic: string) {
    const validation_context = await writeRecord(root, contextRef.file, record, 'w');
    await rejectProof({ validation_context }, diagnostic);
  }

  async function receipt(kind: 'runner' | 'launcher') {
    const key = `${kind}_receipt` as const;
    const file = row[key].file;
    const record = await readRecord(root, file, `Synthetic ${kind} receipt is not an object.`);

    async function reject(diagnostic: string) {
      const ref = await writeRecord(root, file, record, 'w');
      await rejectProof({ mutants: [{ ...row, [key]: ref }] }, diagnostic);
    }

    return { record, reject };
  }

  const readContext = (message = 'Synthetic validation context is not an object.') =>
    readRecord(root, contextRef.file, message);

  return { root, candidate, proof, read, rejectProof, rejectContext, readContext, receipt, row };
}

const partition = {
  name: 'main-runtime-core',
  sources: ['src/runtime-kernel.ts'],
  tests: ['tests/runtime-kernel-boundary.test.ts'],
};

const assertionEvent = {
  schema: 'MutationBodyEvent/v1',
  test_file: partition.tests[0],
  kind: 'body',
  body_id: 1,
  assertion_cause: true,
  assertion_source: 'bun-expect',
};

function readProof(root: string, report: unknown) {
  return readNativeMutationPartitionProof({
    packageRoot: root,
    artifactDirectory: root,
    report,
    expectedPartition: partition,
  });
}

function withAccepted(
  run: (closure: Awaited<ReturnType<typeof syntheticClosure>>) => Promise<void>,
  invocation: 'direct' | 'alias' = 'direct',
) {
  return withRoot(async (root) => {
    const executable = invocation === 'alias' ? path.join(root, 'captured-alias', 'bun') : process.execPath;
    const closure = await syntheticClosure(root, executable);
    const accepted = await expectAsyncReturned(closure.read);
    expect(accepted.proof.full_qualification).toBe(false);
    await run(closure);
  });
}

async function readRecord(root: string, file: string, message: string) {
  const value: unknown = JSON.parse(await readFile(path.join(root, file), 'utf8'));

  if (!isRecord(value)) throw new Error(message);

  return value;
}

describe('offline native mutation proof reader', () => {
  const invocationMismatch = 'runner receipt does not match the descriptor-derived invocation';

  test('v4 admits an exact declared partition closure and rejects a foreign selection contour', async () => {
    await withRoot(async (root) => {
      const closure = await syntheticClosure(root, process.execPath, 'partition');

      const accepted = await closure.read();

      expect(accepted.descriptor).toHaveProperty('schema', 'MutationInputDescriptor/v4');
      expect(accepted.descriptor).toHaveProperty('test_selection.mode', 'focused-diagnostic');
      expect(accepted.report.full_qualification).toBe(false);
      const ref = closure.proof.artifacts.input_descriptor;
      const descriptor: unknown = JSON.parse(await readFile(path.join(root, ref.file), 'utf8'));

      if (!isRecord(descriptor) || !isRecord(descriptor.test_selection))
        throw new Error('Expected a partition mutation descriptor fixture');
      descriptor.test_selection.contour = 'foreign-partition';
      const changed = await writeRecord(root, ref.file, descriptor, 'w');

      await closure.rejectProof(
        { artifacts: { ...closure.proof.artifacts, input_descriptor: changed } },
        /partition selection is invalid/u,
      );
    });
  });

  test.each(['duplicate', 'unordered', 'invalid-digest'] as const)(
    'rejects %s captured Source rows before fingerprint admission',
    async (kind) => {
      await withRoot(async (root) => {
        const closure = await syntheticClosure(root);
        const context = await closure.readContext('Synthetic context is malformed.');

        if (!Array.isArray(context.source_inputs)) throw new Error('Synthetic context is malformed.');
        const rows: unknown[] = context.source_inputs;
        context.source_inputs =
          kind === 'duplicate'
            ? [...rows, rows[0]]
            : kind === 'unordered'
              ? [...rows, { path: 'src/a.ts', sha256: 'a'.repeat(64) }]
              : [{ path: 'src/runtime-kernel.ts', sha256: 'not-a-digest' }];
        await closure.rejectContext(
          context,
          kind === 'invalid-digest' ? 'digest rows are malformed' : 'digest rows are not in canonical path order',
        );
      });
    },
  );

  test('accepts a complete synthetic baseline plus assertion-killed mutant closure before raw-stream and stale-binding negatives', async () => {
    await withRoot(async (root) => {
      const closure = await syntheticClosure(root);

      const accepted = await closure.read();

      expect(accepted.proof.mutants).toHaveLength(1);
      expect(accepted.proof.mutants[0]).toMatchObject({ local_id: 'mutant-1', outcome: 'assertion-confirmed-killed' });

      const stdoutFile = path.join(root, `${partition.name}-dry-run.stdout.log`);
      const originalStdout = await readFile(stdoutFile);
      await writeFile(stdoutFile, Buffer.concat([originalStdout, Buffer.from('changed size')]));
      await expectRejection(closure.read(), 'differs from its captured byte count');
      expect(originalStdout.length).toBeGreaterThan(0);
      const changedStdout = Buffer.from(originalStdout);
      changedStdout[0] = changedStdout[0]! ^ 1;
      await writeFile(stdoutFile, changedStdout);
      await expectRejection(closure.read(), 'stdout or stderr differs from its receipt');
      await writeFile(stdoutFile, originalStdout);

      const staleBinding = { ...closure.candidate, binding: { ...closure.candidate.binding, run_id: 'wrong-run' } };
      await expectRejection(readProof(root, staleBinding), 'report, proof and expected partition disagree');
    });
  });

  test('rejects missing mutant activation after the complete synthetic closure first succeeds', async () => {
    await withAccepted(async ({ root, receipt }) => {
      const file = `${partition.name}-${sha256('mutant-1')}.body.jsonl`;
      const body = await writeRecord(root, file, assertionEvent, 'w');
      const { record, reject } = await receipt('runner');
      record.body_events_bytes = body.bytes;
      record.body_events_sha256 = body.sha256;
      await reject('runner body and JUnit evidence do not prove the claimed outcome');
    });
  });

  test('rejects a canonical proof mismatch after the complete synthetic closure first succeeds', async () => {
    await withAccepted(async ({ rejectProof, row }) => {
      await rejectProof({ mutants: [] }, 'receipt set is incomplete');
      await rejectProof({ mutants: [row, row] }, 'artifact reference is duplicated');
      await rejectProof({ universe_sha256: 'f'.repeat(64) }, 'differs from the canonical exhaustive semantic join');
    });
  });

  test('rejects a persisted infrastructure error after the complete synthetic closure first succeeds', async () => {
    await withAccepted(async ({ receipt }) => {
      const { record, reject } = await receipt('launcher');
      record.spawnError = 'EIO';
      await reject('launcher receipt does not prove a closed expected process outcome');
    });
  });

  test('rejects a structurally valid but mismatched captured runtime identity after positive closure', async () => {
    await withAccepted(async ({ readContext, rejectContext }) => {
      const context = await readContext();

      for (const key of ['parent_identity_before', 'parent_identity_after']) {
        const identity = context[key];

        if (!isRecord(identity)) throw new Error('Synthetic execution identity is not an object.');
        context[key] = { ...identity, arch: 'synthetic-other-arch' };
      }

      await rejectContext(context, invocationMismatch);
    });
  });

  test('accepts a captured invocation alias whose physical executable identity differs, then rejects a mismatched command', async () => {
    await withAccepted(async ({ receipt }) => {
      const { record, reject } = await receipt('runner');

      if (!Array.isArray(record.command) || !isStringValue(record.command[0]))
        throw new Error('Synthetic runner command is malformed.');
      const capturedCommand: unknown[] = record.command;
      record.command = ['different-captured-command', ...capturedCommand.slice(1)];
      await reject(invocationMismatch);
    }, 'alias');
  });

  test('rejects a relative captured invocation path after the complete synthetic closure first succeeds', async () => {
    await withAccepted(async ({ readContext, rejectContext }) => {
      const context = await readContext();
      context.invocation_executable = '../bun';
      await rejectContext(context, 'captured invocation path is invalid');
    }, 'alias');
  });

  function rejectStored(json: string, diagnostic: string, proofDigest?: string, overrides: object[] = [{}]) {
    return withRoot(async (root) => {
      const bytes = await writeRaw(root, 'proof.json', json);

      const report = {
        ...reportFields,
        binding: {
          run_id: 'run-1',
          partition: 'main-runtime-core',
          input_fingerprint: 'a'.repeat(64),
          source_fingerprint: 'b'.repeat(64),
          test_fingerprint: 'c'.repeat(64),
          tool_fingerprint: 'd'.repeat(64),
          partition_sources: [{ path: 'src/runtime-kernel.ts', sha256: 'e'.repeat(64) }],
        },
        tests: ['tests/runtime-kernel-boundary.test.ts'],
        native_partition_proof: { file: 'proof.json', bytes: bytes.length, sha256: proofDigest ?? digest(bytes) },
      };

      for (const changes of overrides) await expectRejection(readProof(root, { ...report, ...changes }), diagnostic);
    });
  }

  test('rejects a persisted v1 proof without upgrading it', async () => {
    await rejectStored('{"schema":"NativeMutationPartitionProof/v1"}', 'Historical NativeMutationPartitionProof/v1');
  });

  test('rejects a proof reference whose persisted bytes do not match the report', async () => {
    await rejectStored(
      '{"schema":"NativeMutationPartitionProof/v2"}',
      'differs from its recorded size or digest',
      'f'.repeat(64),
    );
  });

  test('rejects Stryker or widened report shapes before opening proof artifacts', async () => {
    await rejectStored('{}', 'exact native partition pilot report', undefined, [
      { producer_kind: 'stryker' },
      { accepted: true },
    ]);
  });
});
