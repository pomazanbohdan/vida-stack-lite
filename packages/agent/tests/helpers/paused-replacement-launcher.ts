import { z } from 'zod';
import type { CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import type { requireRecord } from './run-entrypoint-test-support.ts';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isFunctionValue } from '../../src/contracts/predicate-primitives.ts';
import { isRecord as isModuleExports } from '../../src/contracts/forward-controller-values.ts';
import { isPlainRecord } from '../../src/contracts/public-ingress.ts';
import { createImplementationTask, fixtureObservation, record } from './paused-replacement-fixture.ts';

export const namespace = z.custom<ReturnType<typeof requireRecord>>(isModuleExports);

const plain = z.custom<ReturnType<typeof requireRecord>>(isPlainRecord);
const stateVersion = z.object({ revision: z.number(), digest: z.string() });

export type StateVersion = z.infer<typeof stateVersion>;

const issued = plain.pipe(
  z.object({
    issue_id: z.string(),
    request: plain.pipe(z.object({ action_id: z.string(), stage_id: z.string() })),
    instruction_activation: plain.pipe(z.object({ use_id: z.string() })).optional(),
    instruction_bindings: z.array(z.unknown()).optional(),
  }),
);

const mainResult = namespace
  .refine((value) => !('issued_actions' in value) || Array.isArray(value.issued_actions))
  .pipe(
    z.object({
      status: z.string(),
      state_version: stateVersion,
      issued_actions: z.array(issued).default([]),
      resume_status: z.string().optional(),
    }),
  );

const reconciled = z.object({ status: z.string(), retained_issue_id: z.string().optional() });

const callable = z.custom<(args: string[]) => Promise<CanonicalJsonValue>>(
  isFunctionValue,
  'Fixture launchers are unavailable.',
);

export const entrypoints = z
  .object({
    main: namespace.pipe(z.object({ run: callable })),
    reconcile: namespace.pipe(z.object({ runReconcileArtifacts: callable })),
  })
  .transform(({ main, reconcile }) => ({ ...main, ...reconcile }));

export function at<T>(items: readonly T[], index: number, label: string): T {
  const value = items[index];

  if (value === undefined) throw new Error(`${label} is missing at index ${index}.`);

  return value;
}

export async function prepareSession(root: string, retain: () => void) {
  const { args, workId } = createImplementationTask(root);
  const privatePackage = path.join(root, 'vida-agent');
  const runtimeConfigSource = await import('../../src/config/runtime-config.ts');
  const canonicalRuntimeAccess = runtimeConfigSource.runtimePackageAccess();

  const canonicalRuntimePaths = [...runtimeConfigSource.runtimePackageCodePaths('vida-agent', canonicalRuntimeAccess)];

  const runtimePath = at(canonicalRuntimePaths, 0, 'Canonical runtime code path');
  const runtimeFile = path.join(root, runtimePath);

  const canonicalRuntimeFile = path.join(
    canonicalRuntimeAccess.repository_root,
    runtimePath.slice('vida-agent/'.length),
  );

  const canonicalRuntimeBytes = readFileSync(canonicalRuntimeFile);
  writeFileSync(
    runtimeFile,
    Buffer.concat([canonicalRuntimeBytes, Buffer.from('\n// fixture predecessor before canonical rebind\n')]),
  );

  const main: unknown = await import(pathToFileURL(path.join(privatePackage, 'bin/run.ts')).href);
  const reconcile: unknown = await import(pathToFileURL(path.join(privatePackage, 'bin/reconcile-artifacts.ts')).href);
  const launchers = entrypoints.parse({ main, reconcile });

  const runtimeCodeRebind = await import('../../bin/runtime-code-rebind.ts');
  const forwardReviewProof = await import('../../bin/forward-review-proof.ts');
  const run = async (runArgs: string[]) => mainResult.parse(await launchers.run(runArgs));

  const runReconcileArtifacts = async (runArgs: string[]) => {
    const kindIndex = runArgs.indexOf('--kind');

    const rawResult =
      kindIndex >= 0 && runArgs[kindIndex + 1] === 'runtime-code'
        ? await runtimeCodeRebind.runRuntimeCodeRebind(runArgs)
        : await launchers.runReconcileArtifacts(runArgs);

    return reconciled.parse(rawResult);
  };

  const { createNativeTsPublicCliFixtureRunner } = await import('./public-cli-fixture-runner.ts');

  const publicCli = createNativeTsPublicCliFixtureRunner({
    bundleRoot: privatePackage,
    diagnosticReceiptPath: path.join(root, '.agent', 'work', 'public-cli-entrypoint.jsonl'),
    fixtureRoot: root,
    onUnknown: retain,
  });

  const runPublicCli = (runArgs: string[]) => {
    const result = publicCli.spawn(runArgs);

    if (result.status !== 0 || result.signal !== null || result.error !== undefined) {
      retain();
      throw new Error(
        `Public run CLI did not exit successfully: ${JSON.stringify({
          status: result.status,
          signal: result.signal,
          error: result.error?.message,
          stderr: result.stderr?.slice(-4096),
        })}`,
      );
    }

    let value: unknown;

    try {
      value = JSON.parse(result.stdout);
    } catch {
      throw new Error('Public run CLI returned malformed JSON.');
    }

    return mainResult.parse(value);
  };

  const intakePath = path.join(root, '.agent', 'work', workId, 'intake.json');
  const intake = plain.parse(JSON.parse(readFileSync(intakePath, 'utf8')));
  writeFileSync(
    intakePath,
    record({
      ...intake,
      work_item: {
        ...plain.parse(intake.work_item),
        canonical_kind: 'task',
        provider_type: 'Task',
        intent: 'implementation_change',
      },
    }),
  );
  const continuing = args.slice(0, -2);
  const prepared = await run(args);

  const expected = (version: { revision: number; digest: string }) => [
    '--expected-revision',
    String(version.revision),
    '--expected-digest',
    version.digest,
  ];

  const reportFile = path.join(root, '.agent', 'work', workId, 'report.json');

  const report = async (version: StateVersion, item: Parameters<typeof fixtureObservation>[0], index: number) => {
    writeFileSync(reportFile, record(fixtureObservation(item, index, root)));

    return run([...continuing, ...expected(version), '--report', reportFile]);
  };

  const wave = (version: StateVersion) => run([...continuing, ...expected(version), '--issue-wave', 'true']);

  return {
    root,
    workId,
    canonicalRuntimeAccess,
    canonicalRuntimePaths,
    runtimePath,
    runtimeFile,
    canonicalRuntimeBytes,
    launchers,
    forwardReviewProof,
    run,
    runPublicCli,
    runReconcileArtifacts,
    continuing,
    prepared,
    report,
    wave,
  };
}

export type Session = Awaited<ReturnType<typeof prepareSession>>;
