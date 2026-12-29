import { lstatSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { isObjectValue, isStringValue, isNumberValue } from '../src/contracts/predicate-primitives.js';

// A concurrent writer may remove a directory between lstat and readdir.
export function listPresent(directory: string): string[] {
  try {
    return readdirSync(directory);
  } catch (error) {
    if (error && isObjectValue(error) && 'code' in error && error.code === 'ENOENT') return [];

    throw error;
  }
}

// Ages files, not directories: nested writes leave the top directory's mtime unchanged.
function measureScratch(entry: string, activeSince: number) {
  const pending = [entry];
  let recent = 0;
  let total = 0;

  while (pending.length > 0) {
    const current = pending.pop()!;
    const stat = lstatSync(current, { throwIfNoEntry: false });

    if (stat?.isFile()) {
      total += stat.size;

      if (stat.mtimeMs >= activeSince) recent += stat.size;
    } else if (stat?.isDirectory()) {
      for (const child of listPresent(current)) pending.push(path.join(current, child));
    }
  }

  return { recent, total };
}

type Measurement = ReturnType<typeof measureScratch> | { readonly error: unknown };

type Batch = { readonly paths: readonly string[]; readonly activeSince: number };

function measureBatch({ paths, activeSince }: Batch) {
  return paths.map((entry) => {
    try {
      return measureScratch(entry, activeSince);
    } catch (error) {
      // Report file errors in enumeration order, even when a later batch finishes first.
      return { error };
    }
  });
}

function isBatch(value: unknown): value is Batch {
  return (
    isObjectValue(value) &&
    value !== null &&
    'module' in value &&
    value.module === import.meta.url &&
    'activeSince' in value &&
    isNumberValue(value.activeSince) &&
    'paths' in value &&
    Array.isArray(value.paths) &&
    value.paths.every(isStringValue)
  );
}

const request: unknown = workerData;

if (!isMainThread && parentPort && isBatch(request)) parentPort.postMessage(measureBatch(request));

function dispatch(batch: Batch): Promise<Measurement[]> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(import.meta.filename, { workerData: { ...batch, module: import.meta.url } });
    let result: Measurement[] | undefined;
    let failure: { readonly error: unknown } | undefined;
    worker.once('message', (sizes: Measurement[]) => {
      result = sizes;
    });
    worker.once('error', (error) => {
      failure = { error };
    });
    worker.once('exit', (code) => {
      if (failure) reject(failure.error);
      else if (code !== 0 || result?.length !== batch.paths.length) reject(new Error('Incomplete scratch measurement'));
      else resolve(result);
    });
  });
}

// Distribute neighboring entries across workers, then restore enumeration order for diagnostics.
export async function measureEntries(paths: readonly string[], activeSince: number): Promise<Measurement[]> {
  if (process.platform !== 'win32' || paths.length < 128) return measureBatch({ paths, activeSince });
  const width = 4;

  const batches = Array.from({ length: width }, (_, slot) =>
    dispatch({
      paths: paths.filter((_, index) => index % width === slot),
      activeSince,
    }),
  );

  const settled = await Promise.allSettled(batches);

  const results = settled.map((batch) => {
    if (batch.status === 'rejected') throw batch.reason;

    return batch.value;
  });

  return paths.map((_, i) => results[i % width]![Math.floor(i / width)]!);
}
