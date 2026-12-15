import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { readResource, resourceDirectory } from '../bin/standalone-resources.ts';
import { ownedDirectoryIdentity } from './owned-staging.ts';
import { isObjectValue, isStringValue } from '../src/contracts/predicate-primitives.js';

type Dependency = Readonly<{ path: string; bytes: Uint8Array }>;

type ReadRequest = Readonly<{ module: string; root: string; files: readonly string[] }>;

function listDependencyFiles(root: string, relative: string, files: string[]): void {
  for (const entry of readdirSync(path.join(root, relative), { withFileTypes: true })) {
    const name = relative + '/' + entry.name;

    if (name === 'node_modules/.bin') continue;
    assert.ok(!entry.isSymbolicLink(), 'Production payload contains a link');

    if (entry.isDirectory()) listDependencyFiles(root, name, files);
    else {
      assert.ok(entry.isFile(), 'Production payload must contain regular files');
      files.push(name);
    }
  }
}

function readFiles(root: string, files: readonly string[]): Dependency[] {
  return files.map((file) => ({ path: file, bytes: readResource(root, file) }));
}

function readDependencyBatch(root: string, files: readonly string[]): Promise<readonly Dependency[]> {
  return new Promise((resolve, reject) => {
    const request: ReadRequest = { module: import.meta.url, root, files };
    const worker = new Worker(import.meta.filename, { workerData: request });
    let result: readonly Dependency[] | undefined;
    let failure: { readonly error: unknown } | undefined;
    worker.once('message', (value: readonly Dependency[]) => {
      result = value;
    });
    worker.once('error', (error: unknown) => {
      failure = { error };
    });
    worker.once('exit', (code) => {
      if (failure) {
        reject(failure.error);
      } else if (code !== 0 || result?.length !== files.length || result.some((entry, i) => entry.path !== files[i])) {
        reject(new Error('Standalone dependency reader returned an incomplete batch'));
      } else {
        resolve(result);
      }
    });
  });
}

export async function captureStandaloneDependencies(root: string): Promise<readonly Dependency[]> {
  resourceDirectory(root);
  const identity = process.platform === 'win32' ? ownedDirectoryIdentity(root) : undefined;
  const files: string[] = [];
  listDependencyFiles(root, 'node_modules', files);
  files.sort();

  if (!identity || files.length < 4) return readFiles(root, files);
  const chunkSize = Math.ceil(files.length / 4);
  const batches: Promise<readonly Dependency[]>[] = [];

  for (let offset = 0; offset < files.length; offset += chunkSize)
    batches.push(readDependencyBatch(root, files.slice(offset, offset + chunkSize)));

  const captured = (await Promise.allSettled(batches)).flatMap((batch) => {
    if (batch.status === 'rejected') throw batch.reason;

    return batch.value;
  });

  assert.deepEqual(ownedDirectoryIdentity(root), identity, 'Standalone dependency stage changed');
  const current: string[] = [];
  listDependencyFiles(root, 'node_modules', current);
  assert.deepEqual(current.sort(), files, 'Standalone dependency inventory changed');

  return captured;
}

function isReadRequest(value: unknown): value is ReadRequest {
  return (
    isObjectValue(value) &&
    value !== null &&
    'module' in value &&
    'root' in value &&
    'files' in value &&
    isStringValue(value.module) &&
    isStringValue(value.root) &&
    Array.isArray(value.files) &&
    value.files.every((file: unknown) => isStringValue(file))
  );
}

const rawRequest: unknown = workerData;
const request = isReadRequest(rawRequest) ? rawRequest : null;

if (!isMainThread && parentPort && request?.module === import.meta.url)
  parentPort.postMessage(readFiles(request.root, request.files));
