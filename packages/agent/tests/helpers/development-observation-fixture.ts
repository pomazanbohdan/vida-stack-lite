import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  invokeObservedControllerChild,
  invokeNestedObservedControllerChild,
  type ObservedControllerChildInvocation,
} from '../../bin/development-controller-observation.ts';
import { createPrivateControllerPackage } from '../../tooling/admission-gate-fixture.js';
import { isRecord as isJsonRecord } from '../../src/contracts/forward-controller-values.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';

type ObservedChildResult = ReturnType<typeof invokeObservedControllerChild>;

const packageRoot = path.resolve(import.meta.dirname, '../..');
const helperUrl = new URL('../../bin/development-controller-observation.ts', import.meta.url).href;

const fixtureParent = path.join(
  packageRoot,
  '.tmp/core-windows-resume-20261002/native15-observation-verification-20261006/fixtures',
);

const roles = ['qualifier-repair-inspect', 'qualifier-repair-plan', 'qualifier-repair-apply'] as const;
const roots: string[] = [];
const preserve = new Set<string>();

mkdirSync(fixtureParent, { recursive: true });

function fixtureRoot(parent = fixtureParent, prefix = 'controller-'): string {
  const root = mkdtempSync(path.join(parent, prefix));
  roots.push(root);

  return root;
}

function cleanupRoots() {
  for (const root of roots.splice(0)) {
    if (!preserve.has(root)) rmSync(root, { recursive: true, force: true });
  }

  preserve.clear();
}

function script(root: string, name: string, source: string): string {
  const directory = path.join(root, 'child-scripts');
  mkdirSync(directory, { recursive: true });
  const file = path.join(directory, name);
  writeFileSync(file, source, 'utf8');

  return file;
}

type RunChildOptions = Partial<Omit<ObservedControllerChildInvocation, 'controllerRoot'>>;

function runChild(controllerRoot: string, file: string, options: RunChildOptions = {}) {
  return invokeObservedControllerChild({
    executable: process.execPath,
    args: [file],
    cwd: packageRoot,
    ...options,
    controllerRoot,
    env: { ...process.env, ...options.env },
  });
}

function asRecord(value: unknown, description: string) {
  if (!isJsonRecord(value)) {
    throw new TypeError(`${description} must be an object`);
  }

  return value;
}

function asString(value: unknown, description: string): string {
  if (!isStringValue(value)) throw new TypeError(`${description} must be a string`);

  return value;
}

function jsonText(value: string | readonly number[] | readonly string[]): string {
  const serialized = JSON.stringify(value);

  if (serialized === undefined) throw new TypeError('value cannot be represented as JSON');

  return serialized;
}

function capturedText(value: ObservedChildResult['stdout']): string {
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return Buffer.from(value).toString('utf8');

  if (isStringValue(value)) return value;
  throw new TypeError('child output is unavailable');
}

function latestRun(controllerRoot: string): string {
  const observations = path.join(controllerRoot, 'observations');
  const ids = readdirSync(observations).filter((name) => name !== 'active');
  assert.equal(ids.length, 1);
  const runId = asString(ids[0], 'observation run id');

  return path.join(observations, runId);
}

function receipt(controllerRoot: string, relative = 'controller-child.json') {
  const value: unknown = JSON.parse(readFileSync(path.join(latestRun(controllerRoot), relative), 'utf8'));

  return asRecord(value, 'controller observation receipt');
}

function markerScript(root: string, name: string, marker: string, output = '') {
  return script(
    root,
    name,
    `import {writeFileSync} from 'node:fs';writeFileSync(${jsonText(marker)},'ran');${output}\n`,
  );
}

function driverOutput(controllerRoot: string, driver: string, env: NodeJS.ProcessEnv) {
  const attempt = spawnSync(process.execPath, [driver], {
    cwd: packageRoot,
    env: { ...process.env, TEST_CONTROLLER_ROOT: controllerRoot, ...env },
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10_000,
  });

  if (attempt.status !== 0) preserve.add(controllerRoot);
  assert.equal(attempt.error, undefined);
  assert.equal(attempt.signal, null);
  assert.equal(attempt.status, 0, attempt.stderr);

  return attempt.stdout;
}

function restartAttempt(controllerRoot: string) {
  const marker = path.join(controllerRoot, 'second-child-ran');
  const markerChild = markerScript(controllerRoot, 'second-child.mjs', marker);

  const file = script(
    controllerRoot,
    `restart-${path.basename(marker)}.mjs`,
    `import { invokeObservedControllerChild } from ${jsonText(helperUrl)};\n` +
      `try { invokeObservedControllerChild({ controllerRoot: process.env.TEST_CONTROLLER_ROOT, executable: process.execPath, args: [process.env.TEST_MARKER_CHILD], cwd: process.cwd(), env: process.env }); process.stdout.write('launched'); } catch { process.stdout.write('blocked'); }\n`,
  );

  assert.equal(driverOutput(controllerRoot, file, { TEST_MARKER_CHILD: markerChild }), 'blocked');
  assert.equal(existsSync(marker), false);
}

function privatePinDriver(controllerRoot: string, stdout: Buffer, stderr: Buffer) {
  const fixture = createPrivateControllerPackage(controllerRoot, packageRoot);
  const pin = path.join(fixture.root, '.bun-version');

  const child = script(
    controllerRoot,
    'remove-private-pin.mjs',
    `import { unlinkSync } from 'node:fs';\n` +
      `unlinkSync(${jsonText(pin)});\n` +
      `process.stdout.write(Buffer.from(${jsonText([...stdout])}));\n` +
      `process.stderr.write(Buffer.from(${jsonText([...stderr])}));\n` +
      `process.exitCode = 23;\n`,
  );

  const driver = path.join(fixture.root, 'invoke.mjs');
  writeFileSync(
    driver,
    `import { invokeObservedControllerChild } from ${jsonText(pathToFileURL(fixture.observer).href)};\n` +
      `const result = invokeObservedControllerChild({ controllerRoot: process.env.TEST_CONTROLLER_ROOT, executable: process.execPath, args: [process.env.TEST_CHILD], cwd: process.cwd(), env: process.env });\n` +
      `process.stdout.write(JSON.stringify({ status: result.status, observation_complete: result.observation_complete }));\n`,
    'utf8',
  );

  return { pin, output: driverOutput(controllerRoot, driver, { TEST_CHILD: child }) };
}

const internalEnvironmentKeys = [
  'VIDA_CONTROLLER_OBSERVATION_ROOT',
  'VIDA_CONTROLLER_OBSERVATION_RUN_ID',
  'VIDA_CONTROLLER_OBSERVATION_TOKEN',
  'VIDA_CONTROLLER_OBSERVATION_RUN_ROOT',
] as const;

function installInternalEnvironment(values: Readonly<Record<string, string>>): () => void {
  const previous = new Map(internalEnvironmentKeys.map((key) => [key, process.env[key]]));

  for (const key of internalEnvironmentKeys) delete process.env[key];
  Object.assign(process.env, values);

  return () => {
    for (const key of internalEnvironmentKeys) {
      const value = previous.get(key);

      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

function contextVariables(observations: string, runId: string, token: string, runRoot: string) {
  return {
    VIDA_CONTROLLER_OBSERVATION_ROOT: observations,
    VIDA_CONTROLLER_OBSERVATION_RUN_ID: runId,
    VIDA_CONTROLLER_OBSERVATION_TOKEN: token,
    VIDA_CONTROLLER_OBSERVATION_RUN_ROOT: runRoot,
  };
}

function invokeNestedWithMarker(marker: string): void {
  invokeNestedObservedControllerChild({
    role: roles[0],
    executable: process.execPath,
    args: [marker],
    cwd: packageRoot,
  });
}

function withEnvironment<T>(values: Readonly<Record<string, string>>, run: () => T): T {
  const restore = installInternalEnvironment(values);

  try {
    return run();
  } finally {
    restore();
  }
}

function reservationFixture(runId: string, token = 'current-token') {
  const controllerRoot = fixtureRoot();
  preserve.add(controllerRoot);
  const observations = path.join(controllerRoot, 'observations');
  const runRoot = path.join(observations, runId);
  const active = path.join(observations, 'active');
  mkdirSync(path.join(runRoot, 'nested'), { recursive: true });
  mkdirSync(active);

  const reservation = {
    schema: 'DevelopmentControllerObservationReservation/v1',
    status: 'active',
    run_id: runId,
    token,
    observations_root: observations,
    expected_nested: roles,
    created_at: '2026-10-18T00:00:00.000Z',
  };

  const file = path.join(active, 'reservation.json');

  type Damage = Partial<Record<keyof typeof reservation, string | number | null | number[]>>;

  function write(overrides: Damage = {}, destination = file) {
    writeFileSync(destination, JSON.stringify({ ...reservation, ...overrides }) + '\n');
  }

  const context = contextVariables(observations, runId, token, runRoot);

  return { controllerRoot, context, runRoot, file, write };
}

function callerContextChild(controllerRoot: string, marker: string) {
  const child = script(
    controllerRoot,
    'caller-context.mjs',
    `import { invokeNestedObservedControllerChild } from ${jsonText(helperUrl)};\n` +
      `const keys = ${jsonText(internalEnvironmentKeys)};\n` +
      `let nestedBlocked = false; try { invokeNestedObservedControllerChild({ role: ${jsonText(roles[0]!)}, executable: process.execPath, args: [${jsonText(marker)}], cwd: process.cwd() }); } catch (error) { nestedBlocked = error instanceof Error && /lacks its active compound context/.test(error.message); }\n` +
      `process.stdout.write(JSON.stringify({ leaked: keys.filter((key) => process.env[key] !== undefined), nestedBlocked }));\n`,
  );

  return runChild(controllerRoot, child, {
    env: contextVariables(controllerRoot, 'caller-run', 'caller-token', path.join(controllerRoot, 'caller-run')),
  });
}

function compoundChild(
  controllerRoot: string,
  mode: 'compound' | 'missing-nested-receipt' | 'persistence-failure' | 'foreign-parent',
) {
  const scripts = roles.map((role) =>
    script(controllerRoot, `${role}.mjs`, `process.stdout.write(${jsonText(role)});\n`),
  );

  const missing = mode === 'missing-nested-receipt';
  const children = missing ? roles.slice(0, 2) : roles;

  const commands = [
    "import fs from 'node:fs'; import path from 'node:path';",
    `import { invokeNestedObservedControllerChild,invokeObservedControllerChild } from ${jsonText(helperUrl)};`,
  ];

  const forbidden =
    mode === 'compound'
      ? markerScript(controllerRoot, 'forbidden.mjs', path.join(controllerRoot, 'forbidden-child-ran'))
      : undefined;

  if (forbidden)
    commands.push(`let independent=false;
   try { invokeObservedControllerChild({controllerRoot:path.dirname(process.env.VIDA_CONTROLLER_OBSERVATION_ROOT),executable:process.execPath,args:[${jsonText(forbidden)}],cwd:process.cwd(),env:process.env}); }
   catch { independent=true; }`);
  commands.push(`const files=process.env.TEST_NESTED_FILES.split('|');
 for(const [index, role] of ${jsonText(children)}.entries()){
   const result=invokeNestedObservedControllerChild({role,executable:process.execPath,args:[files[index]],cwd:process.cwd(),timeout:${missing ? 500 : 30000}});
   if(result.status!==0) process.exit(21);
 }`);

  if (forbidden)
    commands.push(`let duplicate=false;
   try {invokeNestedObservedControllerChild({role:${jsonText(roles[0])},executable:process.execPath,args:[${jsonText(forbidden)}],cwd:process.cwd(),timeout:30000});}
   catch {duplicate=true;}
   if(!independent||!duplicate) process.exit(22);
   process.stdout.write('independent=blocked;duplicate=blocked');`);
  else if (mode === 'foreign-parent')
    commands.push(`const file=path.join(process.env.VIDA_CONTROLLER_OBSERVATION_RUN_ROOT,'nested','qualifier-repair-apply.json');
      const receipt=JSON.parse(fs.readFileSync(file,'utf8'));
      fs.writeFileSync(file,JSON.stringify({...receipt,parent_id:crypto.randomUUID()})+'\\n');`);
  else
    commands.push(
      missing
        ? "process.stdout.write('parent-finished');"
        : "fs.mkdirSync(path.join(process.env.VIDA_CONTROLLER_OBSERVATION_RUN_ROOT,'parent-complete.json'));",
    );
  const parent = script(controllerRoot, `${mode}-parent.mjs`, commands.join('\n'));

  return runChild(controllerRoot, parent, {
    nestedChildren: roles,
    ...(missing && { timeout: 1000 }),
    env: { TEST_NESTED_FILES: scripts.join('|') },
  });
}

export {
  asRecord,
  asString,
  callerContextChild,
  capturedText,
  cleanupRoots,
  compoundChild,
  contextVariables,
  fixtureRoot,
  internalEnvironmentKeys,
  invokeNestedWithMarker,
  jsonText,
  latestRun,
  markerScript,
  packageRoot,
  preserve,
  privatePinDriver,
  receipt,
  reservationFixture,
  restartAttempt,
  roles,
  runChild,
  script,
  withEnvironment,
};
