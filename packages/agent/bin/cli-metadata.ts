import path from 'node:path';
import { readCliErrorProperty } from './cli-error-properties.ts';
import { installerProtectedFiles, standaloneDiscoveryFiles } from '../tooling/maintained-source-inventory.ts';

export { installerProtectedFiles, standaloneDiscoveryFiles };

import {
  runScalarOptionFields,
  runSpecialSelectors,
  runSpecialModeOptions,
  runTaskSourceOperations,
  runOptionDetails,
  runChangingFields,
  runRequirementGroups,
} from './run-cli-options.ts';
import {
  reconcileCliContracts,
  reconcileKinds,
  reconcileHelp,
  reconcileCommandHelp,
} from './reconcile-cli-contracts.ts';
import {
  cleanInitializationModes,
  cliCommandContracts,
  cliCommandNames,
  cliCommandSet,
  cliHelpSelectorLimits,
  cliOptionsForMode,
  configureModes,
  developmentControllerContract,
} from './cli-command-contracts.ts';

export interface CliManifest {
  name?: string;
  version?: string;
  bin?: Record<string, string>;
}

interface CliCommandDetail {
  purpose?: string;
  syntax?: string;
  options?: readonly unknown[];
  conflicts?: string[];
  constraints?: string[];
  example?: string;
  modeExamples?: Readonly<Record<string, string>>;
}

interface ModeHelp {
  syntax: string;
  example: string;
  optionDetails?: Array<{ name: string; arity: number | string; type: string; required?: boolean }>;
}

interface HelpRequest {
  command: string;
  canonical: string;
  args: string[];
  nested: string | undefined;
  modes: string[];
}

const typescriptCommands = new Set([
  'scope',
  'work-item',
  'recover-issued-source-report',
  'run',
  'documentation-clear',
  'reconcile-artifacts',
  'init',
  'configure',
  'clean-init',
  'install',
  'development-controller',
]);

/** Select the maintained filename after the caller validates its command allowlist. */
export function cliCommandEntrypoint(command: string): string {
  return command + (typescriptCommands.has(command) ? '.ts' : '.mjs');
}

export function isInstallCheckCommand(command: string, args: readonly string[]): boolean {
  return command === 'install' && args.length === 1 && args[0] === '--check';
}

const commandDetailsByName: Readonly<Record<string, CliCommandDetail>> = cliCommandContracts;
const developmentModes: Readonly<Record<string, Required<ModeHelp>>> = developmentControllerContract.modes;

const commandModes = new Map<string, readonly string[]>([
  ['reconcile-artifacts', Object.keys(reconcileCliContracts)],
  ['development-controller', Object.keys(developmentModes)],
  ['run', ['task-source', ...runSpecialSelectors]],
  ['clean-init', cleanInitializationModes],
  ['configure', configureModes],
]);

const entrypointCommand = (target: string) => path.basename(target, path.extname(target));

const aliasesFor = (manifest: CliManifest) =>
  Object.entries(manifest?.bin ?? {}).map(([name, target]) => ({
    name,
    target,
    command: name === manifest.name ? 'root' : entrypointCommand(target),
    primary: name === manifest.name,
  }));

export function resolveCliCommand(command: string, { name, bin }: CliManifest): string {
  const target = bin && Object.hasOwn(bin, command) ? bin[command] : undefined;

  return target !== undefined && command !== name ? entrypointCommand(target) : command;
}

function rootHelp(manifest: CliManifest) {
  return {
    schema: 'VidaAgentCommandResult/v1',
    status: 'help',
    commands: cliCommandNames,
    aliases: aliasesFor(manifest),
    globalOptions: [
      {
        name: '--help',
        arity: 0,
        type: 'flag',
        default: false,
        purpose: 'Print command help without loading project configuration or performing effects.',
      },
    ],
    run: {
      options: runOptionDetails(),
      required: runRequirementGroups,
      taskSourceOperations: runTaskSourceOperations,
      nestedSelectors: runSpecialModeOptions,
      conflicts: [
        'Mutation selectors are exclusive and require the expected revision and digest pair.',
        '--scope-path may repeat and may accompany --scope-digest; supported scope derivation uses those paths when --scope-digest is omitted.',
        'Task-source selectors exclude normal run options and accept only their declared fields.',
      ],
      example:
        'vida-agent run --project-root /workspace/project --repository example --project agent --work-path packages/agent --work-id work-example --attempt 1 --scope-digest aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --team team --kind bug_fix --intent FIX_INTENT --workflow develop_fix',
    },
    reconciliation: { kinds: reconcileKinds, details: reconcileCliContracts },
    commandDetails: { ...cliCommandContracts, run: { ...cliCommandContracts.run, options: runOptionDetails() } },
    authority:
      'Scope inspection derives evidence; intake requires actual attributed work, scope and acceptance. Neither grants approval or authenticates native observations.',
  };
}

function availableModesFor(canonical: string, nested: string | undefined) {
  const modes = commandModes.get(canonical) ?? [];

  if (nested && !modes.includes(nested)) throw Error(`unsupported ${canonical} help mode`);

  return [...modes];
}

function commandOptions(canonical: string, nested: string | undefined) {
  if (canonical === 'run') return runOptionDetails();

  if (nested && canonical === 'configure') return cliOptionsForMode(cliCommandContracts.configure.options, nested);

  if (nested && canonical === 'clean-init') return cliOptionsForMode(cliCommandContracts['clean-init'].options, nested);

  if (canonical !== 'development-controller') return commandDetailsByName[canonical]?.options ?? [];

  if (nested) return developmentModes[nested]?.optionDetails;

  return [
    ...new Map(
      Object.values(developmentModes).flatMap((mode) => mode.optionDetails.map((option) => [option.name, option])),
    ).values(),
  ];
}

function runSelectorHelp(nested: string) {
  const index = runSpecialSelectors.indexOf(nested);
  const detail = runSpecialModeOptions[index];

  if (index < 0 || !detail) throw Error('unsupported run help mode');

  return {
    schema: 'VidaAgentCommandResult/v1',
    status: 'help',
    command: 'run',
    ...detail,
    options: detail.options.map((name) => {
      const option: {
        name: string;
        arity: number;
        type: 'enum' | 'absolute path' | 'opaque native-session handle' | 'project-relative path';
        values?: string[];
        default?: string;
      } = {
        name,
        arity: 1,
        type:
          name === '--mode'
            ? 'enum'
            : name === '--project-root'
              ? 'absolute path'
              : name === '--native-session-handle'
                ? 'opaque native-session handle'
                : 'project-relative path',
      };

      if (name === '--mode') Object.assign(option, { values: detail.modes });

      const optionWithRequired = Object.assign(option, { required: !detail.optional?.includes(name) });

      if (detail.optional?.includes(name)) Object.assign(optionWithRequired, { default: 'not supplied' });

      return optionWithRequired;
    }),
    example: `vida-agent run ${detail.syntax
      .replace(/--mode ([^ ]+)/, (_: string, values: string) => `--mode ${values.split('|')[0]}`)
      .replace(/\[[^\]]+\]/g, '')
      .replace(/\bABS\b/g, '/workspace/project')
      .replace(/\bREL\b/g, 'requests/request.json')
      .replace(/\bHANDLE\b/g, 'native-session-example')}`,
  };
}

function taskSourceHelp() {
  return {
    schema: 'VidaAgentCommandResult/v1',
    status: 'help',
    command: 'run',
    mode: 'task-source',
    syntax:
      'vida-agent run --project-root ABS --task-source-operation prepare|inspect|issue|report|recover --task-source-request REL [--task-source-report REL (report only)]',
    options: runOptionDetails().filter((option) =>
      ['--project-root', '--task-source-operation', '--task-source-request', '--task-source-report'].includes(
        option.name,
      ),
    ),
    required: ['--project-root', '--task-source-operation', '--task-source-request'],
    example:
      'vida-agent run --project-root /workspace/project --task-source-operation inspect --task-source-request requests/request.json',
    conditionalRequired: { '--task-source-report': 'required only for report; forbidden otherwise' },
    modes: runTaskSourceOperations,
  };
}

function reconciliationHelp(kind: string, args: string[]) {
  const detail = reconcileHelp(kind, args[2], args[3]);

  if (!detail) throw Error('unsupported reconcile-artifacts kind');
  const mode = args[2];
  const basis = 'basis' in detail ? detail.basis : undefined;
  const syntax = reconciliationHelpSyntax(kind, mode, basis);

  return { schema: 'VidaAgentCommandResult/v1', status: 'help', command: 'reconcile-artifacts', ...detail, syntax };
}

function reconciliationHelpSyntax(kind: string, mode: string | undefined, basis: string | undefined) {
  if (kind === 'runtime-code')
    return basis
      ? `vida-agent reconcile-artifacts --kind runtime-code --basis ${basis} --mode ${mode ?? '<mode>'} <mode options>`
      : 'vida-agent reconcile-artifacts --kind runtime-code [--basis BASIS] --mode MODE';

  if (kind === 'research-records') return `vida-agent reconcile-artifacts --mode ${mode ?? '<mode>'} <mode options>`;

  return `vida-agent reconcile-artifacts --kind ${kind} --mode ${mode ?? '<mode>'} <mode options>`;
}

function reconcileCommandHelpResult(command: string) {
  const details = cliCommandContracts['reconcile-artifacts'];
  const reconcileDetails = reconcileCommandHelp();

  const result: { schema: string; status: string; command: string; alias?: string } = {
    schema: 'VidaAgentCommandResult/v1',
    status: 'help',
    command: 'reconcile-artifacts',
  };

  if (command !== 'reconcile-artifacts') Object.assign(result, { alias: command });

  return Object.assign(result, {
    purpose: details.purpose,
    syntax: details.syntax,
    options: reconcileDetails.optionDetails,
    example: details.example,
    kinds: reconcileDetails.kinds,
    defaultRoute: reconcileDetails.defaultRoute,
    deeperHelp: reconcileDetails.deeperHelp,
  });
}

function reconcileCommandHelpRequest(request: HelpRequest) {
  return request.nested
    ? reconciliationHelp(request.nested, request.args)
    : reconcileCommandHelpResult(request.command);
}

function runHelpFields() {
  return {
    required: runRequirementGroups,
    changingModes: runChangingFields.map(
      (field) => Object.entries(runScalarOptionFields).find(([, value]) => value === field)?.[0],
    ),
    conflicts: [
      'At most one of --issue-wave, --report, --correct, --prepare-assurance, --reconcile, --recover-expired-lease, and --renew-lease may be supplied.',
      'Changing modes require both --expected-revision and --expected-digest; both are forbidden otherwise.',
      '--inspect true conflicts with changing modes, --intake, --continuation, staged-witness export, and --scope-path.',
      'Staged-witness export requires both --export-staged-witness and --payload-manifest-sha256, and conflicts with changing modes, --intake, and --scope-path.',
      '--recover-expired-lease requires --rebind-current-bundle true, --native-session-handle, and --lease-generation; lease owner fields are otherwise limited to renewal or recovery.',
      'Task-source mode accepts only --project-root, --task-source-operation, --task-source-request, and conditionally --task-source-report.',
    ],
    example:
      'vida-agent run --project-root /workspace/project --repository example --project agent --work-path packages/agent --work-id work-example --attempt 1 --scope-digest aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --team team --kind bug_fix --intent FIX_INTENT --workflow develop_fix',
    default: 'No option defaults; all supplied values are explicit.',
  };
}

function commandHelpDetails(
  canonical: string,
  details: CliCommandDetail,
  modeContract: ModeHelp | undefined,
  modes: string[],
) {
  const example = modeContract?.example ?? details.example;

  const helpDetails: {
    conflicts?: string[];
    constraints?: string[];
    example?: string;
    optionDetails?: ModeHelp['optionDetails'];
    modes?: string[];
  } & Partial<ReturnType<typeof runHelpFields>> = {};

  if (details.conflicts) Object.assign(helpDetails, { conflicts: details.conflicts });

  if (canonical === 'run') Object.assign(helpDetails, runHelpFields());

  if (details.constraints) Object.assign(helpDetails, { constraints: details.constraints });

  if (example) Object.assign(helpDetails, { example });

  if (modeContract?.optionDetails) Object.assign(helpDetails, { optionDetails: modeContract.optionDetails });

  if (modes.length) Object.assign(helpDetails, { modes });

  return helpDetails;
}

function standardCommandHelp(canonical: string, command: string, nested: string | undefined, modes: string[]) {
  const details = commandDetailsByName[canonical] ?? {};
  const modeExample = nested && details.modeExamples?.[nested];

  const modeContract =
    canonical === 'development-controller' && nested
      ? developmentModes[nested]
      : modeExample
        ? { syntax: `vida-agent ${canonical} ${nested} <mode options>`, example: modeExample }
        : undefined;

  const result: { schema: string; status: string; command: string; alias?: string; mode?: string } = {
    schema: 'VidaAgentCommandResult/v1',
    status: 'help',
    command: canonical,
  };

  if (command !== canonical) Object.assign(result, { alias: command });

  if (nested) Object.assign(result, { mode: nested });

  const resultWithFollowing = Object.assign(result, {
    purpose: details.purpose,
    syntax: modeContract?.syntax ?? details.syntax,
    options: commandOptions(canonical, nested),
  });

  return Object.assign(resultWithFollowing, commandHelpDetails(canonical, details, modeContract, modes));
}

function rootHelpResult(argv: string[], manifest: CliManifest) {
  const [command = '', ...args] = argv;

  if (command !== 'help' && command !== '--help') return undefined;

  if (args.length && !(command === 'help' && args.length === 1 && args[0] === '--help'))
    throw Error('help accepts no arguments');

  return rootHelp(manifest);
}

function resolveHelpRequest(argv: string[], manifest: CliManifest) {
  const [command = '', ...args] = argv;

  if (args[0] !== '--help') return undefined;
  const canonical = resolveCliCommand(command, manifest);

  if (!(cliCommandSet.has(canonical) || canonical === 'instructions' || canonical === 'version')) return undefined;

  if (args.length > 4) throw Error('help accepts at most three nested selectors');

  const selectorLimit =
    cliHelpSelectorLimits.routes[`${canonical}/${args[1]}`] ??
    cliHelpSelectorLimits.commands[canonical] ??
    cliHelpSelectorLimits.default;

  if (args.length > selectorLimit) throw Error(`${canonical} help accepts no surplus selectors`);
  const nested = args[1];

  return { command, canonical, args, nested, modes: availableModesFor(canonical, nested) };
}

function specializedHelp(canonical: string, nested: string | undefined) {
  if (canonical !== 'run' || !nested) return undefined;

  if (nested === 'task-source') return taskSourceHelp();

  return runSelectorHelp(nested);
}

function helpResult(argv: string[], manifest: CliManifest) {
  const root = rootHelpResult(argv, manifest);

  if (root) return root;
  const request = resolveHelpRequest(argv, manifest);

  if (!request) return undefined;

  if (request.canonical === 'reconcile-artifacts') return reconcileCommandHelpRequest(request);
  const special = specializedHelp(request.canonical, request.nested);

  if (special) return special;

  return standardCommandHelp(request.canonical, request.command, request.nested, request.modes);
}

export function cliMetadataResult(argv: string[], manifest: CliManifest) {
  const help = helpResult(argv, manifest);

  if (help !== undefined) return help;
  const [suppliedCommand = '', ...args] = argv;
  const command = resolveCliCommand(suppliedCommand, manifest);

  if (command === 'version') {
    if (args.length) throw Error('version accepts no arguments');

    return { schema: 'VidaAgentPackage/v1', name: manifest.name, version: manifest.version };
  }

  if (command !== 'instructions' && !cliCommandSet.has(command))
    throw new Error('Unsupported public command; run vida-agent --help to list supported commands.');

  return null;
}

function cliErrorMessage(error: unknown) {
  if (error instanceof Error) return error.message;

  return 'Unknown CLI error.';
}

export const cliErrorResult = (error: unknown) => {
  const code = readCliErrorProperty(error, 'cliCode');
  const details = readCliErrorProperty(error, 'details');

  const result: { schema: string; status: string; code: string; message: string; details?: unknown } = {
    schema: 'VidaAgentCommandResult/v1',
    status: 'blocked',
    code: typeof code === 'string' && code === 'INSTRUCTION_NOT_FOUND' ? code : 'GAP-VIDA-CLI-001',
    message: cliErrorMessage(error),
  };

  if (details !== undefined) Object.assign(result, { details });

  return result;
};
