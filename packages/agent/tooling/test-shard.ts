// Parallel multi-file test runner (developer iteration only; the canonical
// gate remains the sequential pinned suite). Bun runs test files in ONE
// invocation sequentially, so this spawns one `bun test` process per shard.
// Usage: bun tooling/test-shard.ts [--jobs N] <test-files...>
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

interface WorkerResult {
  label: string;
  stdout: string;
  stderr: string;
  code: number;
}

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);

let jobs = 4;

const jobsIndex = argv.indexOf('--jobs');

if (jobsIndex >= 0) {
  jobs = Number.parseInt(argv[jobsIndex + 1] ?? '4', 10);
  argv.splice(jobsIndex, 2);
}

const files = argv;

if (!Number.isInteger(jobs) || jobs < 1 || files.length === 0) {
  console.error('usage: test-shard.ts [--jobs N] <test-files...>');
  process.exit(2);
}

const workers: string[][] = Array.from({ length: Math.min(jobs, files.length) }, () => []);

files.forEach((file, i) => {
  const worker = workers[i % workers.length];

  if (worker) worker.push(file);
});

async function runWorker(workerFiles: string[], index: number): Promise<WorkerResult> {
  const proc = Bun.spawn(['bun', 'bin/bun.ts', 'test', '--timeout', '5000', ...workerFiles], {
    cwd: packageRoot,
    stdout: 'pipe',
    stderr: 'pipe',
  });

  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);

  return { label: `shard ${index + 1}/${workers.length}: ${workerFiles.join(', ')}`, stdout, stderr, code };
}

const results = await Promise.all(workers.map((w, i) => runWorker(w, i)));

let failed = false;

for (const r of results) {
  console.log(`=== ${r.label} (exit ${r.code}) ===`);

  if (r.stdout) process.stdout.write(r.stdout);

  if (r.stderr) process.stderr.write(r.stderr);

  if (r.code !== 0) failed = true;
}

process.exit(failed ? 1 : 0);
