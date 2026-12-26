import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  requireSafeRepositoryAccess,
  SafeRepositoryLockContentionError,
  safeRepositoryProviderAvailable,
} from '../src/config/safe-repository-access.js';
import { nativeBinding, type NativeBinding, type NativePathArgs } from './helpers/fs-safe-native-binding.js';
import { structuredJsonValue } from '../src/contracts/canonical-json-core.ts';

type Identity = { readonly dev: number; readonly ino: number };

type RenameTarget = {
  readonly source: string;
  readonly prefix: string;
  readonly suffix: '.reclaimed' | '.released';
  readonly enabled?: () => boolean;
};

const linuxTest = test.skipIf(process.platform !== 'linux' || !safeRepositoryProviderAvailable);

linuxTest('live lock contender refuses before admission guard', () => verifyLockRepairPhase('live'));

linuxTest('fresh lock create holds its guard through payload publication', () => verifyLockRepairPhase('fresh'));

linuxTest('lock removal and guard release failures preserve both errors and custody', () =>
  verifyLockRepairPhase('fault'),
);

type Role = 'owner' | 'candidate' | 'fresh' | 'fault';

const fileId = z.object({ dev: z.string(), ino: z.string() });
const image = z.object({ identity: fileId, bytes: z.string() });
const childScript = fileURLToPath(new URL('./helpers/quarantine-contention-child.ts', import.meta.url));

function diskImage(file: string, guard = false) {
  const stat = lstatSync(file, { bigint: true });

  return {
    identity: { dev: String(stat.dev), ino: String(stat.ino) },
    bytes: readFileSync(guard ? path.join(file, 'owner.json') : file, 'base64'),
  };
}

function absent(...files: string[]) {
  for (const file of files) expect(lstatSync(file, { throwIfNoEntry: false })).toBeUndefined();
}

function protocol(root: string) {
  const data = path.join(root, 'data');
  const control = path.join(root, 'control');
  mkdirSync(data, { mode: 0o700 });
  mkdirSync(control, { mode: 0o700 });
  const lock = path.join(data, 'race.lock');
  const guard = lock + '.reclaim';
  const marker = (name: string) => path.join(control, name + '.json');
  const exists = (name: string) => existsSync(marker(name));
  const read = (name: string) => structuredJsonValue(JSON.parse(readFileSync(marker(name), 'utf8')));
  const signal = (name: string) => writeFileSync(marker(name), '{}');
  const terminals: Promise<readonly unknown[]>[] = [];
  let hasOwner = false;

  function launch(role: Role) {
    const child = spawn(process.execPath, [childScript, role, root], {
      cwd: process.cwd(),
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stderr = '';
    child.stdout.resume();
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    const closed = once(child, 'close');

    const terminal = async () => {
      const event = await closed;
      expect(event, stderr).toEqual([0, null]);
      expect(stderr).toBe('');
    };

    terminals.push(closed);

    if (role === 'owner') hasOwner = true;

    async function wait(suffix: string) {
      const name = role + '-' + suffix;
      const deadline = performance.now() + 2000;

      while (!exists(name)) {
        if (exists(role + '-error')) throw new Error(role + ' child failed: ' + JSON.stringify(read(role + '-error')));

        if (performance.now() >= deadline) throw new Error('Timed out waiting for ' + name);
        await Bun.sleep(10);
      }
    }

    return { wait, terminal };
  }

  async function finish() {
    if (hasOwner) {
      for (const name of ['release-owner', 'continue-owner']) if (!exists(name)) signal(name);
    }

    await Promise.allSettled(terminals);
  }

  return { data, lock, guard, exists, read, signal, launch, finish };
}

type Protocol = ReturnType<typeof protocol>;

async function live({ launch, lock, guard, read, signal, exists }: Protocol) {
  const owner = launch('owner');
  await owner.wait('ready');
  const original = z.object({ lock: fileId }).parse(read('owner-ready')).lock;
  const candidate = launch('candidate');
  await candidate.wait('done');
  expect(read('candidate-denied')).toMatchObject({ callbackEntered: false, name: 'SafeRepositoryLockContentionError' });

  for (const suffix of ['entered', 'returned', 'created', 'exclusive-attempt', 'gate-created'])
    expect(exists('candidate-' + suffix)).toBe(false);
  expect(diskImage(lock).identity).toEqual(original);
  absent(guard);
  await candidate.terminal();
  signal('release-owner');
  await owner.wait('unlinked');
  const release = z.object({ lock: fileId, guard: fileId }).parse(read('owner-unlinked'));
  expect(release.lock).toEqual(original);
  expect(diskImage(guard, true).identity).toEqual(release.guard);
  absent(lock);
  signal('continue-owner');
  await owner.wait('done');
  await owner.terminal();
  absent(lock, guard);
}

async function fresh({ launch, read, lock, guard }: Protocol) {
  const child = launch('fresh');
  await child.wait('done');
  const gate = z.object({ guard: fileId }).parse(read('fresh-gate-created')).guard;

  const opened = z
    .object({ beforeGuard: fileId, afterGuard: fileId, lock: fileId, pathLock: fileId })
    .parse(read('fresh-exclusive-open'));

  expect(opened.beforeGuard).toEqual(gate);
  expect(opened.afterGuard).toEqual(gate);
  expect(opened.pathLock).toEqual(opened.lock);
  expect(read('fresh-payload-published')).toEqual({ lock: opened.lock, pathLock: opened.lock, guard: gate });
  expect(read('fresh-callback')).toEqual({ lock: opened.lock, guard: null });
  await child.terminal();
  absent(lock, guard);
}

async function dualFailure({ launch, read, lock, guard, data }: Protocol) {
  const child = launch('fault');
  await child.wait('result');
  await child.terminal();
  const owned = image.parse(read('fault-lock-owned'));
  const created = image.parse(read('fault-guard-owner-created'));
  expect(image.parse(read('fault-lock-quarantine-before-unlink'))).toEqual(owned);
  expect(image.parse(read('fault-guard-quarantine-before-owner-unlink'))).toEqual(created);
  expect(read('fault-result')).toEqual({
    callbackCount: 1,
    lock: owned,
    guard: created,
    entries: ['race.lock', 'race.lock.reclaim'],
  });
  expect(diskImage(lock)).toEqual(owned);
  expect(diskImage(guard, true)).toEqual(created);
  expect(readdirSync(data).sort()).toEqual(['race.lock', 'race.lock.reclaim']);
}

async function verifyLockRepairPhase(phase: 'live' | 'fresh' | 'fault') {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-lock-create-release-guard-'));
  const session = protocol(root);
  let passed = false;

  try {
    await { live, fresh, fault: dualFailure }[phase](session);
    passed = true;
  } finally {
    await session.finish();

    if (passed && phase !== 'fault') rmSync(root, { recursive: true, force: true });
    else console.error('preserved ' + phase + ' lock guard fixture root: ' + root);
  }
}

linuxTest('an entered release refuses pending quarantine without becoming admission contention', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-reclaim-quarantine-release-refusal-'));
  const access = requireSafeRepositoryAccess(root);
  access.ensureDirectory('data', 'release quarantine refusal fixture');
  const lockPath = path.join(root, 'data', 'entered.lock');
  const quarantinePath = path.join(root, 'data', `.entered.lock.${randomUUID()}.reclaimed`);
  const quarantineBytes = Buffer.from('opaque unresolved quarantine fixture\n');
  let calls = 0;
  let result: unknown;
  let failure: unknown;
  let ownedBytes: Buffer<ArrayBuffer> | undefined;
  let ownedIdentity: Identity | undefined;

  try {
    result = access.withExclusiveLock('data/entered', 'entered release quarantine refusal', () => {
      calls += 1;
      ownedBytes = readFileSync(lockPath);
      ownedIdentity = identity(lockPath);
      writeFileSync(quarantinePath, quarantineBytes, { flag: 'wx' });

      return 'withheld after release refusal';
    });
  } catch (error) {
    failure = error;
  }

  if (ownedBytes === undefined || ownedIdentity === undefined)
    throw new Error('entered operation did not capture its owned lock');
  expect(calls).toBe(1);
  expect(result).toBeUndefined();
  expect(failure).not.toBeInstanceOf(SafeRepositoryLockContentionError);
  expect(failure).toMatchObject({ code: 'SAFE_REPOSITORY_LOCK_RELEASE_INCOMPLETE' });
  expect(readFileSync(lockPath)).toEqual(ownedBytes);
  expect(identity(lockPath)).toEqual(ownedIdentity);
  expect(readFileSync(quarantinePath)).toEqual(quarantineBytes);
  console.error(`retained entered release quarantine refusal fixture root: ${root}`);
});

function identity(filePath: string): Identity {
  const stats = lstatSync(filePath);

  return { dev: stats.dev, ino: stats.ino };
}

function interleaveAfterRealRename(
  binding: NativeBinding,
  target: RenameTarget,
  beforeRename: (quarantineName: string) => void,
  afterRename: (quarantineName: string) => void,
) {
  const original = binding.renameNoReplace;
  const quarantineNames: string[] = [];
  let interleaved = false;

  const replacement = (...args: NativePathArgs): void => {
    const [, sourceName, , targetName] = args;

    const matches =
      !interleaved &&
      (target.enabled?.() ?? true) &&
      sourceName === target.source &&
      targetName.startsWith(target.prefix) &&
      targetName.endsWith(target.suffix);

    if (matches) {
      interleaved = true;
      beforeRename(targetName);
      original(...args);
      quarantineNames.push(targetName);
      afterRename(targetName);
    } else {
      original(...args);
    }
  };

  if (!Reflect.set(binding, 'renameNoReplace', replacement))
    throw new Error('attested fs-safe native binding does not permit scoped interleaving');

  return {
    restore: () => {
      if (!Reflect.set(binding, 'renameNoReplace', original))
        throw new Error('could not restore the attested fs-safe native binding');
    },
    quarantineNames: () => quarantineNames,
  };
}

function checkContention(mode: 'ordinary' | 'guard-release') {
  const ordinary = mode === 'ordinary';
  const tag = ordinary ? 'ordinary lock' : 'release guard';

  const root = mkdtempSync(
    path.join(
      tmpdir(),
      ordinary ? 'vida-reclaim-quarantine-lock-contention-' : 'vida-reclaim-quarantine-guard-contention-',
    ),
  );

  const owner = requireSafeRepositoryAccess(root);
  owner.ensureDirectory('data', tag + ' quarantine contention fixture');
  const contender = requireSafeRepositoryAccess(root);
  const parent = path.join(root, 'data');
  const resource = 'data/' + mode;
  const label = ordinary ? 'ordinary quarantine' : 'release quarantine';
  const lockName = mode + '.lock';
  const lock = path.join(parent, lockName);
  const guard = lock + '.reclaim';
  const source = ordinary ? lockName : lockName + '.reclaim';
  let ownerCalls = 0;
  let peerCalls = 0;
  let owned: ReturnType<typeof diskImage> | undefined;
  let guarded: ReturnType<typeof diskImage> | undefined;
  let passed = false;

  const fault = interleaveAfterRealRename(
    nativeBinding(),
    {
      source,
      prefix: '.' + source + '.',
      suffix: ordinary ? '.reclaimed' : '.released',
      enabled: () => ordinary || ownerCalls === 1,
    },
    () => {
      guarded = diskImage(guard, true);
    },
    (name) => {
      const quarantine = path.join(parent, name);
      const before = diskImage(quarantine, !ordinary);
      expect(() =>
        contender.withExclusiveLock(resource, label + ' peer', () => {
          peerCalls++;

          return 'must remain blocked while owner release is in progress';
        }),
      ).toThrow(SafeRepositoryLockContentionError);
      const original = ordinary ? owned : guarded;

      if (!original || !guarded) throw new Error('Missing lock or guard snapshot during release');
      expect(before).toEqual(original);
      expect(diskImage(quarantine, !ordinary)).toEqual(before);

      if (ordinary) expect(diskImage(guard, true)).toEqual(guarded);
      absent(lock);
    },
  );

  try {
    const result = owner.withExclusiveLock(resource, label + ' owner', () => {
      ownerCalls++;

      if (ordinary) owned = diskImage(lock);

      return 'owner callback result';
    });

    expect(result).toBe('owner callback result');
    expect(ownerCalls).toBe(1);
    expect(peerCalls).toBe(0);
    expect(fault.quarantineNames()).toHaveLength(1);
    const name = fault.quarantineNames()[0];

    if (!name) throw new Error('Missing quarantine during ' + tag + ' release');
    absent(path.join(parent, name), lock, guard);
    let freshCalls = 0;
    const freshLabel = ordinary ? 'ordinary fresh contender' : 'guard release fresh contender';
    expect(
      contender.withExclusiveLock(resource, freshLabel, () => {
        freshCalls++;

        return 'admitted after release';
      }),
    ).toBe('admitted after release');
    expect(freshCalls).toBe(1);
    absent(lock, guard);
    passed = true;
  } finally {
    fault.restore();

    if (passed) rmSync(root, { recursive: true, force: true });
    else console.error('preserved ' + tag + ' quarantine contention fixture root: ' + root);
  }
}

linuxTest('an ordinary lock quarantine during release denies admission as contention, then admits after release', () =>
  checkContention('ordinary'),
);

linuxTest('a release-guard quarantine during release denies admission as contention, then admits after release', () =>
  checkContention('guard-release'),
);
