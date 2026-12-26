import assert from 'node:assert/strict';
import path from 'node:path';
import { readPortableLock } from '../../bin/install.ts';
import * as controllerObservation from '../../bin/development-controller-observation.ts';
import * as controllerFilesystem from 'node:fs';

import { expect, spyOn } from 'bun:test';
import { existsSync, lstatSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import {
  main,
  prepareDevelopmentController,
  inspectDevelopmentController,
  verifyDevelopmentController,
  executeDevelopmentController,
} from '../../bin/development-controller.ts';
import {
  packageRoot,
  withCleanup,
  withOutput,
  withRestoredControllerMetadata,
  checkObservation,
} from './development-controller-fixture.ts';

type Controller = Awaited<ReturnType<typeof inspectDevelopmentController>>;

export async function checkInstallFault(scratch: string, sourceRoot: string) {
  const installFaultRoot = path.join(scratch, 'install-lock-fault');
  const sourceLock = readPortableLock(packageRoot);
  const nativeInstall = controllerObservation.invokeObservedControllerChild;
  const nativeExists = controllerFilesystem.existsSync;
  const installs: ReturnType<typeof nativeInstall>[] = [];
  const installCommands: string[][] = [];
  const sourceLockObservations: boolean[] = [];
  const disabledDiagnostics: string[] = [];
  const originalDiagnostics = process.env.VIDA_CONTROLLER_DIAGNOSTICS;

  const restoreFault: Array<() => undefined> = [
    () => {
      if (originalDiagnostics === undefined) delete process.env.VIDA_CONTROLLER_DIAGNOSTICS;
      else process.env.VIDA_CONTROLLER_DIAGNOSTICS = originalDiagnostics;
    },
  ];

  await withCleanup(restoreFault, async () => {
    process.env.VIDA_CONTROLLER_DIAGNOSTICS = 'false';
    const presence = spyOn(controllerFilesystem, 'existsSync');
    restoreFault.unshift(() => {
      presence.mockRestore();
    });
    presence.mockImplementation((file) => {
      const present = nativeExists(file);

      if (file === path.join(packageRoot, 'bun.lock')) {
        sourceLockObservations.push(present);

        return false;
      }

      return present;
    });
    const diagnosticOutput = spyOn(process.stderr, 'write');
    restoreFault.unshift(() => {
      diagnosticOutput.mockRestore();
    });
    diagnosticOutput.mockImplementation((chunk) => {
      disabledDiagnostics.push(String(chunk));

      return true;
    });
    const install = spyOn(controllerObservation, 'invokeObservedControllerChild');
    restoreFault.unshift(() => {
      install.mockRestore();
    });
    install.mockImplementation((input) => {
      const result = nativeInstall(input);
      installs.push(result);
      installCommands.push([...input.args]);

      if (
        input.controllerRoot === installFaultRoot &&
        result.status === 0 &&
        result.signal === null &&
        result.error === undefined &&
        result.observation_complete
      ) {
        const lock = path.join(installFaultRoot, 'package/bun.lock');
        writeFileSync(lock, Buffer.concat([readFileSync(lock), Buffer.from('\n')]));
      }

      return result;
    });
    await assert.rejects(
      prepareDevelopmentController({ target: sourceRoot, controllerRoot: installFaultRoot }),
      /Frozen controller lock changed during installation/,
    );
  });
  expect(sourceLockObservations).toEqual([true]);
  expect(disabledDiagnostics.join('')).not.toContain('DevelopmentControllerStage/v1');
  expect(installs).toHaveLength(1);
  expect(installs[0]).toMatchObject({ status: 0, signal: null, observation_complete: true });
  expect(installCommands).toHaveLength(1);
  const [installArguments] = installCommands;
  assert.ok(installArguments);

  for (const flag of ['install', '--frozen-lockfile', '--ignore-scripts', '--production'])
    expect(installArguments.includes(flag)).toBe(true);
  expect(readPortableLock(packageRoot)).toEqual(sourceLock);
  expect(existsSync(path.join(installFaultRoot, 'controller.json'))).toBe(false);
  const installObservations = path.join(installFaultRoot, 'observations');
  const installRuns = readdirSync(installObservations);
  expect(installRuns).toHaveLength(1);
  const [installRun] = installRuns;
  assert.ok(installRun);

  checkObservation(path.join(installObservations, installRun));
}

export async function prepareController(controllerRoot: string, sourceRoot: string) {
  const diagnostics = process.env.VIDA_CONTROLLER_DIAGNOSTICS;

  const prepareOutput = await withOutput(async () => {
    process.env.VIDA_CONTROLLER_DIAGNOSTICS = 'true';

    try {
      await main(['prepare', '--target', sourceRoot, '--controller-root', controllerRoot]);
    } finally {
      if (diagnostics === undefined) delete process.env.VIDA_CONTROLLER_DIAGNOSTICS;
      else process.env.VIDA_CONTROLLER_DIAGNOSTICS = diagnostics;
    }
  });

  const prepared = await inspectDevelopmentController({ controllerRoot });
  expect(JSON.parse(prepareOutput)).toMatchObject({
    schema: 'VidaDevelopmentController/v1',
    status: 'prepared',
    next_action: 'verify',
    controller_root: controllerRoot,
    target: sourceRoot,
  });
  expect(prepared.status).toBe('prepared');
  expect(readFileSync(path.join(prepared.package_root, 'bun.lock')).equals(readPortableLock(packageRoot))).toBe(true);
  expect(prepared.identity.bundle).toBe('packages/agent');

  return prepared;
}

export async function checkPreparedMetadata(
  scratch: string,
  controllerRoot: string,
  sourceRoot: string,
  original: Controller,
) {
  const stateFile = path.join(controllerRoot, 'controller.json');

  const binding = original.package_binding;
  const file = { path: 'fixture', bytes: 0, sha256: 'fixture' };

  const malformed: readonly unknown[] = [
    null,
    [],
    { ...original, schema: 'other' },
    { ...original, status: 'other' },
    ...['controller_root', 'entrypoint', 'target', 'package_root', 'engine', 'engine_sha256'].map((field) => ({
      ...original,
      [field]: null,
    })),
    { ...original, elapsed_ms: null },
    { ...original, qualification: null },
    ...['schema', 'status', 'package_binding', 'fixture_root', 'checks'].map((field) => ({
      ...original,
      qualification: {
        schema: 'DevelopmentControllerQualification/v1',
        status: 'pass',
        package_binding: original.package_binding.digest,
        fixture_root: '/unused',
        checks: [],
        [field]: null,
      },
    })),
    { ...original, invocation: null },
    { ...original, invocation: { executable: null, args: [] } },
    { ...original, invocation: { executable: original.engine, args: [null] } },
    { ...original, identity: null },
    ...['repository_id', 'project_ids', 'bundle'].map((field) => ({
      ...original,
      identity: { ...original.identity, [field]: null },
    })),
    { ...original, identity: { ...original.identity, project_ids: [null] } },
    ...[
      null,
      [],
      { files: [] },
      { ...binding, files: [null] },
      ...['path', 'bytes', 'sha256'].map((field) => ({
        ...binding,
        files: [{ ...file, [field]: null }],
      })),
      { ...binding, files: [{ ...file, bytes: -1 }] },
      { ...binding, files: [{ ...file, bytes: 0.5 }] },
      { ...binding, links: [null] },
      { ...binding, links: [{ path: null, target: 'fixture' }] },
      { ...binding, links: [{ path: 'fixture', target: null }] },
      { ...binding, digest: 'wrong' },
      { ...binding, runtime_paths: null },
      { ...binding, runtime_paths: [null] },
    ].map((package_binding) => ({ ...original, package_binding })),
  ];

  await withRestoredControllerMetadata(stateFile, async () => {
    for (const value of malformed) {
      writeFileSync(stateFile, JSON.stringify(value));
      await assert.rejects(inspectDevelopmentController({ controllerRoot }), /metadata is malformed/);
    }

    for (const value of [
      { ...original, unexpected: true },
      { ...original, controller_root: scratch },
      { ...original, entrypoint: '/unused' },
      { ...original, invocation: { ...original.invocation, args: [] } },
      { ...original, package_root: scratch },
      { ...original, engine: '/unused' },
    ]) {
      writeFileSync(stateFile, JSON.stringify(value));
      await assert.rejects(inspectDevelopmentController({ controllerRoot }), /operational metadata differs/);
    }
  });
  await Promise.resolve(
    expect(
      executeDevelopmentController({ controllerRoot, command: 'run', args: ['--project-root', sourceRoot] }),
    ).rejects.toThrow('qualified'),
  );
}

export async function checkRejectedChildren(scratch: string, controllerRoot: string, prepared: Controller) {
  const stateFile = path.join(controllerRoot, 'controller.json');
  const preparedBytes = readFileSync(stateFile);
  const observationRoot = path.join(controllerRoot, 'observations');
  const preparedRuns = readdirSync(observationRoot).sort();
  const preparedObservationPaths = readdirSync(observationRoot, { recursive: true }).map(String).sort();
  assert.ok(preparedObservationPaths.length <= 64, 'bounded private observation fixture');

  const preparedObservationBytes = new Map(
    preparedObservationPaths.flatMap((relative) => {
      const file = path.join(observationRoot, relative);

      return lstatSync(file).isFile() ? [[relative, readFileSync(file)] as const] : [];
    }),
  );

  const foreignFixture = path.join(scratch, 'foreign-qualification');
  const wrongPrefix = path.join(controllerRoot, 'unqualified-fixture');

  for (const root of [foreignFixture, wrongPrefix]) {
    mkdirSync(root);
    writeFileSync(path.join(root, 'retained.txt'), 'qualification ownership sentinel\n');
  }

  const qualificationInput = {
    schema: 'DevelopmentControllerQualification/v1',
    status: 'pass',
    package_binding: prepared.package_binding.digest,
    checks: [],
    fixture_root: foreignFixture,
  };

  const success = { status: 0, signal: null, stdout: '{}', stderr: null, observation_complete: true };

  const childCases: readonly {
    result: ReturnType<typeof controllerObservation.invokeObservedControllerChild>;
    error: RegExp | typeof SyntaxError;
  }[] = [
    {
      result: {
        status: null,
        signal: 'SIGKILL',
        stdout: null,
        stderr: 'token=private-value',
        error: new Error('child stopped'),
        observation_complete: false,
      },
      error: /child_failure_effects_unknown/,
    },

    {
      result: { ...success, status: 2, stdout: null, stderr: 'refused' },
      error: /Development controller child failed/,
    },
    { result: { ...success, observation_complete: false }, error: /observation is incomplete/ },
    { result: { ...success, stdout: null }, error: SyntaxError },
    { result: success, error: /qualification metadata is malformed/ },
    {
      result: {
        ...success,
        stdout: new Uint8Array(Buffer.from(JSON.stringify({ ...qualificationInput, status: 'failed' }))),
      },
      error: /qualification did not establish/,
    },
    ...[foreignFixture, wrongPrefix].map((fixture_root) => ({
      result: { ...success, stdout: JSON.stringify({ ...qualificationInput, fixture_root }) },
      error: /fixture ownership differs/,
    })),
  ];

  const envKeys = ['NODE_OPTIONS', 'VIDA_CONTROLLER_OBSERVATION_FAULT_FIXTURE', 'VIDA_CONTROLLER_TEST_FORWARD'];
  const savedEnvironment = envKeys.map((key) => [key, process.env[key]] as const);
  process.env.NODE_OPTIONS = '--no-warnings';
  process.env.VIDA_CONTROLLER_OBSERVATION_FAULT_FIXTURE = 'must-be-stripped';
  process.env.VIDA_CONTROLLER_TEST_FORWARD = 'retained';

  try {
    for (const { result, error } of childCases) {
      let calls = 0;
      let observedEnvironment: NodeJS.ProcessEnv | undefined;

      const child = spyOn(controllerObservation, 'invokeObservedControllerChild').mockImplementation((input) => {
        calls += 1;
        observedEnvironment = input.env;

        return result;
      });

      try {
        await assert.rejects(verifyDevelopmentController({ controllerRoot }), error);
        expect(calls).toBe(1);
        assert.ok(observedEnvironment);
        expect(observedEnvironment.NODE_OPTIONS).toBeUndefined();
        expect(observedEnvironment.VIDA_CONTROLLER_OBSERVATION_FAULT_FIXTURE).toBeUndefined();
        expect(observedEnvironment.VIDA_CONTROLLER_TEST_FORWARD).toBe('retained');
        expect(readFileSync(stateFile)).toEqual(preparedBytes);
        expect(readdirSync(observationRoot).sort()).toEqual(preparedRuns);
        expect(readdirSync(observationRoot, { recursive: true }).map(String).sort()).toEqual(preparedObservationPaths);

        for (const [relative, bytes] of preparedObservationBytes)
          expect(readFileSync(path.join(observationRoot, relative))).toEqual(bytes);

        for (const root of [foreignFixture, wrongPrefix])
          expect(readFileSync(path.join(root, 'retained.txt'), 'utf8')).toBe('qualification ownership sentinel\n');
      } finally {
        child.mockRestore();
      }
    }
  } finally {
    for (const [key, value] of savedEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  return foreignFixture;
}
