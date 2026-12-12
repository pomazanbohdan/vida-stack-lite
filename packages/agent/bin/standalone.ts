import path from 'node:path';
import { homedir } from 'node:os';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { initUsage, parseInitArguments } from './cli-command-contracts.ts';
import {
  cliErrorResult,
  cliMetadataResult,
  isInstallCheckCommand,
  resolveCliCommand,
  standaloneDiscoveryFiles,
  type CliManifest,
} from './cli-metadata.ts';
import {
  discoveryResourceIdentity,
  materializeResources,
  resourceDigest,
  type ResourceIndexEntry,
  type ResourceStartupPhase,
} from './standalone-resources.ts';

// The build injects the payload, inventory and captured CLI aliases.
const nativeIdentityOption = '--vida-internal-native-identity-v1';

const startupFailureReasons: Record<ResourceStartupPhase, string> = {
  'prepare-cache': 'cache setup or ownership check failed',
  unpack: 'archive read or staging failed',
  'verify-stage': 'staged resources failed verification',
  publish: 'publication, final verification or cleanup failed',
  'verify-cache': 'cached resources failed verification',
};

interface StandaloneInput extends NativeIdentityInput {
  payload: string;
  bin: NonNullable<CliManifest['bin']>;
}

interface NativeIdentityInput {
  index: readonly ResourceIndexEntry[];
  payloadId: string;
  resourceIndexDigest: string;
  version: string;
  pin: string;
}

function writeNativeIdentity(input: NativeIdentityInput): void {
  if (!Array.isArray(input.index)) throw new Error('Standalone resource index is invalid');
  const resourceIndexDigest = resourceDigest(JSON.stringify(input.index));

  if (
    !/^[a-f0-9]{64}$/u.test(input.payloadId) ||
    !/^[a-f0-9]{64}$/u.test(input.resourceIndexDigest) ||
    input.payloadId !== resourceIndexDigest ||
    input.resourceIndexDigest !== resourceIndexDigest
  )
    throw new Error('Standalone resource index digest differs');
  process.stdout.write(
    JSON.stringify({
      schema: 'VidaStandaloneIdentity/v1',
      version: input.version,
      pin: process.versions.bun,
      target: process.platform.replace('win32', 'windows') + '-' + process.arch,
      payloadId: input.payloadId,
      resourceIndexDigest,
    }) + '\n',
  );
}

export async function runStandalone(input: StandaloneInput): Promise<void> {
  return runStandaloneMain(input);
}

async function runStandaloneMain(input: StandaloneInput): Promise<void> {
  if (process.versions.bun !== input.pin) throw Error('Standalone runtime pin differs');

  if (process.argv[2] === nativeIdentityOption) {
    handleNativeIdentity(input);

    return;
  }

  return runStandaloneExecution(input);
}

function handleNativeIdentity(input: NativeIdentityInput): void {
  try {
    if (process.argv.length !== 3) throw new Error('Standalone identity option cannot take extra arguments');
    writeNativeIdentity(input);
  } catch (error: unknown) {
    process.stderr.write(error instanceof Error ? error.message + '\n' : 'Standalone identity inspection failed\n');
    process.exitCode = 1;
  }
}

function startupProgress(debug: boolean) {
  let phase: ResourceStartupPhase = 'prepare-cache';
  let started = performance.now();
  let resources: number | undefined;
  let visible = false;

  function report(status: 'start' | 'complete' | 'failed') {
    const elapsed = debug && status !== 'start' ? ` (${Math.round(performance.now() - started)} ms)` : '';
    const count = debug && resources !== undefined ? ` resources=${resources}` : '';
    const reason = status === 'failed' ? `: ${startupFailureReasons[phase]}` : '';
    process.stderr.write(`vida-agent: startup ${phase} ${status}${elapsed}${count}${reason}\n`);
  }

  function complete() {
    if (visible) report('complete');
  }

  return {
    enter(next: ResourceStartupPhase, count: number) {
      complete();
      phase = next;
      started = performance.now();
      resources = count;
      visible = debug || phase !== 'verify-cache';

      if (visible) report('start');
    },
    complete,
    fail() {
      report('failed');
    },
  };
}

async function runStandaloneExecution({ payload, index, payloadId, version, bin }: StandaloneInput): Promise<void> {
  const argv = process.argv.slice(2);
  const manifest = { name: 'vida-agent', version, bin };

  try {
    const metadata = cliMetadataResult(argv, manifest);

    if (metadata) {
      process.stdout.write(JSON.stringify(metadata) + '\n');

      return;
    }
  } catch (error: unknown) {
    process.stderr.write(JSON.stringify(cliErrorResult(error)) + '\n');
    process.exitCode = 1;

    return;
  }

  const [suppliedCommand = '', ...args] = argv;
  const command = resolveCliCommand(suppliedCommand, manifest);

  if (command === 'init' && !parseInitArguments(args)) {
    process.stderr.write(initUsage + '\n');
    process.exitCode = 1;

    return;
  }

  const discovery = command === 'instructions' || isInstallCheckCommand(command, args);
  const progress = startupProgress(process.env.VIDA_AGENT_STARTUP_DEBUG === '1');
  let root: string;

  try {
    const selected = discovery ? discoveryResourceIdentity(index) : { index, payloadId };
    const privateRoot = path.join(homedir(), '.vida-agent');
    root = await materializeResources({
      cache: path.join(privateRoot, 'runtime'),
      privateRoot,
      version,
      payloadId: selected.payloadId,
      index: selected.index,
      onPhase: (phase) => progress.enter(phase, selected.index.length),
      loadFiles: async () => {
        const archive = new Bun.Archive(await Bun.file(payload).bytes());

        return discovery ? archive.files([...standaloneDiscoveryFiles, 'instructions/**']) : archive.files();
      },
    });
  } catch {
    progress.fail();
    process.exitCode = 1;

    return;
  }

  progress.complete();
  clearStandaloneEnvironment();
  process.env.BUN_BE_BUN = '1';
  process.env.VIDA_STANDALONE_ROOT = root;
  process.env.VIDA_STANDALONE_EXECUTABLE = realpathSync.native(process.execPath);
  // Reuse the current CLI in this process. Its command routes already launch the same executable as Bun when needed.
  await import(pathToFileURL(path.join(root, 'bin/vida-agent.ts')).href);
}

function clearStandaloneEnvironment(): void {
  for (const name of Object.keys(process.env))
    if (
      ['NODE_OPTIONS', 'BUN_OPTIONS', 'BUN_BE_BUN', 'VIDA_STANDALONE_ROOT', 'VIDA_STANDALONE_EXECUTABLE'].includes(
        name.toUpperCase(),
      )
    )
      delete process.env[name];
}
