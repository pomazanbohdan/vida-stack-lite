import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readPortableLock } from '../../bin/install.ts';
import { isRecord as isRecordValue } from '../../src/contracts/forward-controller-values.ts';
import { isObjectValue } from '../../src/contracts/predicate-primitives.ts';

import { expect } from 'bun:test';
import { existsSync, readFileSync, writeFileSync, readdirSync, mkdirSync, unlinkSync, symlinkSync } from 'node:fs';
import {
  main,
  inspectDevelopmentController,
  developmentControllerBinding,
  executeDevelopmentController,
} from '../../bin/development-controller.ts';
import {
  withOutput,
  withCleanup,
  checkObservation,
  withRestoredControllerMetadata,
} from './development-controller-fixture.ts';

type Controller = Awaited<ReturnType<typeof inspectDevelopmentController>>;

export async function verifyController(controllerRoot: string, sourceRoot: string) {
  const stateFile = path.join(controllerRoot, 'controller.json');
  await withOutput(async (output) => {
    const inspect = ['inspect', '--controller-root', controllerRoot];

    for (const [args, error] of [
      [['unknown'], /development-controller prepare/],
      [[...inspect, '--unknown', 'value'], /Invalid controller option/],
      [[...inspect, '--target', sourceRoot], /not supported for this mode/],
      [['exec', '--controller-root', controllerRoot], /separator missing/],
    ] as const) {
      await assert.rejects(main([...args]), error);
      assert.equal(output.length, 0);
    }

    for (const command of ['verify', 'inspect']) {
      await main([command, '--controller-root', controllerRoot]);
      const result: unknown = JSON.parse(output.splice(0).join(''));

      if (!isRecordValue(result)) throw new TypeError('Controller CLI output must be a record.');
      expect(result.schema).toBe('VidaDevelopmentController/v1');
      expect(result.status).toBe('ready');
      expect(result.next_action).toBe('exec');
    }
  });
  const ready = await inspectDevelopmentController({ controllerRoot });
  assert.ok(ready, 'controller inspection returned a result');
  expect(ready.status).toBe('ready');

  if (ready.qualification === undefined) throw new Error('ready controller is missing its qualification');
  expect(ready.qualification.schema).toBe('DevelopmentControllerQualification/v1');
  expect(ready.qualification.checks).toContain('actual-source-report');
  expect(developmentControllerBinding(ready.package_root)).toBe(ready.package_binding.digest);
  const persisted: unknown = JSON.parse(readFileSync(stateFile, 'utf8'));
  assert.deepEqual(persisted, ready);
  const nodeSha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

  for (const entry of ready.package_binding.files) {
    const bytes = readFileSync(path.join(ready.package_root, entry.path));
    assert.equal(bytes.length, entry.bytes);
    assert.equal(nodeSha256(bytes), entry.sha256);
  }

  const { files, links } = ready.package_binding;
  assert.equal(nodeSha256(Buffer.from(JSON.stringify({ files, links }) + '\n')), ready.package_binding.digest);
  assert.equal(nodeSha256(readFileSync(ready.engine)), ready.engine_sha256);
  expect(existsSync(ready.qualification.fixture_root)).toBe(false);
  const observations = path.join(controllerRoot, 'observations');
  const observationRuns = readdirSync(observations).sort();
  expect(observationRuns).toHaveLength(2);
  await withRestoredControllerMetadata(stateFile, async () => {
    const foreign = {
      ...ready,
      identity: { ...ready.identity, repository_id: ready.identity.repository_id + '-foreign' },
    };

    for (const [value, error] of [
      [{ ...ready, qualification: undefined }, /qualification/],
      [{ ...ready, qualification: { ...ready.qualification, status: 'failed' } }, /qualification/],
      [{ ...ready, qualification: { ...ready.qualification, package_binding: '0'.repeat(64) } }, /qualification/],
      [foreign, /target identity differs/],
    ] as const) {
      writeFileSync(stateFile, JSON.stringify(value));
      await assert.rejects(inspectDevelopmentController({ controllerRoot }), error);
      await assert.rejects(
        executeDevelopmentController({ controllerRoot, command: 'scope', args: ['--project-root', sourceRoot] }),
        error,
      );
      expect(readdirSync(observations).sort()).toEqual(observationRuns);
    }
  });

  for (const run of observationRuns) checkObservation(path.join(observations, run));

  const qualificationRun = observationRuns.find((run) =>
    existsSync(path.join(observations, run, 'nested/qualifier-repair-inspect.json')),
  );

  assert.ok(qualificationRun, 'qualification retained its declared nested child observations');

  for (const role of ['qualifier-repair-inspect', 'qualifier-repair-plan', 'qualifier-repair-apply']) {
    expect(
      JSON.parse(readFileSync(path.join(observations, qualificationRun, 'nested', role + '.json'), 'utf8')),
    ).toMatchObject({ role, exit_code: 0, signal: null, timed_out: false, capture_status: 'complete' });
  }

  for (const input of [
    { command: 'unsupported', args: ['--project-root', sourceRoot] },
    { command: 'scope' },
    { command: 'scope', args: ['--project-root'] },
    { command: 'scope', args: ['--project-root', sourceRoot, '--project-root', sourceRoot] },
  ]) {
    await assert.rejects(
      executeDevelopmentController({ controllerRoot, ...input }),
      input.command === 'unsupported' ? /supported target command/ : /exact original target/,
    );
    expect(readdirSync(observations).sort()).toEqual(observationRuns);
  }

  const qualification: unknown = ready.qualification;

  if (!isObjectValue(qualification) || qualification === null || !('runtime_acceptance' in qualification)) {
    throw new TypeError('controller qualification is missing runtime acceptance status');
  }

  expect(qualification.runtime_acceptance).toBe(false);

  return ready;
}

export async function checkScope(
  scratch: string,
  controllerRoot: string,
  sourceRoot: string,
  prepared: Controller,
  ready: Controller,
) {
  console.log(
    JSON.stringify({
      operation: 'controller-prepare-verify',
      prepare_ms: prepared.elapsed_ms,
      verify_ms: ready.elapsed_ms,
    }),
  );
  const execStarted = performance.now();

  const file = 'packages/agent/bin/development-controller.ts';
  const cli = ['exec', '--controller-root', controllerRoot, '--'];

  const args = [
    'scope',
    '--project-root',
    sourceRoot,
    '--repository',
    prepared.identity.repository_id,
    '--project',
    'agent',
    '--path',
    file,
  ];

  const execOutput = await withOutput(() => main([...cli, ...args]));
  const entries = () => [{ path: file, exists: existsSync(path.join(sourceRoot, file)) }];
  expect(JSON.parse(execOutput)).toMatchObject({ schema: 'ScopedSourceSnapshot/v1', entries: entries() });

  const invoked = spawnSync(ready.engine, [...ready.invocation.args, ...cli, 'vida-agent', ...args], {
    encoding: 'utf8',
    windowsHide: true,
  });

  expect(invoked.status, invoked.stderr).toBe(0);
  const invokedOutput: unknown = JSON.parse(invoked.stdout);

  assert.ok(
    isRecordValue(invokedOutput) && 'schema' in invokedOutput,
    'controller scope output must be a schema-bearing object',
  );
  expect(invokedOutput.schema).toBe('ScopedSourceSnapshot/v1');

  expect(invokedOutput).toMatchObject({ entries: entries() });
  console.log(JSON.stringify({ operation: 'warm-controller-exec', elapsed_ms: performance.now() - execStarted }));
  await Promise.resolve(
    expect(
      executeDevelopmentController({ controllerRoot, command: 'scope', args: ['--project-root', scratch] }),
    ).rejects.toThrow('exact original target'),
  );
}

export async function checkPackageDrift(controllerRoot: string, ready: Controller, foreignFixture: string) {
  const inspect = () => inspectDevelopmentController({ controllerRoot });

  const rejectChange = async (file: string, changed: Buffer | string, reason: string) => {
    await withRestoredControllerMetadata(file, async () => {
      writeFileSync(file, changed);
      await Promise.resolve(expect(inspect()).rejects.toThrow(reason));
    });
  };

  const file = path.join(ready.package_root, 'bin/scope.ts');
  await rejectChange(file, Buffer.concat([readFileSync(file), Buffer.from('\n// altered controller\n')]), 'drift');
  const manifestFile = path.join(ready.package_root, 'package.json');
  const manifestValue: unknown = JSON.parse(readFileSync(manifestFile, 'utf8'));

  assert.ok(isRecordValue(manifestValue), 'controller manifest must be an object');
  await rejectChange(
    manifestFile,
    JSON.stringify({ ...manifestValue, name: 'wrong-package' }),
    'current vida-agent candidate',
  );
  const packageLock = path.join(ready.package_root, 'bun.lock');
  const portableLock = path.join(ready.package_root, 'dist/portable/bun.lock');
  await withRestoredControllerMetadata(portableLock, async () => {
    const lock = readFileSync(packageLock);

    if (!existsSync(portableLock)) {
      mkdirSync(path.dirname(portableLock), { recursive: true });
      writeFileSync(portableLock, lock, { flag: 'wx' });
    }

    assert.deepEqual(readFileSync(portableLock), lock);
    await withRestoredControllerMetadata(packageLock, async () => {
      unlinkSync(packageLock);
      expect(readPortableLock(ready.package_root)).toEqual(lock);
      await assert.rejects(inspect(), /drift/);
    });
  });
  await withRestoredControllerMetadata(manifestFile, async () => {
    for (const value of [null, [], { name: 42 }, { version: 42 }]) {
      writeFileSync(manifestFile, JSON.stringify(value));
      await assert.rejects(inspect(), /package manifest is malformed/);
    }
  });
  const outsideDependency = path.join(ready.package_root, 'node_modules/controller-outside-link');
  symlinkSync(foreignFixture, outsideDependency, process.platform === 'win32' ? 'junction' : 'dir');

  await withCleanup(
    [
      () => {
        unlinkSync(outsideDependency);
      },
    ],
    async () => {
      await assert.rejects(inspect(), /dependency link escapes/);
      expect(readFileSync(path.join(foreignFixture, 'retained.txt'), 'utf8')).toBe(
        'qualification ownership sentinel\n',
      );
    },
  );

  if (process.platform !== 'win32') {
    const socketFile = path.join(ready.package_root, 'bin/io.sock');
    const listener = Bun.listen({ unix: socketFile, socket: { data() {} } });

    await withCleanup(
      [
        () => {
          listener.stop(true);
        },
        () => {
          if (existsSync(socketFile)) unlinkSync(socketFile);
        },
      ],
      async () => {
        await assert.rejects(inspect(), /unsupported filesystem entry/);
      },
    );
  }

  await rejectChange(path.join(ready.package_root, '.bun-version'), '1.4.1\n', 'Bun pin differs');

  const dependency = ready.package_binding.files.find(
    (file) => file.path.startsWith('node_modules/') && file.path.endsWith('package.json'),
  );

  expect(dependency).toBeDefined();

  if (dependency === undefined) throw new Error('qualified package is missing its dependency manifest');
  await rejectChange(path.join(ready.package_root, dependency.path), '{}', 'drift');
  expect((await inspect()).package_binding.digest).toBe(ready.package_binding.digest);
}
