import { expect, spyOn, test } from 'bun:test';
import { mkdtemp, open, readFile, rm, type FileHandle } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { executeMutationCommand } from '../tooling/mutation-evidence.ts';

test('keeps a drained capture complete when syncing the capture files is slow', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'mutation-output-slow-sync-'));
  const probe = await open(path.join(root, 'handle-probe'), 'wx');
  // SAFETY: the prototype of an open FileHandle is the object that defines every FileHandle method.
  const prototype = Object.getPrototypeOf(probe) as FileHandle;
  await probe.close();

  // Longer than the 500 ms drain window, shorter than the local I/O allowance.
  const syncSpy = spyOn(prototype, 'sync').mockImplementation(() => Bun.sleep(800));

  try {
    const stdoutFile = path.join(root, 'stdout.log');
    const stderrFile = path.join(root, 'stderr.log');

    const result = await executeMutationCommand(
      [process.execPath, '-e', "process.stdout.write('kept')"],
      process.cwd(),
      3_000,
      { stdoutFile, stderrFile },
    );

    expect(syncSpy).toHaveBeenCalled();
    expect(await readFile(stdoutFile, 'utf8')).toBe('kept');
    expect(await readFile(stderrFile, 'utf8')).toBe('');
    expect(result.spawnError).toBeNull();
    expect(result.output_capture).toMatchObject({ complete: true, stdout: { bytes: 4, retained_bytes: 4 } });
  } finally {
    syncSpy.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});
