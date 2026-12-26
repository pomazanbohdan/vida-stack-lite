import { afterAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isolated = process.env.VIDA_ISOLATED_TEST_FILE === import.meta.path;
const underStryker = process.env.STRYKER_MUTATOR_WORKER !== undefined;
const linuxTest = test.skipIf(process.platform !== 'linux');

if (process.platform !== 'linux' || (!isolated && !underStryker)) {
  linuxTest(
    'runs lock payload custody cases in an isolated Bun process',
    () => {
      // This child runs the complete isolated pool; its process budget is not a per-test timeout.
      const child = spawnSync(process.execPath, ['test', '--timeout', '5000', fileURLToPath(import.meta.url)], {
        cwd: packageRoot,
        env: { ...process.env, VIDA_ISOLATED_TEST_FILE: import.meta.path },
        encoding: 'utf8',
        timeout: 120_000,
        maxBuffer: 2 * 1024 * 1024,
      });

      if (child.status !== 0) console.error(`${child.stdout ?? ''}\n${child.stderr ?? ''}`);
      expect(child.error).toBeUndefined();
      expect(child.signal).toBeNull();
      expect(child.status).toBe(0);
      expect(`${child.stdout ?? ''}\n${child.stderr ?? ''}`).toContain('BUN_TEST_SUITE_COMPLETE:lock payload custody');
    },
    // Exception: the wrapper observes the entire child pool and its terminal receipt.
    150_000,
  );
} else {
  const {
    actualFs,
    fixture,
    prepareStale,
    prepareGuard,
    cleanup,
    armPostDeleteFsync,
    SafeRepositoryLockContentionError,
    completedRoots,
    expectClosedWithEbadf,
    descriptorIdentity,
    closeOnlyCapturedDescriptor,
  } = await import('./helpers/lock-payload-custody-fs.ts');

  const {
    capture,
    aggregate,
    ordered,
    verifyOwned,
    expectAdmission,
    expectClosed,
    lockBytes,
    expectRemoved,
    expectReadClose,
    verifyRelease,
  } = await import('./helpers/lock-payload-custody-checks.ts');

  const { readFileSync, lstatSync, readlinkSync } = actualFs;
  afterAll(cleanup);
  test.each([
    'failed first payload flush closes its descriptor and retains the exclusive lock without replay',
    'payload fsync and cleanup close failures preserve both errors and retain the owned lock',
  ] as const)('%s', (name) => {
    const closeFails =
      name === 'payload fsync and cleanup close failures preserve both errors and retain the owned lock';

    const { s, root, target, access } = fixture();
    expect(access.provider).toBe('linux-proc-fd');
    s.failPayloadFsync = true;
    s.failPayloadClose = closeFails;
    const label = closeFails ? 'payload and close failure' : 'payload custody failure';
    let calls = 0;

    const error = capture(() =>
      access.withExclusiveLock('owner.lock', label, () => {
        calls++;

        if (!closeFails) throw new Error('callback must not run after payload fsync failure');
      }),
    );

    const fd = s.failedPayloadFd;
    expect(fd).toBeDefined();

    if (fd === undefined) throw new Error('failed payload descriptor was not captured');

    try {
      if (closeFails) {
        const { errors } = aggregate(error);
        expect(errors).toHaveLength(2);
        expect(errors[0]).toBe(s.payloadFailure);
        expect(errors[1]).toBe(s.payloadCloseFailure);
        expect(readlinkSync('/proc/self/fd/' + String(fd))).toBe(target);
      } else {
        expect(error).toBe(s.payloadFailure);
        expectClosedWithEbadf(fd);
      }

      expect(calls).toBe(0);
      expect(s.payloadFsyncCount).toBe(1);
      const bytes = readFileSync(target);
      expect(bytes).toEqual(lockBytes(label));
      const before = lstatSync(target, { bigint: true });
      let replayed = 0;
      expect(() =>
        access.withExclusiveLock('owner.lock', closeFails ? 'after close failure' : 'replay attempt', () => ++replayed),
      ).toThrow();
      expect(replayed).toBe(0);
      expect(readFileSync(target)).toEqual(bytes);
      const after = lstatSync(target, { bigint: true });
      expect(after.dev).toBe(before.dev);
      expect(after.ino).toBe(before.ino);
    } finally {
      if (closeFails) closeOnlyCapturedDescriptor(fd, target);
    }

    completedRoots.add(root);
  });
  linuxTest('successful public lock acquisition fsyncs the sidecar once, calls once, then releases it', () => {
    const { s, root, target, access } = fixture();
    expect(access.provider).toBe('linux-proc-fd');
    let calls = 0;
    expect(access.withExclusiveLock('owner.lock', 'successful payload', () => ++calls)).toBe(1);
    expect(calls).toBe(1);
    expect(s.payloadFsyncCount).toBe(1);
    expect(actualFs.existsSync(target)).toBe(false);
    completedRoots.add(root);
  });
  test.each([
    'admission guard cleanup failure retains the published lock without entering the callback',
    'admission failure remains primary when parent descriptor close also fails',
  ] as const)('%s', (name) => {
    const parentFails = name === 'admission failure remains primary when parent descriptor close also fails';
    const obs = fixture();
    const { s, root, access, guardPath } = obs;
    expect(access.provider).toBe('linux-proc-fd');
    const failure = armPostDeleteFsync(root, '.' + path.basename(guardPath) + '.', '.released');
    const label = parentFails ? 'admission plus parent close failure' : 'admission guard cleanup failure';
    s.failOwnedParentClose = parentFails;
    let calls = 0;

    const error = capture(() =>
      access.withExclusiveLock('owner.lock', label, () => {
        calls++;

        return parentFails ? undefined : 'must not enter after admission cleanup failure';
      }),
    );

    if (parentFails) ordered(error, failure, s.ownedParentCloseFailure);
    else expect(error).toBe(failure);
    expect(calls).toBe(0);
    expectAdmission(obs, label, parentFails);
    completedRoots.add(root);
  });
  linuxTest('CAS admission and parent close failures preserve the primary error and retained lock', () => {
    const obs = fixture();
    const { root, access, s } = obs;
    expect(access.provider).toBe('linux-proc-fd');
    s.payloadLockPath = undefined;

    const cas: import('./helpers/lock-payload-custody-fs.ts').CasAdmissionObservation = {
      failure: Object.assign(new Error('injected CAS admission guard cleanup failure'), { code: 'EIO' }),
      creates: 0,
      cleanupFsyncAfterLock: false,
      parentCloseArmed: false,
    };

    s.activeCasAdmission = cas;
    const error = capture(() => access.fileExists('missing-target.txt', 'CAS admission plus parent close failure'));
    expect(cas.creates).toBe(1);
    expect(cas.cleanupFsyncAfterLock).toBe(true);
    ordered(error, cas.failure, s.ownedParentCloseFailure);
    expect(cas.parentCloseArmed).toBe(true);
    expect(cas.lockPath).toBeDefined();
    expect(cas.guardPath).toBeDefined();

    if (!cas.lockPath || !cas.guardPath || cas.parentFd === undefined)
      throw new Error('CAS admission syscall identities were not captured');
    expectAdmission(obs, 'CAS admission plus parent close failure', true, cas.lockPath, cas.guardPath);
    s.activeCasAdmission = undefined;
    completedRoots.add(root);
  });
  linuxTest('a nested contender does not create a reclaim guard for the current owner lock', () => {
    const { root, s, access, target } = fixture();
    expect(access.provider).toBe('linux-proc-fd');
    s.watchedReclaimGuardPath = target + '.reclaim';
    s.watchedReclaimGuardMkdirAttempts = 0;
    let ownerCalls = 0;
    let contenderCalls = 0;
    let contenderError: unknown;

    expect(
      access.withExclusiveLock('owner.lock', 'young owned lock', () => {
        ownerCalls += 1;
        const before = actualFs.lstatSync(target, { bigint: true });
        expect(before.isFile()).toBe(true);
        expect(Date.now() - Number(before.mtimeMs) < 30_000).toBe(true);
        expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({
          schema: 'SafeRepositoryAccessLock/v1',
          owner_pid: process.pid,
          label: 'young owned lock',
        });

        s.watchReclaimGuardMkdir = true;

        try {
          access.withExclusiveLock('owner.lock', 'nested contender', () => {
            contenderCalls += 1;
          });
        } catch (error) {
          contenderError = error;
        } finally {
          s.watchReclaimGuardMkdir = false;
        }

        expect(contenderError).toBeInstanceOf(SafeRepositoryLockContentionError);
        expect(contenderCalls).toBe(0);
        expect(s.watchedReclaimGuardMkdirAttempts).toBe(0);
        const after = actualFs.lstatSync(target, { bigint: true });
        expect(after.dev).toBe(before.dev);
        expect(after.ino).toBe(before.ino);

        return 'owner released';
      }),
    ).toBe('owner released');

    expect(ownerCalls).toBe(1);
    expect(actualFs.existsSync(target)).toBe(false);
    expect(access.withExclusiveLock('owner.lock', 'fresh admission', () => 'admitted')).toBe('admitted');
    expect(actualFs.existsSync(target)).toBe(false);
    completedRoots.add(root);
  });

  linuxTest('fresh, malformed, and nonempty reclaim guards stay in place without namespace mutation', () => {
    const cases = [
      { owner: 'live', aged: false, extraEntry: false },
      { owner: 'live', aged: true, extraEntry: false },
      { owner: 'dead', aged: false, extraEntry: false },
      { owner: 'malformed', aged: true, extraEntry: false },
      { owner: 'dead', aged: true, extraEntry: true },
    ];

    for (const entry of cases) {
      const { root, access, guardPath } = fixture();
      expect(access.provider).toBe('linux-proc-fd');

      const { guardBefore, parentBefore, ownerBytes, ownerPath } = prepareGuard(root, guardPath, entry);
      let callbackCalls = 0;
      expect(() =>
        access.withExclusiveLock('owner.lock', 'ineligible reclaim guard', () => {
          callbackCalls += 1;
        }),
      ).toThrow(SafeRepositoryLockContentionError);

      const guardAfter = lstatSync(guardPath, { bigint: true });
      const parentAfter = actualFs.statSync(root, { bigint: true });
      expect(callbackCalls).toBe(0);
      expect(guardAfter.dev).toBe(guardBefore.dev);
      expect(guardAfter.ino).toBe(guardBefore.ino);
      expect(parentAfter.mtimeNs).toBe(parentBefore.mtimeNs);
      expect(actualFs.readFileSync(ownerPath, 'utf8')).toBe(ownerBytes);
      expect(actualFs.readdirSync(root)).toEqual([path.basename(guardPath)]);
      expect(actualFs.readdirSync(guardPath).sort()).toEqual(
        entry.extraEntry ? ['owner.json', 'retain.txt'] : ['owner.json'],
      );
      completedRoots.add(root);
    }
  });

  linuxTest('sync release flush failure preserves the lock and closes both owned descriptors', () =>
    verifyRelease('sync', 'sync release flush failure', false),
  );
  linuxTest('sync release failure aggregates its exact error with the callback error', () =>
    verifyRelease('sync', 'sync callback and release failure', true),
  );
  linuxTest('async release flush failure waits for callback settlement and closes both owned descriptors', () =>
    verifyRelease('async', 'async release flush failure', false),
  );
  linuxTest('async callback release and both close failures preserve all causes in order', () =>
    verifyRelease('async', 'async callback release and close failures', true),
  );
  linuxTest('release removal and current lock descriptor close failures preserve both errors', () => {
    const obs = fixture();
    const { s, access, target, root } = obs;
    expect(access.provider).toBe('linux-proc-fd');
    const removalError = armPostDeleteFsync(root, '.' + path.basename(target) + '.', '.reclaimed');
    let calls = 0;

    const error = capture(() =>
      access.withExclusiveLock('owner.lock', 'release removal plus current fd close failure', () => {
        calls++;
        s.releaseCallbackSettled = true;
        s.failPayloadClose = true;

        return 'operation completed once';
      }),
    );

    ordered(error, removalError, s.payloadCloseFailure);
    expect(calls).toBe(1);
    expect(s.postDeleteFsyncCount).toBe(1);
    expectReadClose(obs, true);
    completedRoots.add(root);
  });
  test.each([
    { label: 'ENOENT', failure: Object.assign(new Error('release read close ENOENT'), { code: 'ENOENT' }) },
    { label: 'undefined', failure: undefined },
  ])('release read descriptor close preserves $label as a failure', ({ failure }) => {
    const obs = fixture();
    const { s, access, root } = obs;
    let calls = 0;

    const error = capture(() =>
      access.withExclusiveLock('owner.lock', 'release read close failure', () => {
        calls++;
        s.releaseCallbackSettled = true;
        s.payloadCloseValue = failure;
        s.failPayloadClose = true;
      }),
    );

    expect(error).toBe(failure);
    expect(calls).toBe(1);
    expectReadClose(obs, false);
    completedRoots.add(root);
  });
  linuxTest('release cleanup preserves a thrown undefined after removal and closes its descriptors', () => {
    const obs = fixture();
    const { s, access, root, target } = obs;
    let calls = 0;

    const error = capture(() =>
      access.withExclusiveLock('owner.lock', 'release cleanup undefined', () => {
        calls++;
        armPostDeleteFsync(root, '.' + path.basename(target) + '.', '.reclaimed');
        s.postDeleteFsyncFailure = undefined;
      }),
    );

    expect(error).toBeUndefined();
    expect(calls).toBe(1);
    expect(s.postDeleteFsyncCount).toBe(1);
    expectRemoved(obs);
    expectClosed(obs);
    completedRoots.add(root);
  });
  test.each([
    'stale reclaim-guard post-delete fsync preserves its EIO without reporting failed restoration',
    'stale lock post-delete fsync preserves its EIO and leaves the removed lock absent',
  ] as const)('%s', (name) => {
    const { s, root, access, target, guardPath } = fixture();

    const guard =
      name === 'stale reclaim-guard post-delete fsync preserves its EIO without reporting failed restoration';

    const stale = prepareStale(guard, guardPath, target);
    const label = guard ? 'post-delete stale guard fsync' : 'post-delete stale lock fsync';
    const failure = armPostDeleteFsync(root, '.' + path.basename(stale) + '.', '.reclaimed');
    let calls = 0;

    const observedError = capture(() =>
      access.withExclusiveLock('owner.lock', label, () => {
        calls++;

        return 'must not acquire';
      }),
    );

    expect(observedError).toBe(failure);
    expect(observedError).toMatchObject({ code: 'EIO' });
    expect(observedError).not.toHaveProperty('name', 'SafeRepositoryLockRestoreError');
    expect(s.postDeleteFsyncCount).toBe(1);
    expect(calls).toBe(0);
    expect(actualFs.existsSync(stale)).toBe(false);
    expect(actualFs.readdirSync(root)).toEqual([]);
    completedRoots.add(root);
  });

  linuxTest('release-guard post-delete fsync preserves EIO after one successful callback', () => {
    const obs = fixture();
    const { s, root, access, guardPath } = obs;
    let failure: Error | undefined;
    let callbackCalls = 0;
    let result: unknown;

    const observedError = capture(() => {
      result = access.withExclusiveLock('owner.lock', 'post-delete release guard fsync', () => {
        callbackCalls += 1;
        failure = armPostDeleteFsync(root, '.' + path.basename(guardPath) + '.', '.released');

        return 'callback result is withheld by failed durability confirmation';
      });
    });

    expect(failure).toBeDefined();
    expect(observedError).toBe(failure);
    expect(observedError).toMatchObject({ code: 'EIO' });
    expect(observedError).not.toHaveProperty('name', 'SafeRepositoryLockRestoreError');
    expect(s.postDeleteFsyncCount).toBe(1);
    expect(callbackCalls).toBe(1);
    expect(result).toBeUndefined();
    expectRemoved(obs);
    expect(actualFs.readdirSync(root)).toEqual([]);
    completedRoots.add(root);
  });

  linuxTest('sync and async callback throw undefined remains a thrown outcome', async () => {
    for (const mode of ['sync', 'async'] as const) {
      const obs = fixture();
      const { access, target } = obs;
      let calls = 0;
      let didThrow = false;
      let observedError: unknown;

      try {
        if (mode === 'sync') {
          access.withExclusiveLock('owner.lock', 'sync undefined callback', () => {
            calls += 1;
            throw undefined;
          });
        } else {
          await access.withExclusiveLockAsync('owner.lock', 'async undefined callback', async () => {
            calls += 1;
            await Promise.resolve();
            throw undefined;
          });
        }
      } catch (error) {
        didThrow = true;
        observedError = error;
      }

      expect(didThrow).toBe(true);
      expect(observedError).toBeUndefined();
      expect(calls).toBe(1);
      verifyOwned(obs, () => {
        expectClosed(obs);
        expect(actualFs.existsSync(target)).toBe(false);
      });
    }
  });
  test.each([
    'lock close EIO preserves its identity and still attempts parent close',
    'parent close EIO preserves its identity after lock close',
    'cleanup throw undefined remains a thrown outcome and parent close still runs',
  ] as const)('%s', (name) => {
    const parent = name === 'parent close EIO preserves its identity after lock close';
    const missing = name === 'cleanup throw undefined remains a thrown outcome and parent close still runs';
    const label = parent ? 'parent close EIO' : missing ? 'undefined close failure' : 'lock close EIO';
    const obs = fixture();
    const { root, s, access, target } = obs;
    let calls = 0;

    const error = capture(() =>
      access.withExclusiveLock('owner.lock', label, () => {
        calls++;

        if (missing) s.ownedLockCloseValue = undefined;
        s.failOwnedLockClose = !parent;
        s.failOwnedParentClose = parent;
      }),
    );

    verifyOwned(obs, (lockFd, parentFd) => {
      expect(calls).toBe(1);

      if (parent) {
        expect(error).toBe(s.ownedParentCloseFailure);
        expectClosedWithEbadf(lockFd);
        expect(readlinkSync('/proc/self/fd/' + String(parentFd))).toBe(root);
      } else {
        if (missing) expect(error).toBeUndefined();
        else expect(error).toBe(s.ownedLockCloseFailure);
        expect(s.ownedDescriptorIdentities.get(lockFd)).toEqual(descriptorIdentity(lockFd));
        expectClosedWithEbadf(parentFd);
      }

      expect(actualFs.existsSync(target)).toBe(false);
    });
  });
}
