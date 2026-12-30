import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, mock, test } from 'bun:test';
import { readPin } from '../bin/bun.ts';
import { readRuntimeConfigIdentityForObservation } from '../src/config/runtime-config.ts';
import { repositoryReadOnlyObservation, requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import { invokeNestedObservedControllerChild } from '../bin/development-controller-observation.ts';
import { prepareDevelopmentController } from '../bin/development-controller.ts';
import { linkFixturePath } from '../tooling/admission-gate-fixture.js';
import { isRecord as isJsonRecord } from '../src/contracts/forward-controller-values.ts';
import { isNumberValue } from '../src/contracts/predicate-primitives.ts';
import * as driver from './helpers/development-observation-fixture.js';

const { fixtureRoot, receipt, runChild, packageRoot, roles, preserve, script } = driver;
const repositoryRoot = path.resolve(packageRoot, '../..');

afterEach(driver.cleanupRoots);

test.skipIf(process.platform !== 'linux')(
  'read-only repository observation verifies present and absent paths without sidecars and preserves CAS denial',
  () => {
    const root = fixtureRoot();
    const configRoot = path.join(root, 'config');
    mkdirSync(configRoot);
    writeFileSync(path.join(configRoot, 'present.json'), '{"ready":true}\n');
    const access = requireSafeRepositoryAccess(root);
    const observation = repositoryReadOnlyObservation(access);

    expect(observation.fileExists('.vida', 'observed absent project directory')).toBe(false);
    expect(observation.fileExists('.vida/activation.v1.json', 'observed absent activation')).toBe(false);
    expect(observation.fileExists('config/present.json', 'observed present config')).toBe(true);
    expect(observation.fileExists('config/missing.json', 'observed missing config')).toBe(false);
    expect(observation.listFiles('config', 'observed config directory')).toEqual(['present.json']);
    expect(observation.readText('config/present.json', 'observed config bytes')).toBe('{"ready":true}\n');
    expect(access.fileExists('config/present.json', 'mutable CAS file existence')).toBe(true);
    expect(readdirSync(configRoot).sort()).toEqual(['present.json']);
    expect(readdirSync(root).sort()).toEqual(['config']);
    expect(existsSync(path.join(root, '..vida.cas.lock'))).toBe(false);
    const brokenAccess = { ...access };

    Reflect.set(brokenAccess, 'readVerifiedCaptureBytes', undefined);
    expect(() => repositoryReadOnlyObservation(brokenAccess)).toThrow(/verified read-only observation/);

    access.withExclusiveLock('config/.present.json.cas', 'read-only observation lock owner', () => {
      const ownerPath = path.join(configRoot, '.present.json.cas.lock');
      const ownerBytes = readFileSync(ownerPath);
      expect(() => observation.fileExists('config/present.json', 'contended observation')).toThrow(/active CAS writer/);
      expect(() => observation.readText('config/present.json', 'contended observation read')).toThrow(
        /active CAS writer/,
      );
      expect(() => access.fileExists('config/present.json', 'existing CAS path remains locked')).toThrow();
      expect(readFileSync(ownerPath)).toEqual(ownerBytes);
      expect(readFileSync(path.join(configRoot, 'present.json'), 'utf8')).toBe('{"ready":true}\n');
    });
  },
);

test('controller config identity uses the no-write verified observation path', () => {
  const lockPaths = [
    path.join(repositoryRoot, '.agent-runtime.config.v1.yaml.cas.lock'),
    path.join(repositoryRoot, '..vida.cas.lock'),
    path.join(repositoryRoot, '.vida', '.activation.v1.json.cas.lock'),
    path.join(repositoryRoot, '.vida', '.project-upgrade.v1.json.cas.lock'),
  ];

  const before = lockPaths.map(existsSync);
  const identity = readRuntimeConfigIdentityForObservation(repositoryRoot);
  expect(identity.bundle).toBe('vida-agent');
  expect(identity.repository_id.length).toBeGreaterThan(0);
  expect(identity.project_ids.length).toBeGreaterThan(0);
  expect(lockPaths.map(existsSync)).toEqual(before);
});

const runtimeConfigUrl = pathToFileURL(path.join(packageRoot, 'src/config/runtime-config.ts')).href;
const originalRuntimeConfig = { ...(await import('../src/config/runtime-config.ts')) };

for (const mode of ['invalid-api', 'foreign-bundle', 'loader-error', 'loader-undefined'] as const)
  test(`controller module guard preserves failure-before-construction for ${mode}`, async () => {
    const scratch = fixtureRoot(tmpdir(), 'vida-controller-module-');
    preserve.add(scratch);
    const controllerRoot = path.join(scratch, 'controller');
    const calls: string[] = [];
    const bodyError = new Error('runtime config loader failed');

    const readRuntimeConfigIdentityForObservation =
      mode === 'invalid-api'
        ? 42
        : (root: string) => {
            calls.push(root);

            if (mode === 'loader-error') throw bodyError;

            if (mode === 'loader-undefined') throw undefined;

            return { bundle: 'foreign', repository_id: 'fixture', project_ids: [] };
          };

    let completed = false;

    try {
      await mock.module(runtimeConfigUrl, () => ({
        ...originalRuntimeConfig,
        readRuntimeConfigIdentityForObservation,
      }));

      const expected =
        mode === 'invalid-api'
          ? 'Development controller runtime config API is invalid.'
          : 'Development controller is restricted to the Source logical packages/agent bundle.';

      await assert.rejects(
        () => prepareDevelopmentController({ target: repositoryRoot, controllerRoot }),
        (error) => {
          if (mode === 'loader-error') return error === bodyError;

          if (mode === 'loader-undefined') return error === undefined;
          assert.ok(error instanceof Error);
          assert.equal(error.message, expected);

          return true;
        },
      );
      assert.deepEqual(calls, mode === 'invalid-api' ? [] : [repositoryRoot]);
      assert.equal(existsSync(controllerRoot), false);
      completed = true;
    } finally {
      await mock.module(runtimeConfigUrl, () => originalRuntimeConfig);
      const restored: unknown = await import(runtimeConfigUrl);
      assert.ok(isJsonRecord(restored));
      assert.equal(restored.loadRuntimeConfig, originalRuntimeConfig.loadRuntimeConfig);

      if (completed) preserve.delete(scratch);
    }
  });

test('captures launch runtime context before a child removes its private package pin', () => {
  const controllerRoot = fixtureRoot();
  const stdout = Buffer.from([0x00, 0x70, 0xff, 0x0a]);
  const stderr = Buffer.from([0x65, 0x00, 0xc3, 0x28]);
  const { pin, output } = driver.privatePinDriver(controllerRoot, stdout, stderr);
  assert.deepEqual(JSON.parse(output), { status: 23, observation_complete: true });
  assert.equal(existsSync(pin), false);

  const stored = receipt(controllerRoot);
  assert.equal(stored.capture_status, 'complete');
  assert.equal(stored.exit_code, 23);
  assert.equal(
    driver.asRecord(stored.runtime, 'runtime context').pinned_bun_version,
    readFileSync(path.join(packageRoot, '.bun-version'), 'utf8').trim(),
  );
  assert.deepEqual(Buffer.from(driver.asString(stored.stdout_base64, 'stdout base64'), 'base64'), stdout);
  assert.deepEqual(Buffer.from(driver.asString(stored.stderr_base64, 'stderr base64'), 'base64'), stderr);
  assert.equal(existsSync(path.join(controllerRoot, 'observations/active/reservation.json')), false);
});

test('retains exact raw streams and command context outside a cleaned qualification fixture', () => {
  const controllerRoot = fixtureRoot();
  const stdout = Buffer.from([0x00, 0x41, 0xff, 0x0a]);
  const stderr = Buffer.from([0x42, 0x00, 0xc3, 0x28]);

  const file = script(
    controllerRoot,
    'success.mjs',
    `process.stdout.write(Buffer.from(${driver.jsonText([...stdout])})); process.stderr.write(Buffer.from(${driver.jsonText([...stderr])}));\n`,
  );

  const fixture = path.join(controllerRoot, 'qualification-fixture');
  mkdirSync(fixture);
  const result = runChild(controllerRoot, file);
  assert.equal(result.status, 0);
  assert.equal(result.observation_complete, true);
  rmSync(fixture, { recursive: true });
  const stored = receipt(controllerRoot);
  assert.equal(stored.role, 'controller-child');
  assert.equal(stored.capture_status, 'complete');
  assert.equal(stored.executable, process.execPath);
  assert.deepEqual(stored.args, [file]);
  assert.equal(stored.parent_cwd, packageRoot);
  assert.equal(stored.child_cwd, packageRoot);
  const runtime = driver.asRecord(stored.runtime, 'runtime context');
  assert.equal(runtime.pinned_bun_version, readPin(packageRoot));
  assert.deepEqual(Buffer.from(driver.asString(stored.stdout_base64, 'stdout base64'), 'base64'), stdout);
  assert.deepEqual(Buffer.from(driver.asString(stored.stderr_base64, 'stderr base64'), 'base64'), stderr);
  assert.equal(existsSync(path.join(driver.latestRun(controllerRoot), 'parent-complete.json')), true);
});

test('retains stdout-only, stderr-only and combined terminal nonzero results', () => {
  for (const [name, stdout, stderr] of [
    ['stdout', 'only-out', ''],
    ['stderr', '', 'only-err'],
    ['combined', 'out', 'err'],
  ] as const) {
    const root = fixtureRoot();

    const writes =
      (stdout ? `process.stdout.write(${driver.jsonText(stdout)});` : '') +
      (stderr ? `process.stderr.write(${driver.jsonText(stderr)});` : '');

    const child = script(root, `${name}.mjs`, writes + 'process.exitCode=17;');
    const result = runChild(root, child);
    assert.equal(result.status, 17);
    assert.equal(result.observation_complete, true);
    expect(receipt(root)).toMatchObject({
      capture_status: 'complete',
      exit_code: 17,
      stdout_base64: Buffer.from(stdout).toString('base64'),
      stderr_base64: Buffer.from(stderr).toString('base64'),
    });
  }
});

test('retains a spawn error and keeps its reservation UNKNOWN', () => {
  const controllerRoot = fixtureRoot();
  preserve.add(controllerRoot);
  const missing = path.join(controllerRoot, 'missing-executable.exe');
  const result = runChild(controllerRoot, missing, { executable: missing, args: [] });
  assert.ok(result.error);
  assert.equal(result.observation_complete, false);
  const stored = receipt(controllerRoot);
  assert.equal(stored.capture_status, 'UNKNOWN');
  const spawnError = driver.asRecord(stored.spawn_error, 'spawn error');
  assert.equal(spawnError.name, 'Error');
  assert.match(driver.asString(spawnError.message, 'spawn error message'), /ENOENT/);
  assert.equal(spawnError.code, 'ENOENT');
  assert.equal(spawnError.path, missing);
  assert.equal(existsSync(path.join(controllerRoot, 'observations/active/reservation.json')), true);
});

test('keeps partial bytes on the pinned Node-compatible buffer-limit outcome and denies fresh-process reissue', () => {
  const controllerRoot = fixtureRoot();
  preserve.add(controllerRoot);
  const file = script(controllerRoot, 'too-much-output.mjs', 'process.stdout.write(Buffer.alloc(512 * 1024, 0x78));\n');
  const result = runChild(controllerRoot, file, { maxBuffer: 16 * 1024 });
  assert.ok(result.error);
  assert.equal(result.observation_complete, false);
  const stored = receipt(controllerRoot);
  assert.equal(stored.capture_status, 'UNKNOWN');
  const stdoutBytes = stored.stdout_bytes;
  assert.ok(isNumberValue(stdoutBytes));
  assert.ok(stdoutBytes > 0);
  assert.ok(stdoutBytes < 512 * 1024);
  assert.equal(stored.stdout_base64, Buffer.alloc(stdoutBytes, 0x78).toString('base64'));
  driver.restartAttempt(controllerRoot);
});

test('retains a timed out child as UNKNOWN and denies launch after a parent process restart', () => {
  const controllerRoot = fixtureRoot();
  preserve.add(controllerRoot);
  const started = path.join(controllerRoot, 'first-child-started');

  const file = script(
    controllerRoot,
    'timed-child.mjs',
    `import { writeFileSync } from 'node:fs'; writeFileSync(${driver.jsonText(started)}, 'started'); setInterval(() => {}, 1000);\n`,
  );

  const result = runChild(controllerRoot, file, { timeout: 200 });
  assert.ok(result.error || result.signal || result.status !== 0);
  assert.equal(result.observation_complete, false);
  assert.equal(receipt(controllerRoot).capture_status, 'UNKNOWN');
  assert.equal(existsSync(started), true);
  driver.restartAttempt(controllerRoot);
});

test('rejects an existing compound reservation and a linked observation root before launch', () => {
  for (const linked of [false, true]) {
    const root = fixtureRoot(),
      marker = path.join(root, 'must-not-run');

    const child = driver.markerScript(root, linked ? 'linked-mark.mjs' : 'mark.mjs', marker);

    if (linked) {
      const outside = path.join(root, 'outside');
      mkdirSync(outside);
      symlinkSync(outside, path.join(root, 'observations'), process.platform === 'win32' ? 'junction' : 'dir');
    } else mkdirSync(path.join(root, 'observations/active'), { recursive: true });
    assert.throws(() => runChild(root, child), linked ? /observation|linked/i : /observation/i);
    assert.equal(existsSync(marker), false);
  }
});

test('strips caller supplied observation context before launching a controller child', () => {
  const controllerRoot = fixtureRoot();
  preserve.add(controllerRoot);
  const marker = path.join(controllerRoot, 'caller-context-child-ran');
  const result = driver.callerContextChild(controllerRoot, marker);
  assert.equal(result.status, 0, driver.capturedText(result.stderr));
  assert.equal(result.observation_complete, true);
  assert.deepEqual(JSON.parse(driver.capturedText(result.stdout)), { leaked: [], nestedBlocked: true });
  assert.equal(existsSync(marker), false);
  preserve.delete(controllerRoot);
});

test('refuses nested launches without every controller-owned command-context value', () => {
  const controllerRoot = fixtureRoot();
  preserve.add(controllerRoot);
  const marker = path.join(controllerRoot, 'must-not-run');
  const child = driver.markerScript(controllerRoot, 'untrusted-nested-context.mjs', marker);

  const root = path.join(controllerRoot, 'observations'),
    run = 'untrusted-run',
    token = 'untrusted-token';

  const reject = (context: Record<string, string>, reason: RegExp) =>
    driver.withEnvironment(context, () => {
      assert.throws(() => driver.invokeNestedWithMarker(child), reason);
      assert.equal(existsSync(marker), false);
    });

  for (const key of driver.internalEnvironmentKeys) {
    const partial: Record<string, string> = driver.contextVariables(root, run, token, path.join(root, run));
    delete partial[key];
    reject(partial, /lacks its active compound context/);
  }

  const wrong = path.join(controllerRoot, 'not-observations');
  mkdirSync(path.join(wrong, run), { recursive: true });
  mkdirSync(path.join(root, 'different-run'), { recursive: true });

  for (const [parent, runRoot] of [
    [wrong, path.join(wrong, run)],
    [root, path.join(root, 'different-run')],
    [root, path.join(controllerRoot, 'elsewhere')],
  ] as const)
    reject(driver.contextVariables(parent, run, token, runRoot), /nested observation location differs/);
  preserve.delete(controllerRoot);
});

test('binds nested launch context to a well-formed current reservation before child launch', () => {
  const { controllerRoot, write, context } = driver.reservationFixture('bound-run');
  const marker = path.join(controllerRoot, 'reservation-child-must-not-run');
  const child = driver.markerScript(controllerRoot, 'reservation-child.mjs', marker);
  driver.withEnvironment(context, () => {
    const reject = (change: Parameters<typeof write>[0], reason: RegExp) => {
      write(change);
      assert.throws(() => driver.invokeNestedWithMarker(child), reason, JSON.stringify(change));
      assert.equal(existsSync(marker), false);
    };

    for (const change of [
      { schema: 'DevelopmentControllerObservationReservation/v0' },
      { status: 'complete' },
      { run_id: 17 },
      { token: null },
      { observations_root: [] },
      { expected_nested: [17] },
      { created_at: 17 },
      { run_id: 'another-run' },
      { token: 'another-token' },
      { observations_root: '/another/observations' },
    ])
      reject(change, /reservation identity differs/);
    reject({ expected_nested: [] }, /nested reservation is incomplete/);
  });
  preserve.delete(controllerRoot);
});

test('rejects a linked active reservation before issuing the nested child', () => {
  const { controllerRoot, write, file, context } = driver.reservationFixture('linked-reservation-run');
  const marker = path.join(controllerRoot, 'linked-reservation-child-ran');
  const child = driver.markerScript(controllerRoot, 'linked-reservation.mjs', marker);
  write({}, path.join(controllerRoot, 'external-reservation.json'));
  linkFixturePath(file, controllerRoot);
  driver.withEnvironment(context, () => {
    assert.throws(() => driver.invokeNestedWithMarker(child), /active reservation is not a regular file/);
    assert.equal(existsSync(marker), false);
  });
  preserve.delete(controllerRoot);
});

test('rejects invalid public nested-child declarations before creating observations', () => {
  const cases: Array<{ readonly name: string; readonly nestedChildren: readonly unknown[] }> = [
    { name: 'non-string role', nestedChildren: [17] },
    { name: 'undeclared role', nestedChildren: ['undeclared-role'] },
    { name: 'duplicate role', nestedChildren: [roles[0], roles[0]] },
    { name: 'incomplete declaration', nestedChildren: [roles[0]] },
  ];

  for (const scenario of cases) {
    const controllerRoot = fixtureRoot();
    preserve.add(controllerRoot);
    const child = script(controllerRoot, `${scenario.name.replaceAll(' ', '-')}.mjs`, "process.stdout.write('ran');\n");
    assert.throws(
      () => runChild(controllerRoot, child, { nestedChildren: scenario.nestedChildren }),
      /nested child declaration/,
      scenario.name,
    );
    assert.equal(existsSync(path.join(controllerRoot, 'observations')), false, scenario.name);
    preserve.delete(controllerRoot);
  }
});

test('runs a declared nested child through the public in-process API with its active reservation', () => {
  const runId = 'valid-nested-run',
    role = roles[0];

  const { controllerRoot, context, runRoot, write, file } = driver.reservationFixture(runId, 'valid-nested-token');
  const marker = path.join(controllerRoot, 'valid-nested-child-ran');

  const markerChild = driver.markerScript(
    controllerRoot,
    'valid-nested-child.mjs',
    marker,
    "process.stdout.write('nested-ok');",
  );

  write();
  driver.withEnvironment(context, () => {
    const result = invokeNestedObservedControllerChild({
      role,
      executable: process.execPath,
      args: [markerChild],
      cwd: packageRoot,
      timeout: 1000,
    });

    assert.equal(result.status, 0);
    assert.equal(driver.capturedText(result.stdout), 'nested-ok');
    assert.equal(existsSync(marker), true);
    const nested = receipt(controllerRoot, `nested/${role}.json`);
    assert.equal(nested.capture_status, 'complete');
    assert.equal(nested.role, role);
    assert.equal(nested.parent_id, runId);
    assert.equal(existsSync(path.join(runRoot, 'nested', `${role}.pending.json`)), false);
    assert.equal(existsSync(file), true);
  });
  preserve.delete(controllerRoot);
});

test('correlates only the declared qualification children and denies independent or duplicate launches', () => {
  const controllerRoot = fixtureRoot();
  const marker = path.join(controllerRoot, 'forbidden-child-ran');
  const result = driver.compoundChild(controllerRoot, 'compound');
  assert.equal(result.status, 0, driver.capturedText(result.stderr));
  assert.equal(result.observation_complete, true);
  assert.equal(driver.capturedText(result.stdout), 'independent=blocked;duplicate=blocked');
  assert.equal(existsSync(marker), false);

  for (const role of roles) {
    assert.equal(receipt(controllerRoot, `nested/${role}.json`).capture_status, 'complete');
  }
});

test('marks a missing declared nested receipt UNKNOWN and retains the active reservation', () => {
  const foreign = fixtureRoot();
  preserve.add(foreign);
  const mismatched = driver.compoundChild(foreign, 'foreign-parent');
  assert.equal(mismatched.status, 0, driver.capturedText(mismatched.stderr));
  assert.equal(mismatched.observation_complete, false);
  assert.equal(existsSync(path.join(foreign, 'observations/active/reservation.json')), true);
  const controllerRoot = fixtureRoot();
  preserve.add(controllerRoot);
  const omittedRole = roles[2];
  const result = driver.compoundChild(controllerRoot, 'missing-nested-receipt');

  assert.equal(result.status, 0, driver.capturedText(result.stderr));
  assert.equal(result.observation_complete, false);
  assert.equal(driver.capturedText(result.stdout), 'parent-finished');
  assert.equal(receipt(controllerRoot).capture_status, 'complete');
  assert.equal(receipt(controllerRoot, `nested/${roles[0]}.json`).capture_status, 'complete');
  assert.equal(receipt(controllerRoot, `nested/${roles[1]}.json`).capture_status, 'complete');
  assert.equal(existsSync(path.join(driver.latestRun(controllerRoot), 'nested', `${omittedRole}.json`)), false);
  const parentUnknown = receipt(controllerRoot, 'parent-unknown.json');
  assert.equal(parentUnknown.schema, 'DevelopmentControllerObservationCompletion/v1');
  assert.equal(parentUnknown.run_id, path.basename(driver.latestRun(controllerRoot)));
  assert.equal(parentUnknown.status, 'UNKNOWN');
  assert.equal(parentUnknown.controller_child, 'complete');
  assert.deepEqual(receipt(foreign, 'parent-unknown.json').nested, parentUnknown.nested);
  assert.match(driver.asString(parentUnknown.observed_at, 'UNKNOWN observation time'), /^\d{4}-\d\d-\d\dT/);
  assert.deepEqual(parentUnknown.nested, [
    { role: 'qualifier-repair-apply', capture_status: 'UNKNOWN' },
    { role: 'qualifier-repair-inspect', capture_status: 'complete' },
    { role: 'qualifier-repair-plan', capture_status: 'complete' },
  ]);
  assert.equal(existsSync(path.join(controllerRoot, 'observations/active/reservation.json')), true);
});

test('retains UNKNOWN when final compound receipt persistence fails after child completion', () => {
  const controllerRoot = fixtureRoot();
  preserve.add(controllerRoot);
  assert.throws(
    () => driver.compoundChild(controllerRoot, 'persistence-failure'),
    (error) =>
      isJsonRecord(error) && error.path === path.join(driver.latestRun(controllerRoot), 'parent-complete.json'),
  );
  const runRoot = driver.latestRun(controllerRoot);
  assert.equal(receipt(controllerRoot).capture_status, 'complete');

  for (const role of roles) {
    assert.equal(receipt(controllerRoot, `nested/${role}.json`).capture_status, 'complete');
  }

  assert.equal(existsSync(path.join(runRoot, 'parent-complete.json')), true);
  assert.equal(existsSync(path.join(controllerRoot, 'observations/active/reservation.json')), true);
  driver.restartAttempt(controllerRoot);
});
