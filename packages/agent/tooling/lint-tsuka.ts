import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { runOrderedStages, type Stage, type StageContext } from './precommit-stages.js';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import { isNumberValue, isStringValue } from '../src/contracts/predicate-primitives.js';

const packageName = '@pfaulabs/tsuka';
const cliName = 'tsuka';
const baselineFileName = 'tsuka-baseline.json';
const profiles = ['slop', 'architecture', 'experimental', 'all'] as const;
const maximumReportBytes = 16 * 1024 * 1024;

interface TsukaGateManifest {
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
}

export interface TsukaGateOptions {
  readonly repositoryRoot: string;
  readonly packageRoot: string;
  readonly bunExecutable: string;
  readonly env: NodeJS.ProcessEnv;
  readonly manifest: TsukaGateManifest;
}

function pinnedTsukaVersion(manifest: TsukaGateManifest): string | undefined {
  return manifest.devDependencies?.[packageName] ?? manifest.dependencies?.[packageName];
}

function installedCli(repositoryRoot: string, version: string): string {
  const directory = path.join(repositoryRoot, 'packages/agent/node_modules', packageName);
  let metadata: string;

  try {
    metadata = readFileSync(path.join(directory, 'package.json'), 'utf8');
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;

    throw new Error(`Cannot find ${packageName}@${version} in packages/agent/node_modules.`, { cause: error });
  }

  const parsed: unknown = Bun.JSONC.parse(metadata);

  if (!isRecord(parsed)) throw new Error(`Installed ${packageName} metadata is not a JSON object.`);

  if (parsed.version !== version) throw new Error(`Installed ${packageName} does not match staged version ${version}.`);

  const bin: unknown = parsed.bin;
  const entry = isStringValue(bin) ? bin : isRecord(bin) && isStringValue(bin[cliName]) ? bin[cliName] : undefined;

  if (entry === undefined || path.isAbsolute(entry))
    throw new Error(`Installed ${packageName} has no safe ${cliName} CLI entry.`);

  const cli = path.resolve(directory, entry);

  if (!cli.startsWith(path.resolve(directory) + path.sep) || !existsSync(cli))
    throw new Error(`Installed ${packageName} CLI path is missing or escapes its package.`);

  return cli;
}

function findingLine(rule: string, location: string, message: string, fingerprint: string): string {
  return `${rule} ${location}: ${message} (fingerprint ${fingerprint})`;
}

function unparsableReportFailure(profile: string, raw: string): string {
  return `Staged tsuka gate failed (profile ${profile}):\n${raw}`;
}

function stagedGateFailure(profile: string, stdout: string): string {
  const raw = stdout.trim() || '(no output)';
  let parsed: unknown;

  try {
    parsed = Bun.JSONC.parse(stdout);
  } catch {
    return unparsableReportFailure(profile, raw);
  }

  if (!isRecord(parsed)) return unparsableReportFailure(profile, raw);

  const findings: unknown = parsed.findings;

  if (!Array.isArray(findings)) return unparsableReportFailure(profile, raw);

  const entries: readonly unknown[] = findings;
  const lines: string[] = [];

  for (const entry of entries) {
    if (!isRecord(entry)) {
      lines.push('malformed tsuka finding');

      continue;
    }

    const rule = isStringValue(entry.rule) ? entry.rule : 'unknown-rule';
    const message = isStringValue(entry.message) ? entry.message : 'no message';
    const fingerprint = isStringValue(entry.fingerprint) ? entry.fingerprint : 'unknown-fingerprint';
    const location: unknown = entry.location;
    let locationText = 'unknown location';

    if (isRecord(location)) {
      const file = isStringValue(location.file) ? location.file : '?';
      const line = isNumberValue(location.line) ? location.line : '?';
      const column = isNumberValue(location.column) ? location.column : '?';
      locationText = `${file}:${line}:${column}`;
    }

    lines.push(findingLine(rule, locationText, message, fingerprint));
  }

  const count = lines.length;

  return (
    `Staged tsuka gate failed (${count} new finding${count === 1 ? '' : 's'} in profile ${profile}):\n${lines.join('\n')}\n` +
    `After triage, refresh ${baselineFileName} from packages/agent (tsuka check . --write-baseline ${baselineFileName}), ` +
    'or suppress a single finding with the tsuka-ignore comment each finding prints.'
  );
}

async function runProfile(
  profile: string,
  cli: string,
  baseline: string,
  options: TsukaGateOptions,
  capture: StageContext['capture'],
): Promise<void> {
  const result = await capture(
    options.bunExecutable,
    [cli, 'check', '.', '--profile', profile, '--format', 'json', '--color', 'never', '--baseline', baseline],
    options.packageRoot,
    options.env,
    maximumReportBytes,
  );

  if (result.error || result.signal || !Number.isInteger(result.status))
    throw new Error(
      `tsuka ${profile} profile could not complete: ${result.error?.message ?? result.signal ?? 'unknown child outcome'}`,
    );

  if (result.status === 0) return;

  if (result.status === 1) throw new Error(stagedGateFailure(profile, result.stdout));

  throw new Error(`tsuka ${profile} profile failed: ${result.stderr.trim() || `exit ${result.status}`}`);
}

/** One stage per tsuka profile over the staged tree; only findings absent from the shared baseline fail the gate. */
export function tsukaStagedStages(options: TsukaGateOptions): Stage[] {
  const version = pinnedTsukaVersion(options.manifest);

  // Staged trees that do not pin tsuka carry no tsuka stage; the gate fixtures rely on this.
  if (version === undefined) return [];

  const cli = installedCli(options.repositoryRoot, version);
  const baseline = path.join(options.packageRoot, baselineFileName);

  return profiles.map(
    (profile): Stage =>
      ({ capture }) =>
        runProfile(profile, cli, baseline, options, capture),
  );
}

export async function runTsukaStagedGates(options: TsukaGateOptions): Promise<void> {
  await runOrderedStages(tsukaStagedStages(options));
}
