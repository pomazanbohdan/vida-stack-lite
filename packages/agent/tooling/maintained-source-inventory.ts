import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { SafeRepositoryAccess } from '../src/config/safe-repository-access.js';

// Inlined value guards: keeping these imports would close the src -> tooling -> src module cycle
// (src/config/runtime-package-access.ts and src/orchestration/scoped-source-snapshot.ts import this inventory).
// Bodies are byte-equivalent to the src contracts predicates they replace; the src copies stay canonical
// for their own consumers.
function isStringValue(value: unknown): value is string {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- inlined cycle-break guard (see header).
  return typeof value === 'string';
}

function isObjectValue(value: unknown): value is object {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- inlined cycle-break guard (see header).
  return typeof value === 'object';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && isObjectValue(value) && !Array.isArray(value);
}

export const installerProtectedFiles = Object.freeze<readonly ['package.json', ...string[]]>([
  'package.json',
  'bun.lock',
  '.bun-version',
  'bin/bun.ts',
  'bin/init.ts',
  'bin/install.ts',
]);

/** Dispatcher/install-check local modules; the same exact set selects index and archive members. */
export const standaloneDiscoveryFiles = [
  ...installerProtectedFiles,
  'bin/vida-agent.ts',
  'bin/run-request-fields.ts',
  'src/contracts/check-primitives.ts',
  'src/contracts/predicate-primitives.ts',
  'src/contracts/forward-controller-values.ts',
  'bin/clean-init.ts',
  'bin/cli-metadata.ts',
  'bin/cli-command-contracts.ts',
  'bin/instruction-sections.ts',
  'bin/run-cli-options.ts',
  'bin/reconcile-cli-contracts.ts',
  'bin/cli-error-properties.ts',
  'tooling/owned-cleanup-completion.ts',
  'bin/project-mapping-contract.ts',
  'bin/init-product-input.ts',
  'bin/init-prompt.ts',
  'bin/init-cli-input.ts',
  'bin/init-terminal.ts',
  'bunfig.toml',
  'tooling/maintained-source-inventory.ts',
];

export const standaloneBuildInputFiles = [
  ...standaloneDiscoveryFiles,
  'TESTING.md',
  'tooling/build-standalone.ts',
  'tooling/standalone-dependency-capture.ts',
  'tooling/pack-sdk.ts',
  'tooling/owned-staging.ts',
] as const;

type InventoryAccess = Pick<SafeRepositoryAccess, 'fileExists' | 'listFiles' | 'readBytes'>;

type InventoryManifest = { files: unknown[]; bin?: Record<string, unknown> };

export interface MaintainedSourceInventory {
  readonly typescriptSources: readonly string[];
  readonly binSources: readonly string[];
  readonly mutationSources: readonly string[];
  readonly publicBinSources: readonly string[];
  readonly missingPackageSources: readonly string[];
  readonly repositoryOnlySources: readonly string[];
  readonly bunCoverageSources: readonly string[];
  readonly missingBunCoverageSources: readonly string[];
}

const comparePaths = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

// SafeAccess control sidecars are runtime custody, never executable/resource inputs.
// Match their complete reserved names; ordinary hidden package sources remain selected.
const repositoryControlEntry =
  /^\.(?:.+\.cas\.lock|\.?vida-resource-lock-[a-f0-9]{64}\.lock)(?:\.reclaim)?(?:\.[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.(?:released|reclaimed))?$/u;

const resourceReclaimControlEntry =
  /^(?:.+\.lock\.reclaim|\..+\.lock\.reclaim\.[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.(?:released|reclaimed))$/u;

export function isInventorySourceEntry(entry: string | { readonly name: string }): boolean {
  const name = isStringValue(entry) ? entry : entry.name;

  return !(repositoryControlEntry.test(name) || resourceReclaimControlEntry.test(name));
}

export const expectedJavascriptFiles: readonly string[] = [
  'documentation/transition-proof.js',
  'index.js',
  'runtime.js',
  'trusted-host.js',
];

/** Historical executable inventory comes only from the selected native manifest. */
export function runtimeManifestExecutableInventory(inputs: unknown): string[] {
  if (!Array.isArray(inputs)) throw new Error('Runtime manifest input inventory is invalid.');

  return inputs
    .map((entry: unknown) => {
      if (!isObjectValue(entry) || entry === null || !('path' in entry) || !isStringValue(entry.path))
        throw new Error('Runtime manifest input inventory is invalid.');

      return entry.path;
    })
    .filter(
      (file) =>
        file === 'package.json' ||
        file === 'tooling/maintained-source-inventory.mjs' ||
        file === 'tooling/maintained-source-inventory.ts' ||
        /^bin\/.+\.(?:mjs|ts)$/.test(file) ||
        /^src\/.+\.ts$/.test(file) ||
        /^schemas\/.+\.json$/.test(file) ||
        /^dist\/schemas\/.+\.json$/.test(file) ||
        expectedJavascriptFiles.some((name) => file === 'dist/src/' + name),
    )
    .sort(comparePaths);
}

function inventoryExists(root: string, file: string, access: InventoryAccess | undefined): boolean {
  return access ? access.fileExists(file, 'runtime inventory presence') : existsSync(path.join(root, file));
}

export function assertRuntimePackageExports(root: string, access?: InventoryAccess): void {
  if (expectedJavascriptFiles.some((file) => !inventoryExists(root, 'dist/src/' + file, access)))
    throw new Error('Runtime package public exports are incomplete; build the package before production execution.');
}

// Only diagnose a rejection. A later successful lookup cannot admit the package.
function inventoryFailureProbe(root: string, file: string, access?: InventoryAccess): string {
  if (access) return 'access-denied-or-absent';

  try {
    lstatSync(path.join(root, file));

    return 'entry-present';
  } catch (error) {
    return isRecord(error) && isStringValue(error.code) ? error.code : 'unknown';
  }
}

/** Executable package closure, rooted in the executing package rather than its consumer. */
export function runtimeExecutableInventory(
  root: string,
  executionMode: 'source' | 'dist' = 'source',
  access?: InventoryAccess,
): readonly string[] {
  const maintained = maintainedSourceInventory(root, access);

  if (executionMode !== 'source' && executionMode !== 'dist')
    throw new Error('Runtime package execution shape is invalid.');
  const hasDist = expectedJavascriptFiles.some((file) => inventoryExists(root, 'dist/src/' + file, access));

  if (executionMode === 'dist' || hasDist) assertRuntimePackageExports(root, access);
  const schemas = sourceFiles(path.join(root, 'schemas'), '.json', root, [], access);

  const paths = [
    'package.json',
    'tooling/maintained-source-inventory.ts',
    ...maintained.binSources,
    ...maintained.typescriptSources,
    ...schemas,
    ...(hasDist ? expectedJavascriptFiles.map((file) => 'dist/src/' + file) : []),
    ...(hasDist ? sourceFiles(path.join(root, 'dist', 'schemas'), '.json', root, [], access) : []),
  ].sort(comparePaths);

  const missing = paths.find((file) => !inventoryExists(root, file, access));

  if (missing !== undefined)
    throw new Error('Runtime package executable inventory is incomplete.', {
      cause: { file: missing, probe: inventoryFailureProbe(root, missing, access) },
    });

  return paths;
}

function standaloneResourcePaths(root: string, relative: string, files: string[], budget: { nodes: number }): void {
  const directory = lstatSync(path.join(root, relative));

  if (!directory.isDirectory() || directory.isSymbolicLink())
    throw new Error('Standalone resource directory is unsafe.');
  const entries = readdirSync(path.join(root, relative), { withFileTypes: true });

  if ((budget.nodes += entries.length) > 16384)
    throw new Error('Standalone resource inventory exceeds the path bound.');

  for (const entry of entries.filter(isInventorySourceEntry)) {
    const file = relative + '/' + entry.name;

    if (entry.isSymbolicLink()) throw new Error('Standalone source link forbidden.');

    if (entry.isDirectory()) standaloneResourcePaths(root, file, files, budget);
    else {
      if (!entry.isFile()) throw new Error('Standalone source must be regular.');
      files.push(file);
    }
  }
}

/** Complete build input path contract shared by native formation and retarget admission. */
export function standaloneBuildInputInventory(root: string): string[] {
  const files = [...runtimeExecutableInventory(root, 'dist'), ...standaloneBuildInputFiles];
  const budget = { nodes: 0 };

  for (const directory of ['instructions', 'templates', 'schemas'])
    standaloneResourcePaths(root, directory, files, budget);

  return [...new Set(files)].sort(comparePaths);
}

const bunCoverageSources = [
  'src/host-state.ts',
  'src/lifecycle/lifecycle-state.ts',
  'src/orchestration/persistent-session-handoff.ts',
  'src/orchestration/session-handoff.ts',
  'src/runtime-kernel.ts',
];

function inventoryDirectoryEntries(
  directory: string,
  relative: string,
  access: InventoryAccess | undefined,
  budget: { nodes: number },
) {
  const entries = access
    ? access.listFiles(relative, 'runtime inventory directory')
    : readdirSync(directory, { withFileTypes: true });

  if (access && (budget.nodes += entries.length) > 512) throw new Error('Runtime inventory exceeds the path bound.');

  return entries.filter(isInventorySourceEntry);
}

function sourceFiles(
  directory: string,
  extension: string | readonly string[],
  root: string,
  values: string[] = [],
  access?: InventoryAccess,
  budget = { nodes: 0 },
): string[] {
  const extensions = isStringValue(extension) ? [extension] : extension;
  const relative = path.relative(root, directory).replaceAll('\\', '/');

  if (!inventoryExists(root, relative, access)) return values;
  const entries = inventoryDirectoryEntries(directory, relative, access, budget);

  for (const entry of entries) {
    const name = isStringValue(entry) ? entry : entry.name;
    const absolute = path.join(directory, name);
    const file = path.relative(root, absolute).replaceAll('\\', '/');

    if (access) access.fileExists(file, 'runtime inventory entry');
    const info = isStringValue(entry) ? lstatSync(absolute) : entry;

    if (info.isDirectory()) sourceFiles(absolute, extensions, root, values, access, budget);
    else if (info.isFile() && extensions.some((suffix) => name.endsWith(suffix))) values.push(file);
  }

  return values;
}

function globRegExp(pattern: string): RegExp {
  let result = '^';

  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern.charAt(index);

    if (character === '*' && pattern[index + 1] === '*') {
      result += '.*';
      index += 1;
    } else if (character === '*') result += '[^/]*';
    else result += character.replace(/[|\\{}()[\]^$+?.]/g, '\\$&');
  }

  return new RegExp(result + '$');
}

function pathMatcher(patterns: readonly string[]) {
  const exact = new Set<string>();
  const globs: RegExp[] = [];

  for (const pattern of patterns) {
    if (pattern.includes('*')) globs.push(globRegExp(pattern));
    else exact.add(pattern);
  }

  return (file: string) => exact.has(file) || globs.some((pattern) => pattern.test(file));
}

function packageFileSelection(patterns: readonly string[]) {
  const included = pathMatcher(patterns.filter((pattern) => !pattern.startsWith('!')));

  const excluded = pathMatcher(patterns.flatMap((pattern) => (pattern.startsWith('!') ? [pattern.slice(1)] : [])));

  return { included, selected: (file: string) => included(file) && !excluded(file) };
}

/** One owner for package-files glob selection, including exclusions and recursive `**`. */
export function selectMaintainedSourcePaths(files: readonly string[], patterns: readonly string[]): string[] {
  return files.filter(packageFileSelection(patterns).selected).sort(comparePaths);
}

function isInventoryManifest(value: unknown): value is InventoryManifest {
  return (
    isObjectValue(value) &&
    value !== null &&
    'files' in value &&
    Array.isArray(value.files) &&
    (!('bin' in value) || isRecord(value.bin))
  );
}

function inventoryManifest(bytes: Uint8Array): InventoryManifest {
  const raw: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));

  if (!isInventoryManifest(raw)) throw new Error('Package inventory requires files and an optional CLI mapping.');

  return raw;
}

export function assertStandalonePackageInputs(bytes: Uint8Array, inputs: readonly { path: string }[]): void {
  const patterns = inventoryManifest(bytes).files.map(String);
  const { selected } = packageFileSelection(patterns);

  // Bun always packs package.json regardless of the files list.
  for (const input of inputs) {
    if (input.path !== 'package.json' && !selected(input.path))
      throw new Error(`Standalone build input missing from package files: ${input.path}`);
  }
}

export function maintainedSourceInventory(
  root: string,
  access?: InventoryAccess,
  capturedManifest?: Uint8Array,
): MaintainedSourceInventory {
  const bytes =
    capturedManifest ??
    (access
      ? access.readBytes('package.json', 'runtime inventory manifest')
      : readFileSync(path.join(root, 'package.json')));

  const packageJson = inventoryManifest(bytes);

  const packagePatterns = packageJson.files.map((entry) => String(entry).replaceAll('\\', '/'));
  const { included, selected } = packageFileSelection(packagePatterns);
  const allTypescriptSources = sourceFiles(path.join(root, 'src'), '.ts', root, [], access).sort(comparePaths);
  const allBinSources = sourceFiles(path.join(root, 'bin'), ['.mjs', '.ts'], root, [], access).sort(comparePaths);
  const typescriptSources = allTypescriptSources.filter(selected);
  const binSources = allBinSources.filter(selected);
  const sourceFilesForMutation = [...typescriptSources, ...binSources].sort(comparePaths);

  const publicBinSources = Object.values(packageJson.bin ?? {})
    .map((entry) => String(entry).replaceAll('\\', '/').replace(/^\.\//u, ''))
    .sort(comparePaths);

  // An explicitly excluded public bin is reported separately in missingPackageSources.
  const missingPublicBins = publicBinSources.filter((file) => !allBinSources.includes(file) || !included(file));

  const missingBunCoverageSources = bunCoverageSources.filter((file) => !typescriptSources.includes(file));

  const missingPackageSources = [...new Set([...publicBinSources, ...bunCoverageSources])].filter(
    (file) => !sourceFilesForMutation.includes(file),
  );

  if (missingPublicBins.length)
    throw new Error(
      `Public package bins are absent from the maintained source inventory: ${missingPublicBins.join(', ')}`,
    );

  if (!sourceFilesForMutation.length) throw new Error('Package source inventory is empty.');

  return {
    typescriptSources,
    binSources,
    mutationSources: sourceFilesForMutation,
    publicBinSources,
    missingPackageSources,
    repositoryOnlySources: [...allTypescriptSources, ...allBinSources]
      .filter((file) => !sourceFilesForMutation.includes(file))
      .sort(comparePaths),
    bunCoverageSources: [...bunCoverageSources],
    missingBunCoverageSources,
  };
}
