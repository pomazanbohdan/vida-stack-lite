import fs from 'node:fs/promises';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isObjectValue } from '../src/contracts/predicate-primitives.js';

const scratchDirectories = ['.agent/work', '.lane-scratch', '.tmp', 'packages/agent/.tmp'];
const scratchByteLimit = 256 * 1024 * 1024;
const scratchRecentTotalByteLimit = 512 * 1024 * 1024;
const scratchTotalByteLimit = 4 * 1024 * 1024 * 1024;
const scratchActivityWindowMs = 7 * 24 * 60 * 60 * 1000;
const stagedScratch = /(?:^|\/)(?:node_modules|\.tmp|\.pack-inspect|\.lane-scratch)(?:\/|$)|\.(?:tmp|log)$/iu;
const stagedPackageOutput = /^(?:packages\/[^/]+\/)?(?:dist|coverage)(?:\/|$)/iu;
const stagedWorkBuild = /^\.agent\/work\/.*\.(?:exe|zip|tar|tar\.gz|tgz|bundle)$/isu;

const stagedReleaseArchive =
  /(?:^|\/)(?:archive\.tgz|sdk\.tgz|publication\.tgz|vida-agent-[^/]*\.tgz|[^/]+\.exe|native-transport\/[^/]+\.zip)$/iu;

const cacheVersion = /^\d+\.\d+\.\d+$/u;

function scratchDirectory(root: string, relativePath: string): string | undefined {
  let current = root;

  for (const segment of relativePath.split('/')) {
    current = path.join(current, segment);

    if (!lstatSync(current, { throwIfNoEntry: false })?.isDirectory()) return undefined;
  }

  return current;
}

// A concurrent writer may remove a directory between lstat and readdir.
function listPresent(directory: string): string[] {
  try {
    return readdirSync(directory);
  } catch (error) {
    if (error && isObjectValue(error) && 'code' in error && error.code === 'ENOENT') return [];

    throw error;
  }
}

function assertPackageArtifactsRetired(root: string): void {
  const packages = scratchDirectory(root, 'packages');

  if (packages === undefined) return;

  for (const entry of readdirSync(packages, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;

    const packageRoot = path.join(packages, entry.name);

    if (!lstatSync(path.join(packageRoot, 'package.json'), { throwIfNoEntry: false })?.isFile()) continue;

    for (const name of ['dist', '.pack-inspect']) {
      const output = path.join(packageRoot, name);

      if (lstatSync(output, { throwIfNoEntry: false })?.isDirectory() && listPresent(output).length > 0)
        throw new Error(
          `Local generated output must be cleaned before committing: packages/${entry.name}/${name}. Use the package's cleanup command.`,
        );
    }

    const cache = scratchDirectory(root, `packages/.tmp/vida-bun-cache/${entry.name}`);
    const pinFile = path.join(packageRoot, '.bun-version');

    if (cache === undefined || !lstatSync(pinFile, { throwIfNoEntry: false })?.isFile()) continue;

    const pin = readFileSync(pinFile, 'utf8').trim();

    const obsolete = readdirSync(cache, { withFileTypes: true }).find(
      (candidate) => candidate.isDirectory() && cacheVersion.test(candidate.name) && candidate.name !== pin,
    );

    if (obsolete !== undefined)
      throw new Error(
        `Retire the obsolete Bun cache before committing: packages/.tmp/vida-bun-cache/${entry.name}/${obsolete.name} (current pin: ${pin}).`,
      );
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

function scratchUsage() {
  let total = 0;
  let largest = 0;
  let entry = '';

  return {
    add(name: string, bytes: number) {
      total += bytes;

      if (bytes > largest || (bytes === largest && name < entry)) {
        largest = bytes;
        entry = name;
      }
    },
    check(label: string, limit: number) {
      if (!(total > limit)) return;
      const excess = total - limit;
      throw new Error(
        `Temporary artifact budget exceeded: ${label} ${total} bytes (limit ${limit}). ` +
          `Budget over by ${excess} ${excess === 1 ? 'byte' : 'bytes'}, largest entry ${JSON.stringify(entry)} (${largest} bytes). ` +
          'Archive or retire closed runs through their owner.',
      );
    },
  };
}

function assertScratchBudget(
  root: string,
  limits: { byteLimit: number; recentTotalByteLimit: number; totalByteLimit: number; activeSince: number },
): void {
  const recent = scratchUsage();
  const all = scratchUsage();

  for (const relative of scratchDirectories) {
    const directory = scratchDirectory(root, relative);

    if (directory === undefined) continue;

    for (const name of listPresent(directory)) {
      const size = measureScratch(path.join(directory, name), limits.activeSince);

      if (size.recent > limits.byteLimit)
        throw new Error(
          `Temporary artifact budget exceeded: ${relative}/${name} gained more than ${limits.byteLimit} bytes of recent files. Retire regenerable scratch through its owner before committing.`,
        );

      const entry = relative + '/' + name;
      recent.add(entry, size.recent);
      all.add(entry, size.total);
    }
  }

  recent.check('recent scratch files total', limits.recentTotalByteLimit);
  all.check('all scratch directories total', limits.totalByteLimit);
}

export function assertNoStagedArtifacts(stagedPaths: readonly string[]): void {
  const staged = stagedPaths.find(
    (file) =>
      stagedScratch.test(file) ||
      stagedPackageOutput.test(file) ||
      stagedWorkBuild.test(file) ||
      stagedReleaseArchive.test(file),
  );

  if (staged !== undefined) throw new Error(`Generated artifact is staged: ${staged}. Remove it from the Git index.`);
}

export function assertTemporaryArtifactBudget(
  root: string,
  {
    stagedPaths = [],
    byteLimit = scratchByteLimit,
    recentTotalByteLimit = scratchRecentTotalByteLimit,
    totalByteLimit = scratchTotalByteLimit,
    activeSince = Date.now() - scratchActivityWindowMs,
  }: {
    stagedPaths?: readonly string[];
    byteLimit?: number;
    recentTotalByteLimit?: number;
    totalByteLimit?: number;
    activeSince?: number;
  } = {},
): void {
  assertNoStagedArtifacts(stagedPaths);
  assertPackageArtifactsRetired(root);

  assertScratchBudget(root, { byteLimit, recentTotalByteLimit, totalByteLimit, activeSince });
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);

  if (args.length > 1 || (args.length === 1 && args[0] !== '--dist-only')) {
    throw new Error('Usage: clean.ts [--dist-only]');
  }

  const rootPath = await fs.realpath(fileURLToPath(new URL('..', import.meta.url)));
  const generatedDirectories = args.length ? ['dist'] : ['dist', 'coverage', '.pack-inspect'];

  for (const name of generatedDirectories) {
    const target = path.join(rootPath, name);

    try {
      let stats;

      try {
        stats = await fs.lstat(target);
      } catch (error) {
        if (error && isObjectValue(error) && 'code' in error && error.code === 'ENOENT') continue;

        throw error;
      }

      if (!stats.isDirectory() || stats.isSymbolicLink()) throw new Error(name + ' is not a real directory');

      let resolved;

      try {
        resolved = await fs.realpath(target);
      } catch (error) {
        if (error && isObjectValue(error) && 'code' in error && error.code === 'ENOENT') continue;

        throw error;
      }

      if (path.relative(rootPath, resolved) !== name) throw new Error('out-of-root cleanup target: ' + resolved);
      await fs.rm(resolved, { recursive: true, force: true });
    } catch (error) {
      console.error(
        'candidate clean failed for ' + name + ': ' + (error instanceof Error ? error.message : String(error)),
      );
      process.exitCode = 1;
    }
  }
}

if (import.meta.main) await main();
