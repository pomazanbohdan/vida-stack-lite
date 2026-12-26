import { spyOn } from 'bun:test';
import { mkdtemp, rm, open as openFile, type FileHandle } from 'node:fs/promises';
import { readlinkSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { isFunctionValue, isNumberValue, isObjectValue } from '../../src/contracts/predicate-primitives.ts';
import { executeMutationCommand } from '../../tooling/mutation-evidence.ts';

export function child(
  script = 'process.exit(0)',
  limits?: Parameters<typeof executeMutationCommand>[3],
  timeout = 1000,
) {
  return executeMutationCommand([process.execPath, '-e', script], process.cwd(), timeout, limits);
}

export async function inFixture(prefix: string, run: (root: string) => Promise<void>) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'mutation-' + prefix + '-'));

  try {
    await run(root);
  } catch (error) {
    console.error('Retained mutation fixture: ' + root);
    throw error;
  }

  await rm(root, { recursive: true, force: true });
}

function isHandle(
  value: Partial<Pick<FileHandle, 'writeFile' | 'sync' | 'close'>>,
): value is Pick<FileHandle, 'writeFile' | 'sync' | 'close'> {
  return (
    'writeFile' in value &&
    isFunctionValue(value.writeFile) &&
    'sync' in value &&
    isFunctionValue(value.sync) &&
    'close' in value &&
    isFunctionValue(value.close)
  );
}

async function logProbe(root: string) {
  const stdoutFile = path.join(root, 'stdout.log');
  const stderrFile = path.join(root, 'stderr.log');
  const probe = await openFile(path.join(root, 'handle-probe'), 'wx');

  const proto: unknown = Object.getPrototypeOf(probe);
  await probe.close();

  if (!isObjectValue(proto) || proto === null || !isHandle(proto)) throw new Error('Missing log handle methods');
  const handlePath = (handle: typeof probe): string => path.resolve(readlinkSync(`/proc/self/fd/${handle.fd}`));

  const { writeFile, sync, close } = proto;

  return { stdoutFile, stderrFile, proto, handlePath, writeFile, sync, close };
}

export async function failOutput(root: string) {
  const { proto, stdoutFile, stderrFile, handlePath, writeFile, sync, close } = await logProbe(root);
  const attempts: string[] = [];

  const fail = (code: string) => {
    attempts.push(code);
    throw Object.assign(new Error('controlled capture failure'), { code });
  };

  const writeSpy = spyOn(proto, 'writeFile').mockImplementation(async function (
    this: FileHandle,
    ...args: Parameters<typeof writeFile>
  ) {
    if (handlePath(this) === stdoutFile) fail('EWRITE');

    return writeFile.call(this, ...args);
  });

  const syncSpy = spyOn(proto, 'sync').mockImplementation(async function (this: FileHandle) {
    if (handlePath(this) === stdoutFile) fail('ESYNC');

    return sync.call(this);
  });

  const closeSpy = spyOn(proto, 'close').mockImplementation(async function (this: FileHandle) {
    const target = handlePath(this);
    await close.call(this);

    if (target === stdoutFile) fail('ECLOSE');
  });

  try {
    const result = await child("process.stdout.write('captured bytes', () => process.exit(7))", {
      stdoutFile,
      stderrFile,
    });

    return { result, attempts };
  } finally {
    writeSpy.mockRestore();
    syncSpy.mockRestore();
    closeSpy.mockRestore();
  }
}

export async function holdSync(root: string) {
  const { proto, stdoutFile, stderrFile, handlePath, sync, close } = await logProbe(root);
  const started = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  let syncs = 0;
  let closes = 0;
  const owns = (handle: FileHandle) => [stdoutFile, stderrFile].includes(handlePath(handle));

  const syncSpy = spyOn(proto, 'sync').mockImplementation(async function (this: FileHandle) {
    if (owns(this)) {
      if (++syncs === 2) started.resolve();
      await gate.promise;
    }

    return sync.call(this);
  });

  const closeSpy = spyOn(proto, 'close').mockImplementation(async function (this: FileHandle) {
    const ours = owns(this);
    await close.call(this);

    if (ours && ++closes === 2) finished.resolve();
  });

  try {
    const pending = child('process.exit(0)', { stdoutFile, stderrFile });
    await started.promise;
    const result = await pending;
    const held = { syncs, closes };
    gate.resolve();
    await finished.promise;

    return { result, held, closes };
  } finally {
    gate.resolve();

    if (syncs === 2) await finished.promise;
    syncSpy.mockRestore();
    closeSpy.mockRestore();
  }
}

export async function ownedGroup(condition: 'denied' | 'survivor' | 'empty') {
  const options = { ownedProcessGroup: true };

  if (condition === 'empty')
    return { result: await child('process.exit(0)', options), attempts: [], probed: false, surviving: false };
  const original = process.kill.bind(process);
  const attempts: NodeJS.Signals[] = [];
  let surviving = condition === 'survivor';
  let probed = false;

  const kill = spyOn(process, 'kill').mockImplementation((...args: Parameters<typeof process.kill>) => {
    const [pid, signal] = args;

    if (isNumberValue(pid) && pid < 0) {
      if (signal === 0) {
        probed = true;

        if (condition === 'denied') throw Object.assign(new Error('probe denied'), { code: 'EPERM' });

        if (surviving) return true;
        throw Object.assign(new Error('group gone'), { code: 'ESRCH' });
      }

      if (condition === 'survivor' && (signal === 'SIGTERM' || signal === 'SIGKILL')) {
        attempts.push(signal);
        surviving = false;

        return true;
      }
    }

    return original(...args);
  });

  try {
    const script =
      condition === 'denied' ? "process.stdout.write('parent-ready\\n'); process.exit(0)" : 'process.exit(0)';

    const result = await child(script, options);

    return { result, attempts, probed, surviving };
  } finally {
    kill.mockRestore();
  }
}

export async function observeTimers() {
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const originalSet = globalThis.setTimeout;
  const originalClear = globalThis.clearTimeout;

  const set = spyOn(globalThis, 'setTimeout').mockImplementation(
    Object.assign(
      (...args: Parameters<typeof setTimeout>) => {
        const timer = originalSet(...args);
        timers.add(timer);

        return timer;
      },
      { __promisify__: originalSet.__promisify__ },
    ),
  );

  const clear = spyOn(globalThis, 'clearTimeout').mockImplementation((timer) => {
    if (isObjectValue(timer) && timer !== null) {
      if (!('close' in timer) || !(Symbol.dispose in timer)) return;
      timers.delete(timer);
    }

    originalClear.call(globalThis, timer);
  });

  try {
    const result = await child();

    return { result, pending: timers.size };
  } finally {
    set.mockRestore();
    clear.mockRestore();

    for (const timer of timers) originalClear.call(globalThis, timer);
  }
}
