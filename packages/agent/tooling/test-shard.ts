// Parallel multi-file test runner (developer iteration only; the canonical
// gate remains the sequential pinned suite). Delegates to native
// `bun test --parallel=<jobs>` (worker processes, implies --isolate; a fresh
// global + module registry per file) in one pinned invocation instead of the
// former per-shard process spawns (measured equivalent or faster, and it
// enables --timings slowest-first scheduling).
// Usage: bun tooling/test-shard.ts [--jobs N] [--no-isolate] [--timings <path>]
//        [--timeout <ms>] [--files-from <list>] [-- <extra bun test flags...>] <test-files...>
// --jobs 1 keeps a plain sequential single invocation (no --parallel, no
// isolate), matching the canonical execution model exactly.
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function integerValue(flag: string, value: string | undefined): number {
  const parsed = Number.parseInt(value ?? '', 10);

  if (!Number.isInteger(parsed) || parsed < 1) {
    console.error(`test-shard: ${flag} expects a positive integer, got "${value ?? ''}"`);
    process.exit(2);
  }

  return parsed;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);

  let jobs = 4;
  let isolate = true;
  let timingsPath: string | undefined;
  let timeoutMs = 5000;
  let filesFrom: string | undefined;
  const extraFlags: string[] = [];
  const files: string[] = [];
  let afterTerminator = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';

    if (afterTerminator) {
      extraFlags.push(arg);
      continue;
    }

    if (arg === '--') {
      afterTerminator = true;
      continue;
    }

    if (arg === '--jobs') {
      jobs = integerValue(arg, argv[i + 1]);
      i += 1;
      continue;
    }

    if (arg.startsWith('--jobs=')) {
      jobs = integerValue('--jobs', arg.slice('--jobs='.length));
      continue;
    }

    if (arg === '--timeout') {
      timeoutMs = integerValue(arg, argv[i + 1]);
      i += 1;
      continue;
    }

    if (arg.startsWith('--timeout=')) {
      timeoutMs = integerValue('--timeout', arg.slice('--timeout='.length));
      continue;
    }

    if (arg === '--no-isolate') {
      isolate = false;
      continue;
    }

    if (arg === '--timings') {
      timingsPath = argv[i + 1];
      i += 1;
      continue;
    }

    if (arg.startsWith('--timings=')) {
      timingsPath = arg.slice('--timings='.length);
      continue;
    }

    if (arg === '--files-from') {
      const value = argv[i + 1];

      if (value === undefined || value === '') {
        console.error('test-shard: --files-from expects a path');
        process.exit(2);
      }

      filesFrom = value;
      i += 1;
      continue;
    }

    if (arg.startsWith('--files-from=')) {
      const value = arg.slice('--files-from='.length);

      if (value === '') {
        console.error('test-shard: --files-from expects a path');
        process.exit(2);
      }

      filesFrom = value;
      continue;
    }

    if (arg.startsWith('-')) {
      extraFlags.push(arg);
      continue;
    }

    files.push(arg);
  }

  if (timingsPath === undefined || timingsPath === '') {
    if (argv.includes('--timings') || argv.some((a) => a.startsWith('--timings='))) {
      console.error('test-shard: --timings expects a path');
      process.exit(2);
    }

    timingsPath = undefined;
  }

  if (files.length === 0 && filesFrom === undefined) {
    console.error(
      'usage: test-shard.ts [--jobs N] [--no-isolate] [--timings <path>] [--timeout <ms>] [--files-from <list>] [-- <flags...>] <test-files...>',
    );
    process.exit(2);
  }

  const args: string[] = ['bin/bun.ts', 'test', '--timeout', String(timeoutMs)];

  if (jobs > 1) {
    args.push(`--parallel=${jobs}`);

    if (!isolate) args.push('--no-isolate');
  }

  if (timingsPath !== undefined) args.push(`--timings=${timingsPath}`);

  if (filesFrom !== undefined) args.push(`--files-from=${filesFrom}`);

  args.push(...extraFlags, ...files);

  const proc = Bun.spawn(['bun', ...args], {
    cwd: packageRoot,
    stdout: 'inherit',
    stderr: 'inherit',
    stdin: 'inherit',
  });

  process.exit(await proc.exited);
}

if (import.meta.main) await main();
