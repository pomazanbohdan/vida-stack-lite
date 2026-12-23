// Profiling helpers (speed plan S7). Three modes:
//   bun tooling/profile-workload.ts fn <module-path> <export-name> [json-args...]
//     Calls the exported function inside bun:jsc `profile()` and prints the
//     sampling profiler's markdown top-functions table plus tier breakdown.
//     Scoped, in-process sampling - no CLI --cpu-prof signal flood across
//     subprocess waits (the failure mode that hung suite-level profiling).
//   bun tooling/profile-workload.ts junit <junit-xml-path>
//     Parses a junit reporter XML (`bun test --reporter=junit`) and prints
//     per-test durations sorted descending plus the total.
//   bun tooling/profile-workload.ts timings <junit-xml-path...> <out-json-path>
//     Generates a `bun test --timings` scheduling file from junit reporter
//     inputs: sums per-testcase durations per test file and writes
//     {version:1, files:{<package-relative posix path>: <ms>}} with sorted
//     keys. Bun reads this file (never writes it back) to balance shard and
//     parallel scheduling, slowest files first.
import { profile } from 'bun:jsc';
import { pathToFileURL } from 'node:url';
import { isFunctionValue } from '../src/contracts/predicate-primitives.ts';

async function main(): Promise<void> {
  const [mode, ...rest] = process.argv.slice(2);

  if (mode === 'fn') {
    const [modulePath, exportName, ...argTexts] = rest;

    if (!modulePath || !exportName) {
      await Bun.write(Bun.stderr, 'usage: profile-workload.ts fn <module-path> <export-name> [json-args...]\n');
      process.exit(2);
    }

    // SAFETY: CLI JSON args are parsed values by construction; target export validates its own inputs.
    const args = argTexts.map((text) => JSON.parse(text) as unknown);

    // SAFETY: CLI-specified module namespace; export presence checked below.
    /* oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type */
    const mod = (await import(pathToFileURL(modulePath).href)) as Record<string, unknown>;

    const fn = mod[exportName];

    if (!isFunctionValue(fn)) {
      await Bun.write(Bun.stderr, `export ${exportName} is not a function in ${modulePath}\n`);
      process.exit(2);
    }

    const result = profile(() => {
      // SAFETY: export verified callable above; its return value is intentionally discarded.
      (fn as (...a: unknown[]) => never)(...args);
    });

    // SAFETY: bun:jsc profile(fn) resolves to {functions, bytecodes, stackTraces} on this runtime (probed).
    const report = result as { functions?: string; bytecodes?: string };

    if (report.functions) console.log(report.functions);

    if (report.bytecodes) console.log(report.bytecodes);
  } else if (mode === 'junit') {
    const [xmlPath] = rest;

    if (!xmlPath) {
      await Bun.write(Bun.stderr, 'usage: profile-workload.ts junit <junit-xml-path>\n');
      process.exit(2);
    }

    const xml = await Bun.file(xmlPath).text();

    const cases = [...xml.matchAll(/<testcase\b([^>]*)>/g)].map((m) => {
      const attrs = m[1] ?? '';
      const time = /time="([0-9.]+)"/.exec(attrs)?.[1] ?? '0';
      const name = /name="([^"]*)"/.exec(attrs)?.[1] ?? '';
      const classname = /classname="([^"]*)"/.exec(attrs)?.[1] ?? '';

      return { name: classname ? `${classname} > ${name}` : name, t: Number.parseFloat(time) };
    });

    cases.sort((a, b) => b.t - a.t);

    console.log(`cases=${cases.length} total_s=${cases.reduce((a, c) => a + c.t, 0).toFixed(2)}`);

    for (const c of cases.slice(0, 20)) console.log(`${c.t.toFixed(3)}s ${c.name}`);
  } else if (mode === 'timings') {
    const inputs = [...rest];
    const outPath = inputs.pop();

    if (inputs.length === 0 || !outPath) {
      await Bun.write(Bun.stderr, 'usage: profile-workload.ts timings <junit-xml-path...> <out-json-path>\n');
      process.exit(2);
    }

    const secondsPerFile = new Map<string, number>();

    for (const xmlPath of inputs) {
      const xml = await Bun.file(xmlPath).text();

      for (const m of xml.matchAll(/<testcase\b([^>]*)>/g)) {
        const attrs = m[1] ?? '';
        // Bun 1.4.5 junit XML carries classname="" and identifies the file via
        // the `file` attribute (windows separators); classname kept as fallback.
        const time = /time="([0-9.]+)"/.exec(attrs)?.[1] ?? '0';
        const file = /file="([^"]*)"/.exec(attrs)?.[1] ?? '';
        const classname = /classname="([^"]*)"/.exec(attrs)?.[1] ?? '';
        const raw = file || classname;

        if (!raw) {
          console.error(`timings: testcase without file/classname in ${xmlPath} - skipped`);
          continue;
        }

        const key = raw.replace(/\\/g, '/').replace(/^\.\//, '');
        secondsPerFile.set(key, (secondsPerFile.get(key) ?? 0) + Number.parseFloat(time));
      }
    }

    const files: Record<string, number> = {};

    for (const key of [...secondsPerFile.keys()].sort()) {
      files[key] = Math.round((secondsPerFile.get(key) ?? 0) * 1000);
    }

    if (Object.keys(files).length === 0) {
      await Bun.write(Bun.stderr, `timings: no testcases found in: ${inputs.join(', ')}\n`);
      process.exit(1);
    }

    await Bun.write(outPath, `${JSON.stringify({ version: 1, files })}\n`);
    console.log(`timings: ${Object.keys(files).length} file(s) -> ${outPath}`);
  } else {
    console.error(`unknown mode: ${mode ?? ''} (expected 'fn', 'junit' or 'timings')`);
    process.exitCode = 2;
  }
}

if (import.meta.main) await main();
