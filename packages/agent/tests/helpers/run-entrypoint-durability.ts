import { expect, spyOn } from 'bun:test';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { writeDurable } from '../../bin/run.ts';
import { isNumberValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';

const checkDurablePublication = () => {
  const originalFs = { ...fs };
  const root = originalFs.mkdtempSync(path.join(tmpdir(), 'vida-durable-fault-'));
  let assertionsPassed = false;

  try {
    const target = path.join(root, 'occupied');
    originalFs.mkdirSync(target);
    expect(() => writeDurable(target, { schema: 'FixtureController/v1' })).toThrow();
    expect(originalFs.readdirSync(root)).toEqual(['occupied']);
    expect(originalFs.readdirSync(target)).toEqual([]);

    for (const cleanupCode of ['EIO', 'ENOENT'] as const) {
      const faultTarget = path.join(root, `fault-${cleanupCode}.json`);
      const bodyError = Object.assign(new Error('injected controller fsync failure'), { code: 'EIO' });

      const cleanupError = Object.assign(new Error(`injected pending unlink ${cleanupCode}`), {
        code: cleanupCode,
      });

      const events: string[] = [];
      let pendingPath: string | undefined;
      let ownedFd: number | undefined;

      {
        using _openSyncSpy = spyOn(fs, 'openSync').mockImplementation((...args) => {
          const file = args[0];
          const fd = originalFs.openSync(...args);

          if (isStringValue(file) && file.startsWith(`${faultTarget}.pending-`)) {
            pendingPath = file;
            ownedFd = fd;
            events.push('open');
          }

          return fd;
        });

        using _writeFileSyncSpy = spyOn(fs, 'writeFileSync').mockImplementation((...args) => {
          if (isNumberValue(args[0]) && args[0] === ownedFd) events.push('write');

          return originalFs.writeFileSync(...args);
        });

        using _fsyncSyncSpy = spyOn(fs, 'fsyncSync').mockImplementation((fd) => {
          if (fd === ownedFd) {
            events.push('fsync');
            throw bodyError;
          }

          return originalFs.fsyncSync(fd);
        });

        using _closeSyncSpy = spyOn(fs, 'closeSync').mockImplementation((fd) => {
          if (fd === ownedFd) events.push('close');

          return originalFs.closeSync(fd);
        });

        using _unlinkSyncSpy = spyOn(fs, 'unlinkSync').mockImplementation((file) => {
          if (file === pendingPath) {
            events.push('unlink');

            if (cleanupCode === 'ENOENT') originalFs.unlinkSync(file);
            throw cleanupError;
          }

          return originalFs.unlinkSync(file);
        });

        let outcome: unknown;

        try {
          writeDurable(faultTarget, { schema: 'FixtureController/v1' });
        } catch (error) {
          outcome = error;
        }

        expect(events).toEqual(['open', 'write', 'fsync', 'close', 'unlink']);
        expect(pendingPath).toBeDefined();

        if (!pendingPath) throw new Error('durable writer did not expose its owned pending path');

        if (cleanupCode === 'ENOENT') expect(originalFs.existsSync(pendingPath)).toBe(false);
        else {
          expect(originalFs.existsSync(pendingPath)).toBe(true);
          expect(originalFs.readFileSync(pendingPath)).toEqual(
            Buffer.from('{\n  "schema": "FixtureController/v1"\n}\n'),
          );
        }

        if (cleanupCode === 'EIO') {
          expect(outcome).toBeInstanceOf(AggregateError);

          if (!(outcome instanceof AggregateError)) throw Error('cleanup outcome is not an AggregateError');
          expect(outcome.errors).toEqual([bodyError, cleanupError]);
        } else expect(outcome).toBe(bodyError);
      }

      if (pendingPath && originalFs.existsSync(pendingPath)) originalFs.unlinkSync(pendingPath);
    }

    const afterimageTarget = path.join(root, 'fault-afterimage.json');
    const expectedBytes = Buffer.from('{\n  "schema": "FixtureController/v1"\n}\n');
    const corruptedBytes = Buffer.from('changed after publication\n');
    const events: string[] = [];
    let publishedBytes: Buffer | undefined;
    let outcome: unknown;

    {
      using _renameSyncSpy = spyOn(fs, 'renameSync').mockImplementation((...args) => {
        const destination = args[1];
        originalFs.renameSync(...args);

        if (isStringValue(destination) && destination === afterimageTarget) {
          events.push('rename');
          publishedBytes = originalFs.readFileSync(afterimageTarget);
          originalFs.writeFileSync(afterimageTarget, corruptedBytes);
          events.push('corrupt-afterimage');
        }
      });

      try {
        writeDurable(afterimageTarget, { schema: 'FixtureController/v1' });
      } catch (error) {
        outcome = error;
      }
    }

    expect(events).toEqual(['rename', 'corrupt-afterimage']);
    expect(publishedBytes).toEqual(expectedBytes);
    expect(outcome).toMatchObject({
      code: 'GAP-VIDA-RUN-CUTOFF-001',
      message: 'Cutoff witness publication failed.',
    });
    expect(originalFs.readFileSync(afterimageTarget)).toEqual(corruptedBytes);
    expect(originalFs.readdirSync(root).sort()).toEqual(['fault-afterimage.json', 'occupied']);
    assertionsPassed = true;
  } finally {
    if (assertionsPassed) originalFs.rmSync(root, { recursive: true, force: true });
    else process.stderr.write(`Retained durable fault fixture after failed assertions: ${root}\n`);
  }
};

export { checkDurablePublication };
