// Parallel twin of the sequential `bun check` chain in check:fast:pinned.
// Runs the four project typechecks concurrently by default; prints buffered
// output in project order and exits nonzero if any leg fails. Optional CLI
// args override the project list (used only to exercise the failure path in
// tests). `--serial` (or CHECK_FAST_SERIAL=1) runs legs one at a time for
// low-memory hosts (TESTING.md memory admission, 4-8 GiB band): same checks,
// same output order, lower peak memory at higher wall time.
interface ProjectResult {
  project: string;
  stdout: string;
  stderr: string;
  code: number;
}

async function runProject(project: string): Promise<ProjectResult> {
  const proc = Bun.spawn(['bun', 'check', '--no-script', '--project', project, '--no-pretty'], {
    stdout: 'pipe',
    stderr: 'pipe',
  });

  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);

  return { project, stdout, stderr, code };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const serial = argv.includes('--serial') || process.env.CHECK_FAST_SERIAL === '1';

  const projects =
    argv.filter((arg) => arg !== '--serial').length > 0
      ? argv.filter((arg) => arg !== '--serial')
      : ['tsconfig.json', 'bin/tsconfig.json', 'tooling/tsconfig.json', 'tests/tsconfig.json'];

  const results: ProjectResult[] = [];

  if (serial) {
    for (const project of projects) results.push(await runProject(project));
  } else {
    results.push(...(await Promise.all(projects.map((project) => runProject(project)))));
  }

  let failed = false;

  for (const r of results) {
    if (r.stdout) process.stdout.write(r.stdout);

    if (r.stderr) process.stderr.write(r.stderr);

    if (r.code !== 0) {
      failed = true;
      console.error(`check-fast: ${r.project} exited ${r.code}`);
    }
  }

  process.exitCode = failed ? 1 : 0;
}

if (import.meta.main) await main();
