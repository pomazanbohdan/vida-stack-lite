import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import { expect, spyOn } from 'bun:test';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withRepository, interceptTargetRead } from './safe-read-buffer-fixture.ts';
import { runBoundedSubprocess, subprocessFailure } from './bounded-subprocess.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.js';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';

const repositoryRoot = path.resolve(import.meta.dir, '../../../..');
const childFile = fileURLToPath(new URL('./verified-package-capture-child.ts', import.meta.url));

export async function withCapture(run: (root: string) => void | Promise<void>): Promise<void> {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'vida-package-capture-'));
  const retainedRoot = root + '-retained';
  let observedSuccess = false;

  try {
    assertCaptureAvailable(root);
    await run(root);
    observedSuccess = true;
  } finally {
    if (observedSuccess) {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(retainedRoot, { recursive: true, force: true });
    } else {
      process.stderr.write('Retained failed or uncertain package-capture fixture: ' + root + '\n');

      if (fs.existsSync(retainedRoot))
        process.stderr.write('Retained original package-capture root: ' + retainedRoot + '\n');
    }
  }
}

export function capture(root: string, target: string, limit?: number): Buffer {
  const access = requireSafeRepositoryAccess(root);

  if (!access.readVerifiedCaptureBytes) throw new Error('Linux verified capture capability is absent');

  return access.readVerifiedCaptureBytes(target, 'package capture candidate', limit);
}

function assertCaptureAvailable(root: string): void {
  const access = requireSafeRepositoryAccess(root);
  expect(access.readVerifiedCaptureBytes).toBeTypeOf('function');
}

export function expectRejectedWith(root: string, target: string, fragment: string, limit?: number): void {
  expect(() => capture(root, target, limit)).toThrow(fragment);
}

export async function raceCapture(root: string, race: 'rename' | 'inplace' | 'ancestor' | 'root') {
  const child = await runBoundedSubprocess(process.execPath, ['--no-env-file', '--no-install', childFile, root, race], {
    cwd: repositoryRoot,
    timeoutMs: 5000,
    stdoutLimitBytes: 8192,
    stderrLimitBytes: 8192,
  });

  expect(child.closeObserved).toBe(true);
  expect(child.timedOut).toBe(false);
  expect(child.exitCode, subprocessFailure('verified capture ' + race + ' race child', child)).toBe(0);
  const value: unknown = JSON.parse(child.stdout.toString('utf8'));

  if (!isRecord(value)) throw new Error('Verified capture child result must be an object.');

  return {
    schema: value.schema,
    race: value.race,
    denied: value.denied,
    mutation_applied: value.mutation_applied,
    denial_message: value.denial_message,
  };
}

function identity(file: string) {
  const { dev, ino, mode } = fs.lstatSync(file, { bigint: true });

  return { dev, ino, mode };
}

export function checkFence(kind: 'writer' | 'backup' | 'guard' | 'quarantine', reason: string) {
  return withCapture((root) => {
    const source = path.join(root, 'source.ts');
    fs.writeFileSync(source, 'protected');
    const lock = path.join(root, '.source.ts.cas.lock');

    function check(owner: string) {
      const bytes = fs.readFileSync(owner);
      const before = identity(owner);
      const entries = fs.readdirSync(root).sort();
      expectRejectedWith(root, 'source.ts', reason);
      expect(fs.readFileSync(owner)).toEqual(bytes);
      expect(identity(owner)).toEqual(before);
      expect(fs.readFileSync(source, 'utf8')).toBe('protected');
      expect(fs.readdirSync(root).sort()).toEqual(entries);
    }

    if (kind === 'writer') {
      requireSafeRepositoryAccess(root).withExclusiveLock('.source.ts.cas', 'candidate writer fence', () =>
        check(lock),
      );
      expect(fs.existsSync(lock)).toBe(false);
    } else if (kind === 'guard') {
      const guard = lock + '.reclaim';
      fs.mkdirSync(guard);
      const owner = path.join(guard, 'owner.json');
      fs.writeFileSync(owner, '{"schema":"retained candidate owner"}');
      const before = identity(guard);
      check(owner);
      expect(identity(guard)).toEqual(before);
      expect(fs.readdirSync(root).sort()).toEqual(['.source.ts.cas.lock.reclaim', 'source.ts']);
    } else {
      const file =
        kind === 'backup'
          ? path.join(root, '.source.ts.' + randomUUID() + '.cas-old')
          : path.join(root, '..source.ts.cas.lock.' + randomUUID() + '.reclaimed');

      fs.writeFileSync(file, kind === 'backup' ? 'unresolved private bytes' : 'retained lock quarantine bytes');
      check(file);
      expect(fs.readdirSync(root).sort()).toEqual([path.basename(file), 'source.ts'].sort());

      if (kind === 'quarantine') {
        const backup = path.join(root, '.source.ts.' + randomUUID() + '.cas-old');
        fs.writeFileSync(backup, 'pending recovery');
        check(file);
        expect(fs.readFileSync(backup, 'utf8')).toBe('pending recovery');
      }
    }
  });
}

export function checkLateBackup() {
  withRepository((root, track) => {
    const name = 'x'.repeat(154);
    const target = path.join(root, name);
    const stem = 'vida-cas-' + createHash('sha256').update(name).digest('hex');
    const backup = path.join(root, '.' + stem + '.' + randomUUID() + '.cas-old-hashed');
    fs.writeFileSync(target, 'original');
    const listings = spyOn(fs, 'readdirSync');
    track(listings);
    track(
      interceptTargetRead(target, (read) => {
        const count = read();

        if (count) fs.writeFileSync(backup, 'retained');

        return count;
      }),
    );
    expectRejectedWith(root, name, 'unresolved private backup');
    expect(listings.mock.calls.filter(([file]) => /^\/proc\/self\/fd\/\d+\/\.$/u.test(String(file)))).toHaveLength(2);
    expect(fs.readFileSync(backup, 'utf8')).toBe('retained');
    expect(fs.readFileSync(target, 'utf8')).toBe('original');
  });
}
