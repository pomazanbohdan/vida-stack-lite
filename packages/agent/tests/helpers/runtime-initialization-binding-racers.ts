import { expect, mock } from 'bun:test';
import { execFile, type ChildProcess } from 'node:child_process';
import type { Writable } from 'node:stream';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { loadFreshRuntimeInitializationModule } from './fresh-runtime-initialization.ts';
import { expectAsyncReturned } from './expect-rejection.ts';
import type { Binding } from './runtime-initialization-binding-fixture.ts';

export type Racer = {
  child: ChildProcess;
  stdin: Writable | null;
  ready: Promise<void>;
  receiptLockAttempt: Promise<void>;
  done: Promise<string>;
};

export async function drain(racers: Racer[]) {
  for (const racer of racers)
    if (racer.child.exitCode === null && racer.child.signalCode === null) racer.child.kill('SIGKILL');
  const racerOutcomes = await Promise.allSettled(racers.map((racer) => racer.done));

  for (let index = 0; index < racers.length; index += 1) {
    const racer = racers[index]!;
    const outcome = racerOutcomes[index]!;
    console.error('INIT_RACER_DRAIN', {
      index,
      outcome: outcome.status,
      exitCode: racer.child.exitCode,
      signalCode: racer.child.signalCode,
    });
  }
}

export async function launch({ root, receipt, receiptPath }: Binding, racers: Racer[]) {
  const hostModule = new URL('../../src/host-state.ts', import.meta.url).href;
  const admissionModule = new URL('../../src/config/storage-read-admission.ts', import.meta.url).href;
  const safeModule = new URL('../../src/config/safe-repository-access.ts', import.meta.url).href;
  const initModule = new URL('../../src/runtime-initialization.ts', import.meta.url).href;
  const receiptRelative = path.relative(root, receiptPath).replaceAll('\\', '/');

  const program = `
  import { mock } from 'bun:test';
  import path from 'node:path';
  const mark = (stage) => console.error('INIT_RACER_' + stage, process.hrtime.bigint().toString());
  mark('START');
  let receiptLockMarkerSent = false;
  const safeModule = ${JSON.stringify(safeModule)};
  const originalSafe = Object.freeze({ ...await import(safeModule) });
  await mock.module(safeModule, () => ({
    ...originalSafe,
    requireSafeRepositoryAccess: (requestedRoot) => {
      const access = originalSafe.requireSafeRepositoryAccess(requestedRoot);
      if (path.resolve(requestedRoot) !== ${JSON.stringify(root)}) return access;
      return {
        ...access,
        withExclusiveLockAsync: async (target, label, operation) => {
          const pending = access.withExclusiveLockAsync(target, label, operation);
          if (target.split(path.sep).join('/') === ${JSON.stringify(receiptRelative)} && !receiptLockMarkerSent) {
            receiptLockMarkerSent = true;
            process.stdout.write('RECEIPT_LOCK_ATTEMPT\\n');
          }
          return pending;
        },
      };
    },
  }));
  const { HostStateStore, openHostStateDatabase } = await import(${JSON.stringify(hostModule)});
  mark('HOST_IMPORT_DONE');
  const { closeWorkspaceDatabaseWithAdmission } = await import(${JSON.stringify(admissionModule)});
  mark('ADMISSION_IMPORT_DONE');
  const { bindRuntimeInitialization } = await import(${JSON.stringify(initModule)});
  mark('INIT_IMPORT_DONE');
  mark('DB_OPEN_START');
  const db = openHostStateDatabase(${JSON.stringify(root)}, '.agent/host.sqlite', ${JSON.stringify(receipt.workspace_id)});
  mark('DB_OPEN_DONE');
  try {
    const store = new HostStateStore(db, ${JSON.stringify(receipt.workspace_id)});
    mark('READY');
    console.log('READY');
    await new Promise(resolve => process.stdin.once('data', resolve));
    mark('BIND_START');
    console.log(JSON.stringify(await bindRuntimeInitialization(${JSON.stringify(root)}, store)));
    mark('BIND_DONE');
  } finally { closeWorkspaceDatabaseWithAdmission(db); }
`;

  for (let index = 0; index < 2; index += 1) {
    const { promise: done, resolve: resolveDone, reject: rejectDone } = Promise.withResolvers<string>();
    const { promise: ready, resolve: resolveReady, reject: rejectReady } = Promise.withResolvers<void>();

    const {
      promise: receiptLockAttempt,
      resolve: resolveReceiptLockAttempt,
      reject: rejectReceiptLockAttempt,
    } = Promise.withResolvers<void>();

    void ready.catch(() => {
      /* guard against an unhandled rejection if the test aborts before awaiting readiness */ return undefined;
    });
    void receiptLockAttempt.catch(() => {
      /* guard against an unhandled rejection if the test aborts before awaiting the lock attempt */ return undefined;
    });

    const child = execFile(
      process.execPath,
      ['-e', program],
      { cwd: tmpdir(), timeout: 15000, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          rejectDone(
            new Error(`Initialization racer failed: ${error.message}\n${stdout}\n${stderr}`, { cause: error }),
          );

          return;
        }

        if (stderr.length > 0) console.error(stderr);
        resolveDone(stdout);
      },
    );

    const racer: Racer = { child, stdin: child.stdin, ready, receiptLockAttempt, done };
    racers.push(racer);
    done.then(() => rejectReady(new Error('race process exited before release')), rejectReady);
    done.then(
      () => rejectReceiptLockAttempt(new Error('race process exited before its receipt lock attempt')),
      rejectReceiptLockAttempt,
    );

    if (!child.stdout || !child.stdin) {
      const error = new Error('Initialization racer pipes are unavailable');
      rejectReady(error);
      throw error;
    }

    let output = '';
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();

      if (output.includes('RECEIPT_LOCK_ATTEMPT\n')) resolveReceiptLockAttempt();

      if (output.includes('READY\n')) resolveReady();
    });
    await racer.ready;
  }
}

export async function race({ root, receipt, receiptPath, store }: Binding, racers: Racer[]) {
  const { promise: released, resolve: release } = Promise.withResolvers<void>();
  const { promise: locked, resolve: markLocked } = Promise.withResolvers<void>();
  const access = requireSafeRepositoryAccess(root);
  const safeModuleUrl = new URL('../../src/config/safe-repository-access.ts', import.meta.url).href;
  const originalSafeExports = Object.freeze({ ...(await import('../../src/config/safe-repository-access.ts')) });
  const receiptRelative = path.relative(root, receiptPath).replaceAll('\\', '/');
  let parentReceiptLockAttempts = 0;

  const { promise: parentReceiptLockAttempt, resolve: resolveParentReceiptLockAttempt } = Promise.withResolvers<void>();

  const lock = access.withExclusiveLockAsync(
    path.relative(root, receiptPath),
    'initialization concurrency fixture',
    async () => {
      markLocked();
      await released;
    },
  );

  let observedBinding: Promise<unknown> | undefined;
  let binding: Promise<unknown> | undefined;
  let failure: { error: unknown } | undefined;
  let drainErrors: unknown[] = [];

  try {
    await expectAsyncReturned(() =>
      Promise.race([
        locked,
        lock.then(() => {
          throw new Error('Receipt lock finished before its release handshake.');
        }),
      ]),
    );
    const receiptBytes = readFileSync(receiptPath);
    await mock.module(safeModuleUrl, () => ({
      ...originalSafeExports,
      requireSafeRepositoryAccess: (requestedRoot: string) => {
        const originalAccess = originalSafeExports.requireSafeRepositoryAccess(requestedRoot);

        if (path.resolve(requestedRoot) !== path.resolve(root)) return originalAccess;

        return {
          ...originalAccess,
          withExclusiveLockAsync: async <T>(target: string, label: string, operation: () => Promise<T>) => {
            const pending = originalAccess.withExclusiveLockAsync(target, label, operation);

            if (target.split(path.sep).join('/') === receiptRelative) {
              parentReceiptLockAttempts += 1;
              resolveParentReceiptLockAttempt();
            }

            return pending;
          },
        };
      },
    }));

    const isolated = await loadFreshRuntimeInitializationModule();

    for (const racer of racers) {
      if (!racer.stdin) throw new Error('Initialization racer stdin is unavailable');
      racer.stdin.end('go\n');
    }

    binding = isolated.bindRuntimeInitialization(root, store);

    const bindingObservation = binding.then(
      () => 'settled',
      () => 'settled',
    );

    observedBinding = bindingObservation;
    await expectAsyncReturned(() =>
      Promise.race([
        parentReceiptLockAttempt,
        bindingObservation.then(() => {
          throw new Error('Parent binding settled before entering the real receipt lock.');
        }),
      ]),
    );
    expect(
      await Promise.race([
        observedBinding,
        new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 25)),
      ]),
    ).toBe('pending');
    expect(readFileSync(receiptPath)).toEqual(receiptBytes);
    await expectAsyncReturned(() => Promise.all(racers.map((racer) => racer.receiptLockAttempt)));
    expect(parentReceiptLockAttempts).toBeGreaterThanOrEqual(1);
    expect(readFileSync(receiptPath)).toEqual(receiptBytes);
  } catch (error) {
    failure = { error };
  } finally {
    release();
    const drained = await Promise.allSettled([lock, ...(observedBinding ? [observedBinding] : [])]);

    for (const outcome of drained) if (outcome.status === 'rejected') drainErrors.push(outcome.reason);

    try {
      await mock.module(safeModuleUrl, () => originalSafeExports);
    } catch (error) {
      drainErrors.push(error);
    }
  }

  if (drainErrors.length)
    throw new AggregateError(
      [...(failure ? [failure.error] : []), ...drainErrors],
      'Initialization concurrency fixture did not settle cleanly',
      failure ? { cause: failure.error } : undefined,
    );

  if (failure) throw failure.error;
  expect(await expectAsyncReturned(() => binding!)).toEqual({ ...receipt, workspace_binding_status: 'bound' });
  const outputs = await expectAsyncReturned(() => Promise.all(racers.map((racer) => racer.done)));

  for (const output of outputs) {
    expect(output.match(/RECEIPT_LOCK_ATTEMPT\n/g)).toHaveLength(1);
    expect(JSON.parse(output.trim().split('\n').at(-1)!)).toEqual({
      ...receipt,
      workspace_binding_status: 'bound',
    });
  }

  expect(JSON.parse(readFileSync(receiptPath, 'utf8'))).toEqual({ ...receipt, workspace_binding_status: 'bound' });
}
