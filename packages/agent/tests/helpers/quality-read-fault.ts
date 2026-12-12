import { expect, spyOn } from 'bun:test';
import * as fs from 'node:fs/promises';
import { rejectionReason } from './expect-rejection.ts';

export const qualityReadFaults = [
  { label: 'stat', step: 'stat', close: false },
  { label: 'read', step: 'readFile', close: false },
  { label: 'close', step: 'none', close: true },
  { label: 'stat and close', step: 'stat', close: true },
  { label: 'read and close', step: 'readFile', close: true },
  { label: 'undefined and close', step: 'readFile', close: true, rejectUndefined: true },
] as const;

/** Fault only the selected file. The recipe and any other inputs use their real handles. */
export async function checkQualityReadFailure<T>(
  file: string,
  fault: (typeof qualityReadFaults)[number],
  operation: () => Promise<T>,
): Promise<void> {
  const primary = 'rejectUndefined' in fault ? undefined : new Error(fault.step);
  const secondary = new Error('close');
  const open = fs.open;
  const handle = await open(file, 'r');

  const openSpy = spyOn(fs, 'open').mockImplementation((target, ...options) =>
    target === file ? Promise.resolve(handle) : open(target, ...options),
  );

  const stat = fault.step === 'stat' ? spyOn(handle, 'stat').mockRejectedValue(primary) : undefined;
  const read = fault.step === 'readFile' ? spyOn(handle, 'readFile').mockRejectedValue(primary) : undefined;
  const close = spyOn(handle, 'close');

  if (fault.close) close.mockRejectedValue(secondary);

  try {
    const error = await rejectionReason(operation());
    expect(close).toHaveBeenCalledTimes(1);

    if (stat) expect(stat).toHaveBeenCalledTimes(1);

    if (read) expect(read).toHaveBeenCalledTimes(1);

    if (fault.step !== 'none' && fault.close) {
      expect(error).toBeInstanceOf(AggregateError);

      if (!(error instanceof AggregateError)) throw error;
      expect(error.errors).toHaveLength(2);
      expect(error.cause).toBe(primary);
      expect(error.errors[0]).toBe(primary);
      expect(error.errors[1]).toBe(secondary);
    } else expect(error).toBe(fault.close ? secondary : primary);
  } finally {
    openSpy.mockRestore();
    stat?.mockRestore();
    read?.mockRestore();
    close.mockRestore();

    if (handle.fd !== -1) await handle.close();
  }
}
