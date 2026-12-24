import { spawn, spawnSync, type ChildProcess } from 'node:child_process';

interface StageProcessResult {
  readonly status: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly error: Error | undefined;
  readonly stdout: string;
  readonly stderr: string;
}

export interface StageContext {
  /** Run a child and hand its output back to the stage without reporting it. */
  readonly capture: (
    executable: string,
    args: readonly string[],
    cwd: string,
    env: NodeJS.ProcessEnv,
    maximumBytes: number,
  ) => Promise<StageProcessResult>;
  /** Run a child whose output belongs to the stage report. */
  readonly execute: (
    executable: string,
    args: readonly string[],
    cwd: string,
    env: NodeJS.ProcessEnv,
  ) => Promise<StageProcessResult>;
}

export type Stage = (context: StageContext) => void | Promise<void>;

type Report = Array<readonly [NodeJS.WriteStream, Buffer]>;

function killTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;

  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true });

    return;
  }

  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
}

function runChild(
  stop: AbortSignal,
  command: readonly [string, readonly string[], string, NodeJS.ProcessEnv],
  maximumBytes: number,
  report?: Report,
): Promise<StageProcessResult> {
  const [executable, args, cwd, env] = command;

  stop.throwIfAborted();

  return new Promise((resolve) => {
    const child = spawn(executable, [...args], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    });

    const captured = { stdout: new Array<Buffer>(), stderr: new Array<Buffer>() };
    let size = 0;
    let error: Error | undefined;
    const kill = () => killTree(child);

    const collect = (name: 'stdout' | 'stderr') => (chunk: Buffer) => {
      if (report) {
        report.push([process[name], chunk]);

        return;
      }

      size += chunk.length;

      if (size <= maximumBytes) captured[name].push(chunk);
      else if (!error) {
        error = new Error(`Child output exceeds ${maximumBytes} bytes.`);
        kill();
      }
    };

    stop.addEventListener('abort', kill, { once: true });
    child.stdout.on('data', collect('stdout'));
    child.stderr.on('data', collect('stderr'));
    child.on('error', (failure) => {
      error = failure;
    });
    child.on('close', (status, signal) => {
      stop.removeEventListener('abort', kill);
      resolve({
        status,
        signal,
        error,
        stdout: Buffer.concat(captured.stdout).toString('utf8'),
        stderr: Buffer.concat(captured.stderr).toString('utf8'),
      });
    });
  });
}

/**
 * Run independent read-only stages at once and report them in declared order.
 * A failing stage stops only the stages declared after it, so the reported failure
 * is the one a sequential run would report. Every child has exited before this settles.
 */
export async function runOrderedStages(stages: readonly Stage[]): Promise<void> {
  const controllers = stages.map(() => new AbortController());
  const reports: Report[] = stages.map(() => []);
  const stopFrom = (first: number) => controllers.slice(first).forEach((controller) => controller.abort());
  const interrupt = () => stopFrom(0);
  const signals = ['SIGINT', 'SIGTERM'] as const;

  for (const name of signals) process.on(name, interrupt);

  const settled = stages.map(async (stage, index) => {
    const stop = controllers[index]!.signal;

    try {
      await stage({
        capture: (executable, args, cwd, env, maximumBytes) =>
          runChild(stop, [executable, args, cwd, env], maximumBytes),
        execute: (executable, args, cwd, env) => runChild(stop, [executable, args, cwd, env], 0, reports[index]),
      });
      stop.throwIfAborted();

      return undefined;
    } catch (error) {
      stopFrom(index + 1);

      return { error };
    }
  });

  try {
    for (const [index, pending] of settled.entries()) {
      const failure = await pending;

      for (const [stream, chunk] of reports[index]!) stream.write(chunk);

      if (failure) throw failure.error;
    }
  } finally {
    stopFrom(0);
    await Promise.all(settled);

    for (const name of signals) process.off(name, interrupt);
  }
}
