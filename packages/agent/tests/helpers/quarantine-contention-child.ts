// Run only in a fresh process. The module mock must precede the repository import.
import { mock } from 'bun:test';
import * as fs from 'node:fs';
import path from 'node:path';
import { isNumberValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';
import type { CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';

const [role, root] = process.argv.slice(2);

if (!root || !role || !['owner', 'candidate', 'fresh', 'fault'].includes(role))
  throw new Error('Missing lock protocol arguments');

const data = path.join(root, 'data');
const control = path.join(root, 'control');
const resource = 'data/race';
const lockName = 'race.lock';
const guardName = lockName + '.reclaim';
const lockPath = path.join(data, lockName);
const guardPath = path.join(data, guardName);
const real = Object.freeze({ ...fs });
const markerPath = (name: string) => path.join(control, name + '.json');

function marker(name: string, value: CanonicalJsonValue = {}) {
  const file = markerPath(name);
  real.writeFileSync(file + '.tmp', JSON.stringify(value));
  real.renameSync(file + '.tmp', file);
}

function waitFor(name: string) {
  const deadline = Date.now() + 2000;
  const sleep = new Int32Array(new SharedArrayBuffer(4));

  while (!real.existsSync(markerPath(name))) {
    if (Date.now() >= deadline) {
      marker(role + '-protocol-timeout', { waitingFor: name });
      throw new Error('Timed out waiting for ' + name);
    }

    Atomics.wait(sleep, 0, 0, 10);
  }
}

function identity(target: string | number) {
  const stats = isNumberValue(target)
    ? real.fstatSync(target, { bigint: true })
    : real.lstatSync(target, { bigint: true, throwIfNoEntry: false });

  return stats ? { dev: String(stats.dev), ino: String(stats.ino) } : null;
}

function image(file: string, guard = false) {
  return { identity: identity(file), bytes: real.readFileSync(guard ? path.join(file, 'owner.json') : file, 'base64') };
}

function matches(target: fs.PathLike, name: string) {
  if (!isStringValue(target) || path.basename(target) !== name) return false;

  try {
    return real.realpathSync(path.dirname(target)) === real.realpathSync(data);
  } catch {
    return false;
  }
}

const primaryFailure = Object.assign(new Error('injected lock quarantine unlink failure'), { code: 'EIO' });
const guardFailure = Object.assign(new Error('injected reclaim guard unlink failure'), { code: 'EACCES' });
const lockFds = new Set<number>();
const guardOwnerFds = new Set<number>();
let faultArmed = false;
let ownerPublished = false;

function mkdirSync(...args: Parameters<typeof fs.mkdirSync>) {
  const result = real.mkdirSync(...args);

  if (
    (role === 'candidate' || (role === 'fresh' && !real.existsSync(markerPath('fresh-exclusive-open')))) &&
    matches(args[0], guardName)
  )
    marker(role + '-gate-created', { guard: identity(guardPath) });

  return result;
}

function openSync(...args: Parameters<typeof fs.openSync>) {
  const [target, flags] = args;

  const create =
    role !== 'owner' && matches(target, lockName) && isNumberValue(flags) && (flags & real.constants.O_EXCL) !== 0;

  const beforeGuard = create ? identity(guardPath) : null;

  if (create && role === 'candidate')
    marker('candidate-exclusive-attempt', { lock: identity(lockPath), guard: beforeGuard });
  const fd = real.openSync(...args);

  if (create && role === 'fresh') {
    lockFds.add(fd);
    marker('fresh-exclusive-open', {
      beforeGuard,
      afterGuard: identity(guardPath),
      lock: identity(fd),
      pathLock: identity(lockPath),
    });
  }

  if (
    faultArmed &&
    isStringValue(target) &&
    path.basename(target) === 'owner.json' &&
    matches(path.dirname(target), guardName)
  )
    guardOwnerFds.add(fd);

  if (create && role === 'candidate') marker('candidate-created', { lock: identity(fd) });

  return fd;
}

function writeFileSync(...args: Parameters<typeof fs.writeFileSync>) {
  real.writeFileSync(...args);
  const [target] = args;

  if (!isNumberValue(target)) return;

  if (faultArmed && guardOwnerFds.has(target)) {
    marker('fault-guard-owner-created', image(guardPath, true));
    ownerPublished = true;
  }

  if (role === 'fresh' && lockFds.has(target))
    marker('fresh-payload-published', {
      lock: identity(target),
      pathLock: identity(lockPath),
      guard: identity(guardPath),
    });
}

function quarantine(target: string, source: string, suffix: string) {
  const name = path.basename(target);

  return name.startsWith('.' + source + '.') && name.endsWith(suffix) && matches(target, name);
}

function unlinkSync(target: fs.PathLike) {
  if (isStringValue(target) && (faultArmed || role === 'owner') && quarantine(target, lockName, '.reclaimed')) {
    if (faultArmed) {
      marker('fault-lock-quarantine-before-unlink', { ...image(target), path: target });
      throw primaryFailure;
    }

    const lock = identity(target);
    real.unlinkSync(target);
    marker('owner-unlinked', { lock, guard: identity(guardPath) });
    waitFor('continue-owner');

    return;
  }

  if (
    faultArmed &&
    isStringValue(target) &&
    path.basename(target) === 'owner.json' &&
    quarantine(path.dirname(target), guardName, '.released')
  ) {
    const directory = path.dirname(target);
    marker('fault-guard-quarantine-before-owner-unlink', { ...image(directory, true), path: directory });
    throw guardFailure;
  }

  real.unlinkSync(target);
}

type Access = ReturnType<typeof import('../../src/config/safe-repository-access.ts').requireSafeRepositoryAccess>;

function candidate(access: Access) {
  let callbackEntered = false;

  try {
    access.withExclusiveLock(resource, 'live lock contender', () => {
      callbackEntered = true;
      marker('candidate-entered', { guard: identity(guardPath) });

      return 'must not enter';
    });
    marker('candidate-returned', { callbackEntered });
  } catch (error) {
    marker('candidate-denied', {
      callbackEntered,
      name: error instanceof Error ? error.name : null,
      code: error instanceof Error && 'code' in error && isStringValue(error.code) ? error.code : null,
    });
  }

  marker('candidate-done');
}

function fault(access: Access) {
  let callbackCount = 0;
  let caught: unknown;

  try {
    access.withExclusiveLock(resource, 'dual cleanup failure', () => {
      callbackCount++;
      marker('fault-lock-owned', image(lockPath));
      faultArmed = true;

      return 'callback once';
    });
  } catch (error) {
    caught = error;
  }

  if (
    !(caught instanceof AggregateError) ||
    caught.errors.length !== 2 ||
    caught.errors[0] !== primaryFailure ||
    caught.errors[1] !== guardFailure ||
    caught.cause !== primaryFailure ||
    callbackCount !== 1 ||
    !ownerPublished
  )
    throw new Error('public release failure did not preserve exact primary-first errors or callback count');
  marker('fault-result', {
    callbackCount,
    lock: image(lockPath),
    guard: image(guardPath, true),
    entries: real.readdirSync(data).sort(),
  });
}

try {
  const hooks = { openSync, mkdirSync, writeFileSync, unlinkSync };
  await mock.module('node:fs', () => ({ ...real, default: real, ...hooks }));
  const mocked = await import('node:fs');

  for (const key of ['openSync', 'mkdirSync', 'writeFileSync', 'unlinkSync'] as const)
    if (mocked[key] !== hooks[key]) throw new Error('fresh node:fs mock missed ' + key);
  const safe = await import('../../src/config/safe-repository-access.ts');
  const access = safe.requireSafeRepositoryAccess(root);

  if (role === 'owner') {
    access.withExclusiveLock(resource, 'guard serialization owner', () => {
      marker('owner-ready', { lock: identity(lockPath) });
      waitFor('release-owner');

      return 'owner released';
    });
    marker('owner-done');
  } else if (role === 'candidate') candidate(access);
  else if (role === 'fresh') {
    access.withExclusiveLock(resource, 'fresh lock contender', () => {
      marker('fresh-callback', { guard: identity(guardPath), lock: identity(lockPath) });

      return 'fresh callback';
    });
    marker('fresh-done');
  } else fault(access);
} catch (error) {
  marker(role + '-error', {
    name: error instanceof Error ? error.name : null,
    code: error instanceof Error && 'code' in error && isStringValue(error.code) ? error.code : null,
    message: error instanceof Error ? error.message : String(error),
    stack: error instanceof Error ? (error.stack ?? null) : null,
  });
  process.exitCode = 1;
}
