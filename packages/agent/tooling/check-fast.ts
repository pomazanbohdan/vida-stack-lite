// Parallel twin of the sequential `bun check` chain in check:fast:pinned.
// Runs the four project typechecks concurrently; prints buffered output in
// project order and exits nonzero if any leg fails. Optional CLI args override
// the project list (used only to exercise the failure path in tests).
const projects =
  process.argv.length > 2
    ? process.argv.slice(2)
    : ['tsconfig.json', 'bin/tsconfig.json', 'tooling/tsconfig.json', 'tests/tsconfig.json'];

const results = await Promise.all(
  projects.map(async (project) => {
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
  }),
);

let failed = false;

for (const r of results) {
  if (r.stdout) process.stdout.write(r.stdout);

  if (r.stderr) process.stderr.write(r.stderr);

  if (r.code !== 0) {
    failed = true;
    console.error(`check-fast: ${r.project} exited ${r.code}`);
  }
}

process.exit(failed ? 1 : 0);
