// Profiling helpers (speed plan S7). Two modes:
//   bun tooling/profile-workload.ts fn <module-path> <export-name> [json-args...]
//     Calls the exported function inside bun:jsc `profile()` and prints the
//     sampling profiler's markdown top-functions table plus tier breakdown.
//     Scoped, in-process sampling - no CLI --cpu-prof signal flood across
//     subprocess waits (the failure mode that hung suite-level profiling).
//   bun tooling/profile-workload.ts junit <junit-xml-path>
//     Parses a junit reporter XML (`bun test --reporter=junit`) and prints
//     per-test durations sorted descending plus the total.
import { profile } from 'bun:jsc';
import { pathToFileURL } from 'node:url';
import { isFunctionValue } from '../src/contracts/predicate-primitives.ts';

const [mode, ...rest] = process.argv.slice(2);

if (mode === 'fn') {
  const [modulePath, exportName, ...argTexts] = rest;

  if (!modulePath || !exportName) {
    console.error('usage: profile-workload.ts fn <module-path> <export-name> [json-args...]');
    process.exit(2);
  }

  // SAFETY: CLI JSON args are parsed values by construction; target export validates its own inputs.
  const args = argTexts.map((text) => JSON.parse(text) as unknown);

  // SAFETY: CLI-specified module namespace; export presence checked below.
  /* oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type */
  const mod = (await import(pathToFileURL(modulePath).href)) as Record<string, unknown>;

  const fn = mod[exportName];

  if (!isFunctionValue(fn)) {
    console.error(`export ${exportName} is not a function in ${modulePath}`);
    process.exit(2);
  }

  const result = await profile(() => {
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
    console.error('usage: profile-workload.ts junit <junit-xml-path>');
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
} else {
  console.error(`unknown mode: ${mode ?? ''} (expected 'fn' or 'junit')`);
  process.exit(2);
}
