import { mkdtempSync, readdirSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import manifest from '../../package.json' with { type: 'json' };
import { cliMetadataResult } from '../../bin/cli-metadata.ts';
import { entryFile, root } from './scope-cli-fixture.ts';
import { runBoundedSubprocess, subprocessFailure } from './bounded-subprocess.ts';

const record = z.record(z.string(), z.json());

type Help = z.infer<typeof record>;

const metadata = (args: string[]) => record.parse(cliMetadataResult(args, manifest));
const strings = z.array(z.string());

const kinds = z
  .array(
    z.object({
      kind: z.string(),
      routes: z.array(z.object({ mode: z.string(), basis: z.string().optional() }).catchall(z.json())).nonempty(),
    }),
  )
  .nonempty();

export function helpMatrix() {
  const cases: { args: string[]; executable: string; expected: Help }[] = [];

  function add(args: string[], executable = entryFile, canonical = args) {
    const expected = metadata(canonical);
    cases.push({ args, executable, expected });

    return expected;
  }

  const rootHelp = add(['--help']);
  const synonyms = [add(['help']), add(['help', '--help'])];
  const commands = strings.parse(rootHelp.commands);
  const canonical = new Map<string, Help>();
  const nested = new Map<string, string[][]>();
  const selectors: { value: Help; fields: Help }[] = [];

  for (const command of commands.filter((name) => name !== 'help')) {
    const prefix = [command, '--help'];
    const result = add(prefix);
    canonical.set(command, result);
    const routes: string[][] = [];

    if (command === 'run' || command === 'development-controller') {
      for (const mode of strings.parse(result.modes)) {
        const args = [...prefix, mode];
        const key = mode === 'task-source' || command === 'development-controller' ? 'mode' : 'selector';
        selectors.push({ value: add(args), fields: { command, [key]: mode } });
        routes.push(args);
      }
    }

    if (command === 'reconcile-artifacts') {
      for (const { kind, routes: items } of kinds.parse(result.kinds)) {
        selectors.push({ value: add([...prefix, kind]), fields: { kind } });

        for (const route of items) {
          const args = [...prefix, kind, route.mode, ...(route.basis ? [route.basis] : [])];
          const fields: Help = { kind, mode: route.mode };

          for (const key of ['basis', 'options', 'required', 'optional', 'conflicts', 'conditionalGroups']) {
            const value = route[key];

            if (value !== undefined) fields[key] = value;
          }

          selectors.push({ value: add(args), fields });
          routes.push(args);
        }
      }
    }

    nested.set(command, routes);
  }

  const aliases = z
    .array(z.object({ primary: z.boolean(), name: z.string(), command: z.string().optional() }))
    .parse(rootHelp.aliases)
    .filter((item) => !item.primary)
    .map(({ name, command }) => {
      const target = Object.entries(manifest.bin).find(([bin]) => bin === name)?.[1];
      const expected = command && canonical.get(command);

      if (!command || !target || !expected) throw new Error('Unresolved CLI alias ' + name);
      const first = nested.get(command)?.[0];

      return {
        name,
        canonical: expected,
        alias: add([name, '--help']),
        direct: add(['--help'], path.join(root, target), [command, '--help']),
        nested: first ? { alias: add([name, ...first.slice(1)]), canonical: metadata(first) } : undefined,
      };
    });

  return {
    rootHelp,
    synonyms,
    commands,
    canonical,
    selectors,
    aliases,
    cases,
    nestedRoutes: [...nested.values()].flat(),
  };
}

export async function runHelp({ args, executable }: ReturnType<typeof helpMatrix>['cases'][number]) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'vida-cli-help-'));
  const start = performance.now();

  try {
    const child = await runBoundedSubprocess(process.execPath, ['--no-env-file', '--no-install', executable, ...args], {
      cwd,
      env: { PATH: process.env.PATH ?? '' },
      timeoutMs: 2000,
      stdoutLimitBytes: 1024 * 1024,
    });

    const elapsed = performance.now() - start;

    if (
      !child.closeObserved ||
      child.childError !== null ||
      child.timedOut ||
      child.signal !== null ||
      child.exitCode !== 0 ||
      child.stderrTruncated ||
      child.stdoutTruncated
    )
      throw new Error(subprocessFailure(args.join(' '), child));

    const result = {
      elapsed,
      stderr: child.stderr.toString(),
      value: record.parse(JSON.parse(child.stdout.toString())),
      entries: readdirSync(cwd),
    };

    if (!result.entries.length) rmdirSync(cwd);
    else throw new Error('CLI help changed ' + cwd);

    return result;
  } catch (error) {
    console.error('Retained CLI help fixture', cwd);
    throw error;
  }
}
