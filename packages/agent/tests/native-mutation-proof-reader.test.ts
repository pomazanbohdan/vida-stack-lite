import * as fixture from './helpers/mutation-map-fixture.ts';
import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readNativeMutationPartitionProof } from '../tooling/native-mutation-proof-reader.ts';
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
  type NativeMutationProofEvidence,
  type NativeMutationArtifactRef,
} from '../tooling/mutation-map.ts';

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
    await rm(root, { recursive: true, force: true });
  } catch (error) {
    console.error('Retained failed native mutation proof fixture: ' + root);
    throw error;
  }
}

async function writeRecord<T>(root: string, file: string, value: T, flag: 'wx' | 'w' = 'wx') {
  const bytes = await writeRaw(root, file, JSON.stringify(value) + '\n', flag);

  return { file, bytes: bytes.length, sha256: digest(bytes) };
}

async function writeRaw(root: string, file: string, value: string, flag: 'wx' | 'w' = 'wx') {
  const bytes = Buffer.from(value);
  await writeFile(path.join(root, file), bytes, { flag });

  return bytes;
}

function proofInputs(scope: 'global' | 'partition') {
  const sourceText = 'export const enabled = true;\n';
  const test = 'import { expect, test } from "bun:test"; test("enabled", () => expect(true).toBe(true));\n';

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

  return { sourceText, test, tests, fingerprints, toolInputs, selection, binding, descriptor, sourceInputs };
}

async function prepareInputs(root: string, invocationExecutable: string, scope: 'global' | 'partition') {
  const { sourceText, test, tests, fingerprints, toolInputs, selection, binding, descriptor, sourceInputs } =
    proofInputs(scope);

  for (const directory of ['src', 'tests', 'stryker-tmp']) await mkdir(path.join(root, directory), { recursive: true });
  await writeFile(path.join(root, 'src/runtime-kernel.ts'), sourceText);
  await writeFile(path.join(root, 'tests/runtime-kernel-boundary.test.ts'), test);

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

  return { runner, sourceInputs, artifacts, image, plan, descriptor };
}

type Runner = Awaited<ReturnType<typeof prepareInputs>>['runner'];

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
    stdout_capture: fixture.completeCapture(stdout),
    stderr_capture: fixture.completeCapture(stderr),
  };

  const launcher = fixture.closedLauncher(processCustody.pid, failures, launcherStdout, launcherStderr);
  const result = await writeRecord(root, `${base}.runner.json`, receipt);
  const launcherRef = await writeRecord(root, `${base}.launcher.json`, launcher);
  const events = parseMutationBodyEvents(body, tests);
  const observed = junitOutcome(junit, tests, [], events, undefined, id !== null);

  if (observed.outcome !== (id === null ? 'passed' : 'killed'))
    throw new Error('Synthetic runner fixture did not prove its expected semantic outcome.');

  const reference = fixture.nativeReceipt(binding, tests, id, result, { artifact: launcherRef, result: launcher });

  return { reference, receipt, launcher };
}

async function syntheticClosure(root: string, invocationExecutable: string, scope: 'global' | 'partition') {
  const prepared = await prepareInputs(root, invocationExecutable, scope);
  const { runner, sourceInputs, artifacts, image, plan, descriptor } = prepared;
  const { binding, parentIdentity } = runner;
  const tests = parentIdentity.test_files;
  const baseline = await rawRun(runner, null);
  const mutant = await rawRun(runner, 'mutant-1');
  const cases = [{ test_file: tests[0]!, name: 'baseline', outcome: 'passed' as const }];
  const baselineRecord = { status: 'passed' as const, cases, native_receipt: baseline.reference };
  const baselineArtifact = await writeRecord(root, 'baseline.json', baselineRecord);

  const batchValue = fixture.completedBatch(binding, plan.universe_sha256, 0, [
    { identity: image.universe.mutants[0]!.identity, local_id: 'mutant-1', status: 'killed' },
  ]);

  const batchRef = await writeRecord(root, 'batch-0.json', batchValue);

  const evidence: NativeMutationProofEvidence = {
    tests,
    artifacts,
    baseline: { ...baselineRecord, artifact: baselineArtifact },
    batches: [{ artifact: batchRef, value: batchValue }],
    receipts: new Map([['mutant-1', mutant.reference]]),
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

  const candidate = reportFor(binding, tests, proofRef);
  const read = () => readProof(root, candidate);

  async function rejectProof(changes: Partial<typeof proof>, diagnostic: string | RegExp) {
    const ref = await writeRecord(root, 'proof.json', { ...proof, ...changes }, 'w');
    await expectRejection(readProof(root, { ...candidate, native_partition_proof: ref }), diagnostic);
  }

  const row = proof.mutants[0]!;

  async function rejectContext(changes: Partial<typeof context>, diagnostic: string) {
    const validation_context = await writeRecord(root, contextRef.file, { ...context, ...changes }, 'w');
    await rejectProof({ validation_context }, diagnostic);
  }

  async function rejectReceipt(
    kind: 'runner' | 'launcher',
    changes:
      | { spawnError: string }
      | Pick<typeof mutant.receipt, 'command'>
      | Pick<typeof mutant.receipt, 'body_events_bytes' | 'body_events_sha256'>,
    diagnostic: string,
  ) {
    const key = `${kind}_receipt` as const;
    const original = kind === 'runner' ? mutant.receipt : mutant.launcher;
    const ref = await writeRecord(root, row[key].file, { ...original, ...changes }, 'w');
    await rejectProof({ mutants: [{ ...row, [key]: ref }] }, diagnostic);
  }

  const accepted = await expectAsyncReturned(read);
  expect(accepted.proof.full_qualification).toBe(false);

  const reject = { proof: rejectProof, context: rejectContext, receipt: rejectReceipt };

  return { root, candidate, accepted, read, reject, row, descriptor, context, mutant };
}

const partition = {
  name: 'main-runtime-core',
  sources: ['src/runtime-kernel.ts'],
  tests: ['tests/runtime-kernel-boundary.test.ts'],
};

const assertionEvent = fixture.assertionBody(partition.tests[0]!);

function reportFor(binding: Runner['binding'], tests: string[], native_partition_proof: NativeMutationArtifactRef) {
  return { ...reportFields, binding, tests, native_partition_proof };
}

function readProof(root: string, report: ReturnType<typeof reportFor>) {
  return readNativeMutationPartitionProof({
    packageRoot: root,
    artifactDirectory: root,
    report,
    expectedPartition: partition,
  });
}

function withAccepted(
  run: (closure: Awaited<ReturnType<typeof syntheticClosure>>) => Promise<void>,
  mode: 'direct' | 'alias' | 'partition' = 'direct',
) {
  return withRoot(async (root) => {
    const executable = mode === 'alias' ? path.join(root, 'captured-alias', 'bun') : process.execPath;
    await run(await syntheticClosure(root, executable, mode === 'partition' ? 'partition' : 'global'));
  });
}

describe('offline native mutation proof reader', () => {
  const invocationMismatch = 'runner receipt does not match the descriptor-derived invocation';

  test('v4 admits an exact declared partition closure and rejects a foreign selection contour', async () => {
    await withAccepted(async ({ root, accepted, descriptor, reject }) => {
      expect(accepted.descriptor).toHaveProperty('schema', 'MutationInputDescriptor/v4');
      expect(accepted.descriptor).toHaveProperty('test_selection.mode', 'focused-diagnostic');
      expect(accepted.report.full_qualification).toBe(false);
      const { artifacts } = accepted.proof;
      const test_selection = { ...descriptor.test_selection, contour: 'foreign-partition' };
      const changed = await writeRecord(root, artifacts.input_descriptor.file, { ...descriptor, test_selection }, 'w');

      await reject.proof({ artifacts: { ...artifacts, input_descriptor: changed } }, /partition selection is invalid/u);
    }, 'partition');
  });

  test.each(['duplicate', 'unordered', 'invalid-digest'] as const)(
    'rejects %s captured Source rows before fingerprint admission',
    async (kind) => {
      await withAccepted(async (closure) => {
        const rows = closure.context.source_inputs;

        const source_inputs =
          kind === 'duplicate'
            ? [...rows, rows[0]!]
            : kind === 'unordered'
              ? [...rows, { path: 'src/a.ts', sha256: 'a'.repeat(64) }]
              : [{ path: 'src/runtime-kernel.ts', sha256: 'not-a-digest' }];

        await closure.reject.context(
          { source_inputs },
          kind === 'invalid-digest' ? 'digest rows are malformed' : 'digest rows are not in canonical path order',
        );
      });
    },
  );

  test('accepts a complete synthetic baseline plus assertion-killed mutant closure before raw-stream and stale-binding negatives', async () => {
    await withAccepted(async (closure) => {
      const { root, accepted } = closure;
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
    await withAccepted(async ({ root, reject }) => {
      const file = `${partition.name}-${sha256('mutant-1')}.body.jsonl`;
      const body = await writeRecord(root, file, assertionEvent, 'w');
      await reject.receipt(
        'runner',
        { body_events_bytes: body.bytes, body_events_sha256: body.sha256 },
        'runner body and JUnit evidence do not prove the claimed outcome',
      );
    });
  });

  test('rejects a canonical proof mismatch after the complete synthetic closure first succeeds', async () => {
    await withAccepted(async ({ reject, row }) => {
      await reject.proof({ mutants: [] }, 'receipt set is incomplete');
      await reject.proof({ mutants: [row, row] }, 'artifact reference is duplicated');
      await reject.proof({ universe_sha256: 'f'.repeat(64) }, 'differs from the canonical exhaustive semantic join');
    });
  });

  test('rejects a persisted infrastructure error after the complete synthetic closure first succeeds', async () => {
    await withAccepted(({ reject }) =>
      reject.receipt(
        'launcher',
        { spawnError: 'EIO' },
        'launcher receipt does not prove a closed expected process outcome',
      ),
    );
  });

  test('rejects a structurally valid but mismatched captured runtime identity after positive closure', async () => {
    await withAccepted(async ({ context, reject }) => {
      const arch: NodeJS.Architecture = process.arch === 'arm64' ? 'x64' : 'arm64';
      const identity = { ...context.parent_identity_before, arch };
      await reject.context({ parent_identity_before: identity, parent_identity_after: identity }, invocationMismatch);
    });
  });

  test('accepts a captured invocation alias whose physical executable identity differs, then rejects a mismatched command', async () => {
    await withAccepted(async ({ mutant, reject }) => {
      const command = ['different-captured-command', ...mutant.receipt.command.slice(1)];
      await reject.receipt('runner', { command }, invocationMismatch);
    }, 'alias');
  });

  test('rejects a relative captured invocation path after the complete synthetic closure first succeeds', async () => {
    await withAccepted(
      ({ reject }) => reject.context({ invocation_executable: '../bun' }, 'captured invocation path is invalid'),
      'alias',
    );
  });

  function rejectStored(json: string, diagnostic: string, proofDigest?: string, overrides: object[] = [{}]) {
    return withRoot(async (root) => {
      const bytes = await writeRaw(root, 'proof.json', json);

      const { binding, tests } = proofInputs('global');

      const report = reportFor(binding, tests, {
        file: 'proof.json',
        bytes: bytes.length,
        sha256: proofDigest ?? digest(bytes),
      });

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
