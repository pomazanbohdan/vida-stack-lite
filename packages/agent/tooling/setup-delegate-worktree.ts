// One-time fast-lane setup for a delegated worktree of packages/agent.
//
// Creates junctions (Windows) or symlinks (elsewhere) from this worktree to the
// main checkout's generated trees, gated on the contracts that make sharing safe:
//
//   node_modules  -> requires byte-identical packages/agent/bun.lock between the
//                    two checkouts (the dependency contract). Otherwise refuse and
//                    instruct `bun install --frozen-lockfile`.
//   dist          -> requires the same HEAD commit (dist is built from Source);
//                    only attempted with --with-dist. Otherwise refuse and
//                    instruct a local `bun run build:pinned`.
//
// Idempotent: an existing node_modules/dist is reported and skipped, never
// replaced. The script verifies, never repairs: a failed gate halts that step
// with the exact manual alternative; the caller decides recovery.
//
// Usage: bun tooling/setup-delegate-worktree.ts [--source <checkout>] [--with-dist] [--dist-copy]
//
// --dist-copy copies dist instead of junctioning it (same-commit guard still
// applies). Suites that walk dist as a source tree reject junctions
// (must-not-traverse-symlinked-directory; TESTING.md fast-lane exception) —
// those lanes pass --dist-copy instead of hand-rolling robocopy.
//
// --source defaults to the main checkout (first entry of `git worktree list`).

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { isObjectValue } from '../src/contracts/predicate-primitives.js';

const packageRoot = path.resolve(import.meta.dirname, '..');
const repositoryRoot = path.resolve(packageRoot, '..', '..');

interface SetupArgs {
  source: string | null;
  withDist: boolean;
  distCopy: boolean;
}

function parseArgs(argv: readonly string[]): SetupArgs {
  const args: SetupArgs = { source: null, withDist: false, distCopy: false };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === '--with-dist') {
      args.withDist = true;
    } else if (arg === '--dist-copy') {
      args.distCopy = true;
    } else if (arg === '--source') {
      const value = argv[index + 1];

      if (value === undefined || value.startsWith('--')) throw new Error('--source requires a checkout path.');
      args.source = value;
      index += 1;
    } else {
      throw new Error(
        `Unknown argument: ${arg}. Usage: setup-delegate-worktree.ts [--source <checkout>] [--with-dist] [--dist-copy]`,
      );
    }
  }

  return args;
}

function gitOutput(cwd: string, ...args: readonly string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });

  if (result.error || result.status !== 0)
    throw new Error(`git ${args.join(' ')} failed in ${cwd}: ${result.error?.message ?? `exit ${result.status}`}`);

  return result.stdout;
}

function mainCheckoutPath(): string {
  const porcelain = gitOutput(repositoryRoot, 'worktree', 'list', '--porcelain');
  const first = porcelain.split('\n').find((line) => line.startsWith('worktree '));

  if (!first) throw new Error('No git worktrees found; cannot resolve the main checkout.');

  return first.slice('worktree '.length).trim();
}

function resolveSource(explicit: string | null): string {
  const source = path.resolve(explicit ?? mainCheckoutPath());

  if (source === repositoryRoot)
    throw new Error('The source checkout is this worktree; nothing to link. Run in a delegated worktree.');

  if (!existsSync(path.join(source, 'packages', 'agent')))
    throw new Error(`Source checkout has no packages/agent: ${source}`);

  return source;
}

function headOf(checkoutRoot: string): string {
  return gitOutput(checkoutRoot, 'rev-parse', 'HEAD').trim();
}

// A link (including a dangling junction) counts as present; only ENOENT means absent.
function linkPresent(linkPath: string): boolean {
  try {
    lstatSync(linkPath);

    return true;
  } catch (error: unknown) {
    if (error && isObjectValue(error) && 'code' in error && error.code === 'ENOENT') return false;

    throw error;
  }
}

function describeLink(target: string): string {
  try {
    const stats = lstatSync(target);

    if (!stats.isSymbolicLink()) return 'real directory';

    return 'junction/symlink -> ' + realpathSync(target);
  } catch {
    return 'present (state unreadable)';
  }
}

// Creates a Windows junction (no admin needed) or a POSIX directory symlink.
function createLink(linkPath: string, targetPath: string): void {
  if (process.platform === 'win32') {
    const result = spawnSync('cmd', ['/c', 'mklink', '/J', linkPath, targetPath], {
      encoding: 'utf8',
      windowsHide: true,
    });

    if (result.status !== 0)
      throw new Error(
        `mklink /J failed (cmd exit ${result.status}). A junction may already exist at the link path; ` +
          'remove it with rmdir <link> first.',
      );

    return;
  }

  // POSIX: a plain directory symlink; the target must already exist.
  spawnSync('ln', ['-s', targetPath, linkPath], { encoding: 'utf8' });

  if (!existsSync(linkPath)) throw new Error(`symlink creation failed for ${linkPath}.`);
}

interface StepOutcome {
  name: string;
  ready: boolean;
  detail: string;
}

function ensureDependencyTree(source: string): StepOutcome {
  const name = 'node_modules';
  const linkPath = path.join(packageRoot, name);
  const targetPath = path.join(source, 'packages', 'agent', name);

  if (linkPresent(linkPath)) return { name, ready: true, detail: `already present (${describeLink(linkPath)})` };

  if (!existsSync(targetPath))
    return {
      name,
      ready: false,
      detail: `source has no ${name}: ${targetPath}. Prepare it there first (bun install --frozen-lockfile).`,
    };

  const localLock = readFileSync(path.join(packageRoot, 'bun.lock'));
  const sourceLock = readFileSync(path.join(source, 'packages', 'agent', 'bun.lock'));

  if (!localLock.equals(sourceLock))
    return {
      name,
      ready: false,
      detail:
        'bun.lock differs from the source checkout; the dependency contract fails. ' +
        'Run `bun install --frozen-lockfile` here instead of linking.',
    };

  const started = performance.now();
  createLink(linkPath, targetPath);
  const elapsed = Math.round(performance.now() - started);

  return { name, ready: true, detail: `junctioned in ${elapsed}ms (bun.lock identical)` };
}

function ensureDist(source: string, copy: boolean): StepOutcome {
  const name = 'dist';
  const linkPath = path.join(packageRoot, name);
  const targetPath = path.join(source, 'packages', 'agent', name);

  if (linkPresent(linkPath)) return { name, ready: true, detail: `already present (${describeLink(linkPath)})` };

  if (!existsSync(targetPath))
    return {
      name,
      ready: false,
      detail: `source has no ${name}: ${targetPath}. Build it there, or run \`bun run build:pinned\` here.`,
    };

  const localHead = headOf(packageRoot);
  const sourceHead = headOf(source);

  if (localHead !== sourceHead)
    return {
      name,
      ready: false,
      detail:
        `HEAD differs (local ${localHead.slice(0, 9)} vs source ${sourceHead.slice(0, 9)}); ` +
        `${name} would be stale. Run \`bun run build:pinned\` here instead of linking.`,
    };

  const started = performance.now();

  if (copy) cpSync(targetPath, linkPath, { recursive: true });
  else createLink(linkPath, targetPath);

  const elapsed = Math.round(performance.now() - started);

  return {
    name,
    ready: true,
    detail: copy
      ? `copied in ${elapsed}ms (same-commit guard passed)`
      : `junctioned in ${elapsed}ms (same-commit guard passed)`,
  };
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  let ready = true;

  let source: string;

  try {
    source = resolveSource(args.source);
  } catch (error: unknown) {
    console.error('[setup] source resolution failed: ' + (error instanceof Error ? error.message : String(error)));
    process.exitCode = 1;

    return;
  }

  console.log(`[setup] worktree: ${packageRoot}`);
  console.log(`[setup] source checkout: ${source}`);

  for (const outcome of [
    ensureDependencyTree(source),
    ...(args.withDist || args.distCopy ? [ensureDist(source, args.distCopy)] : []),
  ]) {
    console.log(`[setup] ${outcome.name}: ${outcome.ready ? 'ready' : 'REFUSED'} - ${outcome.detail}`);
    ready = ready && outcome.ready;
  }

  if (!ready) {
    console.log('[setup] one or more steps refused; the listed manual alternative is authoritative.');
    process.exitCode = 1;
  }
}

main();
