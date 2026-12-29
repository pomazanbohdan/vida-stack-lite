import { initUsage, parseInitArguments, type InitOptions } from './cli-command-contracts.ts';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeProjectFromBundle } from './init-core.ts';
import { readCliErrorProperty } from './cli-error-properties.ts';
import {
  initializationRequestForSetup,
  mergeSetupInput,
  readSetupInput,
  resolveCliSetup,
  SetupInputError,
  setupExitCode,
} from './init-cli-input.ts';
import type { SetupPromptPort } from './init-prompt.ts';
import { isNumberValue, isStringValue } from '../src/contracts/predicate-primitives.ts';

type InitializationRequest = Parameters<typeof initializeProjectFromBundle>[0];

interface InitIo {
  log(message: string): void;
  error(message: unknown): void;
}

type InitExit = Pick<NodeJS.Process, 'exitCode'>;

type InitDelegate = (args: string[]) => number;

type InitializationResult = Awaited<ReturnType<typeof initializeProjectFromBundle>>;

type InitInitializer = (request: InitializationRequest) => InitializationResult | Promise<InitializationResult>;

const isBunRuntime = typeof Bun !== 'undefined';
const bundleRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function initializeProject(
  request: InitializationRequest,
): Promise<Awaited<ReturnType<typeof initializeProjectFromBundle>>> {
  return initializeProjectFromBundle(request, bundleRoot);
}

function legacyInitializationRequest(values: InitOptions): InitializationRequest {
  const projectRoot = requiredInitOption(values['--project-root']);
  const repository = requiredInitOption(values['--repository']);

  if (!values.projects.length) throw new Error('Projects must be a non-empty explicit project mapping set');

  const request: InitializationRequest = {
    projectRoot,
    repository,
    projectMappings: values.projects,
  };

  if (values.reconcileExisting) Object.assign(request, { reconcileExisting: true });

  return request;
}

function requiredInitOption(value: string | undefined): string {
  if (!isStringValue(value)) throw new Error(initUsage);

  return value;
}

function reportInitFailure(error: unknown, io: InitIo, exit: InitExit, preserveExitCode: boolean): void {
  io.error(readCliErrorProperty(error, 'message'));
  const code = preserveExitCode ? readCliErrorProperty(error, 'exitCode') : 1;
  exit.exitCode = preserveExitCode && isNumberValue(code) ? code : 1;
}

interface RunCliOptions {
  args: string[];
  io: InitIo;
  exit: InitExit;
}

async function runNodeCli({ args, io, exit, delegate }: RunNodeCliOptions): Promise<void> {
  try {
    const runPinnedBun = delegate ?? (await import('./bun.ts')).runPinnedBun;
    exit.exitCode = runPinnedBun([fileURLToPath(import.meta.url), ...args]);
  } catch (error: unknown) {
    reportInitFailure(error, io, exit, true);
  }
}

interface RunNodeCliOptions extends RunCliOptions {
  delegate?: InitDelegate | undefined;
}

interface RunBunCliOptions extends RunCliOptions {
  initialize: InitInitializer;
  setupPort?: SetupPromptPort | undefined;
}

function setupFile(values: InitOptions): string | undefined {
  if (values['--product-model'] !== undefined && values['--input'] !== undefined) {
    throw new SetupInputError('explicit_value_changed', '/input', 'Choose either --product-model or --input.');
  }

  return values['--product-model'] ?? values['--input'];
}

async function dispatchInitialization({ args, io, exit, initialize, setupPort }: RunBunCliOptions): Promise<void> {
  const values = parseInitArguments(args);

  if (!values) throw new Error(initUsage);
  const file = setupFile(values);
  let request: InitializationRequest;

  if (values['--repository'] !== undefined || values.projects.length) {
    if (file !== undefined)
      throw new SetupInputError(
        'explicit_value_changed',
        '/model',
        'Do not mix legacy repository/project flags with a model input file.',
      );
    request = legacyInitializationRequest(values);
  } else {
    const draft = mergeSetupInput(file === undefined ? {} : readSetupInput(file), {
      projectRoot: values['--project-root'],
      reconcile: values.reconcileExisting,
    });

    const resolved = await resolveCliSetup(draft, setupPort);

    if (resolved.status !== 'ready') {
      io.log(JSON.stringify(resolved));
      exit.exitCode = setupExitCode(resolved) ?? 1;

      return;
    }

    request = initializationRequestForSetup(resolved.input);
  }

  io.log(JSON.stringify(await initialize(request)));
}

function runBunCli(options: RunBunCliOptions): Promise<void> {
  return dispatchInitialization(options).catch((error: unknown) => {
    const { io, exit } = options;

    if (error instanceof SetupInputError) {
      io.log(JSON.stringify(error.result));
      exit.exitCode = 1;
    } else reportInitFailure(error, io, exit, false);
  });
}

export interface InitMainOptions {
  isMain?: boolean;
  bunRuntime?: boolean;
  args?: string[];
  io?: InitIo;
  exit?: InitExit;
  initialize?: InitInitializer;
  delegate?: InitDelegate;
  setupPort?: SetupPromptPort;
}

export async function main({
  isMain = import.meta.main,
  bunRuntime = isBunRuntime,
  args = process.argv.slice(2),
  io = console,
  exit = process,
  initialize = initializeProject,
  delegate,
  setupPort,
}: InitMainOptions = {}): Promise<void> {
  if (!isMain) return;

  if (args[0] === '--help') {
    await printHelp(args, io, 'init');

    return;
  }

  if (!bunRuntime) {
    await runNodeCli({ args, io, exit, delegate });

    return;
  }

  await runBunCli({ args, io, exit, initialize, setupPort });
}

async function printHelp(args: string[], io: InitIo, command: string): Promise<void> {
  const { cliMetadataResult } = await import('./cli-metadata.ts');
  io.log(JSON.stringify(cliMetadataResult([command, ...args], {})));
}

await main();
