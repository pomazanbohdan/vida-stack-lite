#!/usr/bin/env bun
import { readFileSync, lstatSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { readStandalonePackage, resolvePinnedBun, runPinnedBun } from './bun.ts';
import {
  cliMetadataResult,
  cliErrorResult,
  cliCommandEntrypoint,
  isInstallCheckCommand,
  resolveCliCommand,
  type CliManifest,
} from './cli-metadata.ts';
import { instructionSections } from './instruction-sections.ts';
import { cliCommandContracts } from './cli-command-contracts.ts';
import { isObjectValue, isStringValue } from '../src/contracts/predicate-primitives.ts';

function isStringMap(value: unknown): value is Record<string, string> {
  if (value === null || !isObjectValue(value) || Array.isArray(value)) return false;

  return Object.values(value).every((entry) => isStringValue(entry));
}

function isCliPackageManifest(value: unknown): value is CliManifest & { name: string; version: string } {
  return (
    value !== null &&
    isObjectValue(value) &&
    !Array.isArray(value) &&
    'name' in value &&
    isStringValue(value.name) &&
    'version' in value &&
    isStringValue(value.version) &&
    (!('bin' in value) || isStringMap(value.bin))
  );
}

function cliContext() {
  const embedded = readStandalonePackage();
  const packageRoot = embedded?.root ?? realpathSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));

  const manifest: unknown =
    embedded?.manifest ?? JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));

  if (!isCliPackageManifest(manifest)) throw new Error('CLI package manifest is invalid');

  return { embedded, packageRoot, manifest };
}

const output = (value: unknown): void => {
  process.stdout.write(`${JSON.stringify(value)}\n`);
};

function editDistance(left: string, right: string): number {
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index);

  for (let i = 1; i <= left.length; i += 1) {
    let diagonal = previous[0];

    if (diagonal === undefined) throw new Error('edit distance state is incomplete');

    previous[0] = i;

    for (let j = 1; j <= right.length; j += 1) {
      const saved = previous[j];
      const leftDistance = previous[j - 1];

      if (saved === undefined || leftDistance === undefined) throw new Error('edit distance state is incomplete');

      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      previous[j] = Math.min(saved + 1, leftDistance + 1, diagonal + cost);
      diagonal = saved;
    }
  }

  const distance = previous[right.length];

  if (distance === undefined) throw new Error('edit distance state is incomplete');

  return distance;
}

function nearestInstructionName(target: string, names: readonly string[]): string | undefined {
  let best: string | undefined;
  let bestDistance = Number.MAX_SAFE_INTEGER;
  const lengthLimit = Math.max(6, Math.floor(target.length / 4));

  for (const name of names) {
    if (Math.abs(name.length - target.length) > lengthLimit) continue;
    const distance = editDistance(target, name);

    if (distance < bestDistance || (distance === bestDistance && best !== undefined && name < best)) {
      bestDistance = distance;
      best = name;
    }
  }

  const allowed = Math.max(3, Math.floor(target.length / 4));

  return best !== undefined && bestDistance <= allowed ? best : undefined;
}

interface InstructionErrorDetails {
  instruction: string;
  path: string;
  instructions: string[];
  nearest?: string;
}

function instructionNotFound(name: string, target: string, instructions: readonly string[]) {
  const nearest = nearestInstructionName(name, instructions);

  const instructionErrorDetails: InstructionErrorDetails = {
    instruction: name,
    path: target,
    instructions: [...instructions],
  };

  if (nearest !== undefined) Object.assign(instructionErrorDetails, { nearest });

  return Object.assign(new Error(`instruction not found: ${name}; valid instructions: ${instructions.join(', ')}`), {
    cliCode: 'INSTRUCTION_NOT_FOUND',
    details: instructionErrorDetails,
  });
}

function instructionName(args: readonly string[]) {
  const option = cliCommandContracts.instructions.options[0];

  if (!option) throw new Error('instructions option declaration is unavailable');

  if (args[0] !== option.name || args.length !== option.arity + 1)
    throw new Error('instructions requires its declared option');
  const name = args[1];

  if (!isStringValue(name) || !/^[a-z][a-z0-9-]*(?:\.md)?$/.test(name)) throw new Error('invalid instruction name');

  return name.endsWith('.md') ? name.slice(0, -3) : name;
}

function assertInstructionFile(directory: string, name: string, target: string) {
  let stat;

  try {
    stat = lstatSync(target);
  } catch (error) {
    if ((!isObjectValue(error) || error === null) && typeof error !== 'function') throw error;

    if (!('code' in error) || error.code !== 'ENOENT') throw error;

    const instructions = readdirSync(directory)
      .filter((entry) => entry.endsWith('.md'))
      .map((entry) => entry.slice(0, -3))
      .sort();

    throw instructionNotFound(name, target, instructions);
  }

  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('instruction must be a package-owned regular file');
}

function instructionSection(source: string, section: string) {
  const sections = instructionSections(source);

  if (section === 'list') return { sections: [...sections.keys()] };
  const content = sections.get(section);

  if (!content) throw new Error('unknown instruction section; use --section list');

  return { section, content };
}

function instructionResult({ packageRoot, manifest }: ReturnType<typeof cliContext>, args: readonly string[]) {
  const section = args[3];
  const selected = args.length === 4 && args[2] === '--section' && !!section;
  const name = instructionName(selected ? args.slice(0, 2) : args);
  const directory = path.join(packageRoot, 'instructions');
  const target = path.join(directory, name + '.md');
  assertInstructionFile(directory, name, target);

  if (selected) {
    return {
      schema: 'VidaAgentInstructionSection/v1',
      instruction: name,
      ...instructionSection(readFileSync(target, 'utf8'), section),
    };
  }

  return { schema: 'VidaAgentInstruction/v1', package: manifest.name, version: manifest.version, path: target };
}

function commandArguments(args: readonly string[]): string[] {
  const normalized = [...args];

  for (let index = 0; index < normalized.length - 1; index++) {
    const projectArgument = normalized[index + 1];

    if (normalized[index] === '--project-root' && projectArgument !== undefined && path.isAbsolute(projectArgument))
      normalized[index + 1] = path.resolve(projectArgument);
  }

  return normalized;
}

function forwardPublicCommand(
  { embedded, packageRoot }: ReturnType<typeof cliContext>,
  command: string,
  suppliedArgs: readonly string[],
) {
  const args = commandArguments(suppliedArgs);
  const entrypoint = path.join(packageRoot, 'bin', cliCommandEntrypoint(command));

  if (embedded) {
    return runPinnedBun([entrypoint, ...args], {
      root: packageRoot,
      cwd: process.cwd(),
      executable: embedded.executable,
      inheritProcessGroup: command === 'clean-init',
    });
  } else {
    const childArgs = ['reconcile-artifacts', 'documentation-clear', 'development-controller'].includes(command)
      ? [path.join(packageRoot, 'bin', 'bun.ts'), entrypoint, ...args]
      : [entrypoint, ...args];

    const result = spawnSync(process.execPath, childArgs, {
      cwd: process.cwd(),
      env: process.env,
      stdio: 'inherit',
      windowsHide: true,
    });

    if (result.error) throw result.error;

    return result.status ?? 1;
  }
}

function commandRoute(command: string, args: readonly string[], embedded: boolean) {
  if (command === 'instructions') return 'instructions';

  if (embedded && isInstallCheckCommand(command, args)) return 'install-check';

  if (command === 'work-item' && !embedded) return 'work-item';

  if (command === 'run' && args[0] === '--recover-issued-source-report') {
    if (args[1] !== 'true') throw new Error('Issued Source report recovery requires its exact separate signal');

    return embedded ? 'forward-recovery' : 'local-recovery';
  }

  return 'forward';
}

export async function main({
  args: suppliedArgs = process.argv.slice(2),
  exit = process,
}: {
  args?: readonly string[];
  exit?: Partial<Pick<NodeJS.Process, 'exitCode'>>;
} = {}): Promise<void> {
  const context = cliContext();
  const [suppliedCommand = '', ...args] = suppliedArgs;

  try {
    if (!context.embedded) resolvePinnedBun({ root: context.packageRoot, executable: process.execPath });
    const metadata = cliMetadataResult([suppliedCommand, ...args], context.manifest);

    if (metadata) {
      output(metadata);

      return;
    }

    const command = resolveCliCommand(suppliedCommand, context.manifest);
    const route = commandRoute(command, args, Boolean(context.embedded));

    if (route === 'instructions') output(instructionResult(context, args));
    else if (route === 'install-check') {
      const { install } = await import('./install.ts');
      output(install(args));
    } else if (route === 'work-item') {
      const { runWorkItemCommand, workItemExitCode } = await import('./work-item.ts');
      const result = await runWorkItemCommand(args);
      output(result);
      exit.exitCode = workItemExitCode(result);
    } else if (route === 'local-recovery') {
      const { recoverIssuedSourceReport } = await import('./recover-issued-source-report.ts');
      output(recoverIssuedSourceReport(commandArguments(args.slice(2))));
    } else {
      const target = route === 'forward-recovery' ? 'recover-issued-source-report' : command;
      exit.exitCode = forwardPublicCommand(context, target, args);
    }
  } catch (error: unknown) {
    process.stderr.write(`${JSON.stringify(cliErrorResult(error))}\n`);
    exit.exitCode = 1;
  }
}

if (
  import.meta.main ||
  process.env.VIDA_STANDALONE_ROOT !== undefined ||
  process.env.VIDA_STANDALONE_EXECUTABLE !== undefined
)
  await main();
else cliContext();
