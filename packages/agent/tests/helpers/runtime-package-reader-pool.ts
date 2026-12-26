import { spawn } from 'node:child_process';
import path from 'node:path';
import { writeFileSync } from 'node:fs';
import { z } from 'zod';

const marker = '__VIDA_CALLER_RESOURCE_PILOT_V15__';
const eventSchema = z.looseObject({ id: z.string(), kind: z.string() });

type ReaderEvent = z.infer<typeof eventSchema>;

type Receipt = { closeObserved: true; exitCode: number | null; signal: string | null };

const maxOutputBytes = 128 * 1024;

async function bounded<T>(start: () => Promise<T>, deadline: number, label: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const remaining = Math.floor(deadline - performance.now());

  if (remaining <= 0) throw new Error('Reader deadline spent before ' + label);

  try {
    return await Promise.race([
      start(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Reader deadline during ' + label)), remaining);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function observe(id: string, child: ReturnType<typeof spawn>, prefix: string) {
  const events: ReaderEvent[] = [];
  const pending = new Map<string, ReturnType<typeof Promise.withResolvers<ReaderEvent>>>();

  const stdout: Buffer[] = [],
    stderr: Buffer[] = [];

  const sizes = { stdout: 0, stderr: 0 };
  let childError: string | null = null;
  let outputOverflow = false;
  let receipt: Receipt | null = null;
  let partial = '';

  const fail = (error: Error) => {
    childError ??= error.message;

    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
  };

  const stop = () => {
    if (receipt || child.pid === undefined) return;

    if (prefix) {
      // Configured callers are detached. Cold readers share the bounded supervisor's group.
      try {
        process.kill(-child.pid, 'SIGKILL');

        return;
      } catch {}
    }

    try {
      child.kill('SIGKILL');
    } catch (error) {
      fail(new Error(String(error)));
    }
  };

  const append = (stream: 'stdout' | 'stderr', bytes: Buffer) => {
    sizes[stream] += bytes.length;

    if (sizes[stream] > maxOutputBytes) {
      outputOverflow = true;
      fail(new Error('Reader ' + id + ' exceeded ' + stream + ' budget'));
      stop();

      return false;
    }

    (stream === 'stdout' ? stdout : stderr).push(bytes);

    return true;
  };

  const publish = (line: string) => {
    if (!line.startsWith(prefix)) return;

    try {
      const event = eventSchema.parse(JSON.parse(line.slice(prefix.length)));

      if (event.id !== id) throw new Error('Wrong reader identity');
      events.push(event);
      pending.get(event.kind)?.resolve(event);
      pending.delete(event.kind);
    } catch (error) {
      fail(new Error('Malformed ' + id + ' observation', { cause: error }));
    }
  };

  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    if (!append('stdout', Buffer.from(chunk))) return;
    const lines = (partial + chunk).split('\n');
    partial = lines.pop() ?? '';

    for (const line of lines) publish(line);
  });
  child.stderr?.on('data', (chunk: Buffer) => append('stderr', Buffer.from(chunk)));
  child.once('error', fail);
  child.stdin?.on('error', fail);

  const terminal = new Promise<Receipt>((resolve) =>
    child.once('close', (exitCode, signal) => {
      if (partial) publish(partial);
      receipt = { closeObserved: true, exitCode, signal };

      for (const [kind, waiter] of pending) waiter.reject(new Error(id + ' closed before ' + kind));
      pending.clear();
      resolve(receipt);
    }),
  );

  const waitFor = (kind: string) => {
    const existing = events.find((event) => event.kind === kind);

    if (existing) return Promise.resolve(existing);

    if (receipt || childError) return Promise.reject(new Error(childError ?? id + ' closed before ' + kind));
    const waiter = Promise.withResolvers<ReaderEvent>();
    pending.set(kind, waiter);

    return waiter.promise;
  };

  const evidence = () => ({
    id,
    pid: child.pid,
    terminal: receipt,
    events,
    childError,
    outputOverflow,
    stderr: Buffer.concat(stderr).toString('utf8'),
  });

  const save = (directory: string) => {
    const stdoutPath = path.join(directory, id + '.stdout.log');
    const stderrPath = path.join(directory, id + '.stderr.log');
    writeFileSync(stdoutPath, Buffer.concat(stdout));
    writeFileSync(stderrPath, Buffer.concat(stderr));

    return { stdoutPath, stderrPath };
  };

  return { id, child, waitFor, terminal, stop, evidence, save };
}

export class ReaderPool {
  readonly readers: ReturnType<typeof observe>[] = [];
  constructor(readonly deadline: number) {}
  launchCallers(packageRoot: string, outputRoot: string, callerFile: string, callerName: string) {
    const preloadPath = path.join(outputRoot, 'reader-preload.ts');
    const sourceRoot = path.resolve(packageRoot, '../..');

    for (const id of ['configured-context-1', 'configured-context-2']) {
      this.launch(
        id,
        [
          'test',
          '--parallel=1',
          '--no-isolate',
          '--timeout',
          '5000',
          '--reporter=junit',
          '--reporter-outfile=' + path.join(outputRoot, id + '.junit.xml'),
          '--test-name-pattern',
          callerName,
          '--preload',
          preloadPath,
          callerFile,
        ],
        packageRoot,
        {
          AGENT_RUNTIME_TEST_REPOSITORY_ROOT: sourceRoot,
          VIDA_CALLER_RESOURCE_PILOT_ID: id,
          VIDA_CALLER_RESOURCE_PILOT_PHASE: 'setup',
        },
        true,
      );
    }
  }
  launch(id: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, detached = false) {
    if (performance.now() >= this.deadline) throw new Error('Reader deadline spent before launch');

    const child = spawn(process.execPath, args, {
      cwd,
      env: { ...process.env, ...env },
      detached,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const reader = observe(id, child, detached ? marker : '');
    this.readers.push(reader);

    if (!child.stdin) throw new Error(id + ' has no command pipe');
  }
  send(command: 'G' | 'R') {
    for (const reader of this.readers) reader.child.stdin!.write(command);
  }
  wait(kind: string) {
    return bounded(() => Promise.all(this.readers.map((reader) => reader.waitFor(kind))), this.deadline, kind);
  }
  close() {
    return bounded(
      () => Promise.all(this.readers.map((reader) => reader.terminal)),
      this.deadline,
      'terminal receipts',
    );
  }
  async stop(deadline: number) {
    for (const reader of this.readers) reader.stop();

    try {
      await bounded(() => Promise.all(this.readers.map((reader) => reader.terminal)), deadline, 'cleanup');
    } catch (error) {
      console.error('Reader cleanup incomplete', error);
    }
  }
}

async function runColdReaders(roots: string[], source: string) {
  const pool = new ReaderPool(performance.now() + 3000);
  const protocol = 'package-reader-coordinated-read/v1';

  try {
    for (const [index, root] of roots.entries()) {
      const id = 'reader-' + (index + 1);
      pool.launch(id, ['--no-env-file', '--no-install', '--eval', source], root, {
        VIDA_PACKAGE_READER_ID: id,
        VIDA_PACKAGE_CONSUMER_ROOT: root,
      });
    }

    const ready = await pool.wait('ready');
    pool.send('G');
    const boundaries = await pool.wait('read-boundary');
    pool.send('R');
    const observations = await pool.wait('done');
    const terminal = await pool.close();

    const receipts = pool.readers.map((reader, i) => {
      const { id, childError, stderr } = reader.evidence();

      return { id, ...terminal[i], childError, stderr };
    });

    if (receipts.some((row) => !row.closeObserved || row.exitCode !== 0 || row.signal !== null))
      throw new Error('Unsuccessful reader receipt');

    const durations = observations.map(({ id, started, ended }) => {
      const duration = BigInt(z.string().parse(ended)) - BigInt(z.string().parse(started));

      if (duration <= 0n) throw new Error('Non-positive reader duration');

      return { id, durationNs: duration.toString() };
    });

    process.stdout.write(JSON.stringify({ protocol, ready, boundaries, durations, receipts, observations }) + '\n');
  } catch (error) {
    await pool.stop(performance.now() + 700);
    process.stdout.write(
      JSON.stringify({ protocol, failure: String(error), receipts: pool.readers.map((r) => r.evidence()) }) + '\n',
    );
    process.exitCode = 1;
  }
}

function coldReaderSource(packageRoot: string, resources: readonly { path: string; label: string }[]) {
  const runtimeConfigUrl = new URL('../../src/config/runtime-config.js', import.meta.url).href;

  const readerSource = `
import { mock } from 'bun:test';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
const nativeFs = { ...fs };
const id = process.env.VIDA_PACKAGE_READER_ID;
const boundaryPath = ${JSON.stringify(path.join(packageRoot, 'schemas/agent-runtime-config.v1.schema.json'))};
let boundaryHeld = false;
function waitForCommand(expected) {
  const command = Buffer.alloc(1);
  if (nativeFs.readSync(0, command, 0, 1, null) !== 1 || command.toString() !== expected)
    throw new Error('package reader command missing: ' + expected);
}
let packageWriteSyncs = 0;
let packageFsyncs = 0;
await mock.module('node:fs', () => ({
  ...nativeFs,
  readSync(fd, ...args) {
    if (!boundaryHeld && nativeFs.realpathSync('/proc/self/fd/' + fd) === boundaryPath) {
      boundaryHeld = true;
      nativeFs.writeSync(1, JSON.stringify({ kind: 'read-boundary', id, path: boundaryPath }) + '\\n');
      waitForCommand('R');
    }
    return nativeFs.readSync(fd, ...args);
  },
  writeSync(fd, ...args) {
    if (typeof fd === 'number' && fd > 2) packageWriteSyncs++;
    return nativeFs.writeSync(fd, ...args);
  },
  fsyncSync(fd) { packageFsyncs++; return nativeFs.fsyncSync(fd); },
}));
const { runtimePackageAccess, readRuntimePackageResourceBytes, readRuntimePackageResourceText } = await import(${JSON.stringify(runtimeConfigUrl)});
const consumerRoot = process.env.VIDA_PACKAGE_CONSUMER_ROOT;
if (process.cwd() !== consumerRoot) throw new Error('reader did not use its fresh consumer root');
nativeFs.writeSync(1, JSON.stringify({ kind: 'ready', id, cwd: process.cwd() }) + '\\n');
waitForCommand('G');
const started = process.hrtime.bigint().toString();
const access = runtimePackageAccess();
if (access.provider !== 'linux-proc-fd' || !access.readVerifiedCaptureBytes || access.repository_root !== ${JSON.stringify(packageRoot)})
  throw new Error('reader did not select the actual verified runtime package');
const resources = ${JSON.stringify(resources)};
const observations = resources.map(({ path, label }) => {
  const bytes = readRuntimePackageResourceBytes(access, path, label, 1024 * 1024);
  const text = readRuntimePackageResourceText(access, path, label, 1024 * 1024);
  const textBytes = Buffer.from(text, 'utf8');
  if (!textBytes.equals(bytes)) throw new Error('strict text and byte views differ');
  return {
    path,
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    textSha256: createHash('sha256').update(textBytes).digest('hex'),
  };
});
const manifest = JSON.parse(readRuntimePackageResourceText(access, 'package.json', 'runtime package identity', 1024 * 1024));
const ended = process.hrtime.bigint().toString();
process.stdout.write(JSON.stringify({
  kind: 'done', id, cwd: process.cwd(), repositoryRoot: access.repository_root,
  packageName: manifest.name, started, ended, resources: observations,
  packageWriteSyncs, packageFsyncs,
}) + '\\n');
`;

  return readerSource;
}

if (import.meta.main) {
  const { roots, resources } = z
    .object({
      roots: z.array(z.string()).length(2),
      resources: z.array(z.object({ path: z.string(), label: z.string() })).nonempty(),
    })
    .parse(JSON.parse(process.argv[2] ?? ''));

  await runColdReaders(roots, coldReaderSource(process.cwd(), resources));
}

export function callerPreload(packageRoot: string, sharedResource: string, configSchema: string, sidecar: string) {
  return `
import { mock } from 'bun:test';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
const nativeFs = { ...fs };
const marker = ${JSON.stringify(marker)};
const id = process.env.VIDA_CALLER_RESOURCE_PILOT_ID;
const packageRoot = ${JSON.stringify(packageRoot)};
const resourcePath = ${JSON.stringify(sharedResource)};
const schemaPath = ${JSON.stringify(configSchema)};
const sidecarPath = ${JSON.stringify(sidecar)};
let parked = false;
const descriptors = new Map();
function emit(value) { nativeFs.writeSync(1, marker + JSON.stringify(value) + '\\n'); }
function waitForRelease() {
  const byte = Buffer.alloc(1);
  if (nativeFs.readSync(0, byte, 0, 1, null) !== 1 || byte.toString() !== 'R')
    throw new Error('caller resource pilot release command is missing');
}
mock.module('node:fs', () => ({
  ...nativeFs,
  readFileSync(target, ...args) {
    const result = nativeFs.readFileSync(target, ...args);
    let resolved;
    try { if (typeof target === 'string') resolved = nativeFs.realpathSync(target); } catch {}
    if (resolved === schemaPath) {
      const bytes = typeof result === 'string' ? Buffer.from(result, args[0] || 'utf8') : Buffer.from(result);
      emit({ kind: 'schema-read', id, pid: process.pid, path: schemaPath, bytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        phase: process.env.VIDA_CALLER_RESOURCE_PILOT_PHASE || 'setup' });
    }
    return result;
  },
  readSync(fd, ...args) {
    let target;
    try { target = nativeFs.realpathSync('/proc/self/fd/' + fd); } catch {}
    let state = descriptors.get(fd);
    if (target === resourcePath && !state) {
      const phase = process.env.VIDA_CALLER_RESOURCE_PILOT_PHASE || 'setup';
      state = { held: !parked && phase === 'operation', phase, chunks: [], sidecarBefore: nativeFs.existsSync(sidecarPath) };
      descriptors.set(fd, state);
      if (state.held) {
        parked = true;
        emit({ kind: 'read-boundary', id, pid: process.pid, path: resourcePath,
          packageRoot,
          sidecarBefore: state.sidecarBefore, phase: state.phase });
        waitForRelease();
      }
    }
    const count = nativeFs.readSync(fd, ...args);
    if (state?.held && count > 0 && Buffer.isBuffer(args[0])) {
      const offset = typeof args[1] === 'number' ? args[1] : 0;
      state.chunks.push(Buffer.from(args[0].subarray(offset, offset + count)));
    }
    return count;
  },
  closeSync(fd) {
    const state = descriptors.get(fd);
    const result = nativeFs.closeSync(fd);
    if (state) {
      descriptors.delete(fd);
      if (state.held) {
        const bytes = Buffer.concat(state.chunks);
        emit({ kind: 'read-complete', id, pid: process.pid, path: resourcePath,
          bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
          sidecarBefore: state.sidecarBefore, sidecarAfter: nativeFs.existsSync(sidecarPath), phase: state.phase });
      }
    }
    return result;
  },
}));
emit({ kind: 'ready', id, pid: process.pid, packageRoot });
waitForRelease();
`;
}
