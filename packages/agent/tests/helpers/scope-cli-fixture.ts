import { spyOn } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import manifest from '../../package.json' with { type: 'json' };
import { main } from '../../bin/vida-agent.ts';
import { captureRuntimeInputClosure, readQualityInputs } from '../../tooling/bun-coverage-evidence.ts';

export const root = path.resolve(import.meta.dirname, '../..');
export const entryFile = path.join(root, 'bin/vida-agent.ts');

export function native(args: string[], env = process.env) {
  return spawnSync(
    process.execPath,
    ['--no-env-file', '--no-install', '--config=' + path.join(root, 'bunfig.toml'), ...args],
    { encoding: 'utf8', windowsHide: true, timeout: 4000, env },
  );
}

export async function invoke(args: readonly string[], run = main) {
  const exit: Partial<Pick<NodeJS.Process, 'exitCode'>> = {};
  const output: string[] = [];
  const errors: string[] = [];
  const stdout = spyOn(process.stdout, 'write');

  try {
    stdout.mockImplementation((chunk) => {
      output.push(String(chunk));

      return true;
    });
    const stderr = spyOn(process.stderr, 'write');

    try {
      stderr.mockImplementation((chunk) => {
        errors.push(String(chunk));

        return true;
      });
      await run({ args, exit });

      return { stdout: output.join(''), stderr: errors.join(''), exitCode: exit.exitCode };
    } finally {
      stderr.mockRestore();
    }
  } finally {
    stdout.mockRestore();
  }
}

type EmbeddedCliInvocation = (
  args: readonly string[],
  root?: string,
) => Promise<{ stdout: string; stderr: string; exitCode: NodeJS.Process['exitCode'] }>;

export async function withEmbeddedCliData(check: (base: string, invoke: EmbeddedCliInvocation) => Promise<void>) {
  const parent = realpathSync(tmpdir());
  const base = realpathSync(mkdtempSync(path.join(parent, 'public-cli-data-')));
  const variables = ['BUN_BE_BUN', 'VIDA_STANDALONE_ROOT', 'VIDA_STANDALONE_EXECUTABLE'] as const;
  const before = variables.map((key) => process.env[key]);

  try {
    writeFileSync(path.join(base, '.bun-version'), manifest.engines.bun + '\n');
    writeFileSync(path.join(base, 'package.json'), JSON.stringify(manifest));
    mkdirSync(path.join(base, 'instructions'));

    process.env.BUN_BE_BUN = '1';
    process.env.VIDA_STANDALONE_EXECUTABLE = process.execPath;
    await check(base, (args, workspace = base) => {
      process.env.VIDA_STANDALONE_ROOT = workspace;

      return invoke(args);
    });
  } catch (error) {
    console.error('Retained failed embedded CLI data fixture at ' + base);
    throw error;
  } finally {
    for (const [index, key] of variables.entries()) {
      const value = before[index];

      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  const resolved = realpathSync(base);

  if (resolved !== base || path.dirname(resolved) !== parent)
    throw new Error('Embedded CLI fixture root changed at ' + base);
  rmSync(base, { recursive: true, force: true });
}

export function materializedImport() {
  const entry = pathToFileURL(path.join(root, 'bin/vida-agent.ts')).href;

  const source = [
    "import * as fs from 'node:fs'; import { spyOn } from 'bun:test';",
    'const nativeRead = fs.readFileSync; let manifests = 0; let pins = 0;',
    'const read = spyOn(fs, "readFileSync").mockImplementation((...args) => {',
    'if (args[0] === ' + JSON.stringify(path.join(root, 'package.json')) + ') manifests++;',
    'if (args[0] === ' + JSON.stringify(path.join(root, '.bun-version')) + ') pins++;',
    'return nativeRead(...args);',
    '});',
    'process.argv = [process.execPath, "private-import-control", "instructions", "--path", "development-lifecycle"];',
    'try { await import(' + JSON.stringify(entry) + '); } finally { read.mockRestore(); }',
    'if (manifests !== 1 || pins !== 1) throw new Error("Unexpected metadata reads: " + JSON.stringify({ manifests, pins }));',
  ].join('\n');

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    BUN_BE_BUN: '1',
    VIDA_STANDALONE_ROOT: root,
    VIDA_STANDALONE_EXECUTABLE: process.execPath,
  };

  return { env, run: () => native(['-e', source], env) };
}

export async function isolatedMetadata(entry: string) {
  const packageRoot = root;
  const cwd = mkdtempSync(path.join(tmpdir(), 'vida-help-closure-'));

  try {
    const entryPath = `bin/${entry}`;
    const inputBytes = await readQualityInputs(packageRoot, [entryPath]);
    await captureRuntimeInputClosure(packageRoot, [entryPath], [], [], inputBytes);
    const files = [...inputBytes.entries()].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));

    for (const [file] of files) mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });

    for (const [file, bytes] of files) writeFileSync(path.join(cwd, file), bytes);

    const child = spawnSync(process.execPath, ['--no-env-file', '--no-install', path.join(cwd, entryPath), '--help'], {
      cwd,
      encoding: 'utf8',
      timeout: 2000,
      env: { PATH: process.env.PATH ?? '' },
    });

    return { child, cwd, expected: [...new Set(files.map(([file]) => file.split('/', 1).join('')))].sort() };
  } catch (error) {
    console.error('Retained CLI closure', cwd);
    throw error;
  }
}

export function dispatch(args: string[], withRuntime = false) {
  const runtime = withRuntime ? mkdtempSync(path.join(tmpdir(), 'vida-dispatch-runtime-')) : undefined;

  try {
    const env = { ...process.env };

    if (runtime) {
      copyFileSync(process.execPath, path.join(runtime, process.platform === 'win32' ? 'bun.exe' : 'bun'));
      env.PATH = runtime + path.delimiter + (env.PATH ?? '');
    }

    return spawnSync(process.execPath, ['--no-env-file', '--no-install', entryFile, ...args], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: withRuntime ? 15000 : 4000,
      env,
    });
  } finally {
    if (runtime) rmSync(runtime, { recursive: true, force: true });
  }
}

export function scopeFault(originalSpawn: typeof spawnSync, failure?: Error) {
  return new Proxy(originalSpawn, {
    apply(target, receiver, args: Parameters<typeof originalSpawn>) {
      const argv = args[1];

      if (!Array.isArray(argv) || argv[0] !== path.join(root, 'bin/scope.ts')) return target.bind(receiver, ...args)();

      return {
        pid: 0,
        status: null,
        signal: !failure ? 'SIGTERM' : null,
        output: [null, null, null],
        stdout: Buffer.alloc(0),
        stderr: Buffer.alloc(0),
        ...(failure && { error: failure }),
      };
    },
  });
}
