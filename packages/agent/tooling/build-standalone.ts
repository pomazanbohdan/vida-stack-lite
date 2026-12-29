import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPin, checkManifest } from '../bin/bun.ts';
import type { CliManifest } from '../bin/cli-metadata.ts';
import { assertStandalonePackageInputs, standaloneBuildInputInventory } from './maintained-source-inventory.ts';
import { resourceDigest, resourceDirectory, resourceEntryExists, readResource } from '../bin/standalone-resources.ts';
import {
  cleanupOwnedWorkspace,
  ownedDirectoryIdentity,
  ownedTempWorkspace,
  removeOwnedDirectory,
  type OwnedDirectoryIdentity,
} from './owned-staging.ts';
import { completeOwnedCleanup } from './owned-cleanup-completion.ts';
import { captureStandaloneDependencies } from './standalone-dependency-capture.ts';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import { isNumberValue, isStringValue } from '../src/contracts/predicate-primitives.js';
import { SHA256_HEX } from '../src/contracts/check-primitives.js';

const targetName = (): string => 'bun-' + process.platform.replace('win32', 'windows') + '-' + process.arch;
const manifestName = 'manifest.json';

type SourceInput = { readonly path: string; readonly bytes: number; readonly sha256: string };

type StandaloneAsset = { readonly file: string; readonly bytes: number; readonly sha256: string };

type StandaloneManifest = {
  readonly schema: string;
  readonly version: string;
  readonly pin: string;
  readonly target: string;
  readonly payloadId: string;
  readonly inputs: SourceInput[];
  readonly asset: StandaloneAsset;
};

type BuildPackageManifest = {
  readonly version: string;
  readonly dependencies: Record<string, string>;
  readonly bin: NonNullable<CliManifest['bin']>;
};

type BuildAsset = { readonly path: string; readonly target: string; readonly bytes: number; readonly sha256: string };

type BuildResult = { readonly manifestPath: string; readonly assets: BuildAsset[] };

function readJsonRecord(bytes: Uint8Array, label: string): Record<string, unknown> {
  const value: unknown = JSON.parse(Buffer.from(bytes).toString('utf8'));

  if (!isRecord(value)) throw new Error(`${label} must be a JSON object`);

  return value;
}

function stringProperty(value: Record<string, unknown>, key: string, label: string): string {
  const property = value[key];

  if (!isStringValue(property)) throw new Error(`${label}.${key} must be a string`);

  return property;
}

function numberProperty(value: Record<string, unknown>, key: string, label: string): number {
  const property = value[key];

  if (!isNumberValue(property)) throw new Error(`${label}.${key} must be a number`);

  return property;
}

function assertExactFields(value: Record<string, unknown>, keys: readonly string[], label: string): void {
  const actual = Object.keys(value);

  if (actual.length !== keys.length || !keys.every((key) => Object.hasOwn(value, key)))
    throw new Error(`${label} has missing or unexpected fields`);
}

function assertSourceInputFields(entry: Record<string, unknown>, label: string): void {
  assertExactFields(entry, ['path', 'bytes', 'sha256'], label);
}

function sourceIndex(value: unknown, label: string): SourceInput[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  const result: SourceInput[] = [];

  for (const entry of value) {
    if (!isRecord(entry)) throw new Error(`${label} entry must be an object`);
    assertSourceInputFields(entry, label);
    result.push({
      path: stringProperty(entry, 'path', label),
      bytes: numberProperty(entry, 'bytes', label),
      sha256: stringProperty(entry, 'sha256', label),
    });
  }

  return result;
}

function buildPackageManifest(bytes: Uint8Array): BuildPackageManifest {
  const manifest = readJsonRecord(bytes, 'package manifest');
  const version = stringProperty(manifest, 'version', 'package manifest');
  const dependencies = manifest.dependencies;

  if (!isRecord(dependencies)) throw new Error('package manifest.dependencies must be an object');
  const selected: Record<string, string> = {};

  for (const [name, dependency] of Object.entries(dependencies)) {
    if (!isStringValue(dependency)) throw new Error(`package manifest dependency ${name} must be a version string`);
    selected[name] = dependency;
  }

  const bin = manifest.bin === undefined ? {} : manifest.bin;

  if (!isRecord(bin)) throw new Error('package manifest.bin must be an object');

  return {
    version,
    dependencies: selected,
    bin: Object.fromEntries(Object.keys(bin).map((name) => [name, stringProperty(bin, name, 'package manifest.bin')])),
  };
}

function isStandalonePayloadInput(entry: SourceInput): boolean {
  return (
    !entry.path.startsWith('tooling/build-standalone') &&
    entry.path !== 'tooling/standalone-dependency-capture.ts' &&
    !entry.path.startsWith('tooling/pack-sdk')
  );
}

export function verifyDependencyManifests(
  stage: string,
  dependencies: Readonly<Record<string, string>>,
  payload: ReadonlyMap<string, Uint8Array>,
): void {
  for (const [name, version] of Object.entries(dependencies)) {
    const label = `dependency ${name} manifest`;
    const relative = 'node_modules/' + name + '/package.json';
    const current = readResource(stage, relative);
    const captured = payload.get(relative);
    assert.ok(captured && current.equals(captured), `Dependency manifest differs from payload: ${name}`);
    const observed = stringProperty(readJsonRecord(captured, label), 'version', label);
    assert.equal(observed, version, 'Frozen production dependency differs');
  }
}

function payloadEntry(payload: ReadonlyMap<string, Uint8Array>, relative: string): Uint8Array {
  const bytes = payload.get(relative);

  if (bytes === undefined) throw new Error(`Standalone payload entry is missing: ${relative}`);

  return bytes;
}

function sortedPayload(entries: SourceInput[], payload: ReadonlyMap<string, Uint8Array>): Record<string, Uint8Array> {
  return Object.fromEntries(entries.map(({ path }) => [path, payloadEntry(payload, path)]));
}

function manifestPayloadId(value: Record<string, unknown>): string {
  const payloadId = stringProperty(value, 'payloadId', 'standalone manifest');

  if (!SHA256_HEX.test(payloadId)) throw new Error('standalone manifest.payloadId must be a SHA-256 digest');

  return payloadId;
}

function runStandaloneProbe(file: string, mode: 'identity' | 'cli'): string {
  const env: NodeJS.ProcessEnv = {
    HOME: tmpdir(),
    TMPDIR: tmpdir(),
    TEMP: tmpdir(),
    LANG: 'C',
    LC_ALL: 'C',
  };

  if (process.platform === 'win32') {
    for (const name of ['SYSTEMROOT', 'WINDIR']) {
      const value = process.env[name];

      if (value !== undefined) env[name] = value;
    }
  }

  const cli = mode === 'cli';
  const label = cli ? 'Standalone Bun CLI' : 'Standalone identity';

  const args = cli
    ? ['--no-env-file', '--no-install', '-e', 'process.stdout.write(Bun.version)']
    : ['--vida-internal-native-identity-v1'];

  if (cli) env.BUN_BE_BUN = '1';

  const result = spawnSync(file, args, {
    cwd: tmpdir(),
    env,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5_000,
    maxBuffer: 64 * 1024,
  });

  assert.ifError(result.error);
  assert.equal(result.signal, null);
  assert.equal(result.status, 0, `${label} failed: ${result.stderr}`);
  assert.equal(result.stderr, '');
  assert.ok(result.stdout !== null, `${label} response is missing`);

  return result.stdout;
}

function inspectNativeIdentity(file: string): Record<string, unknown> {
  const identity = readJsonRecord(Buffer.from(runStandaloneProbe(file, 'identity')), 'standalone identity response');
  assertExactFields(
    identity,
    ['schema', 'version', 'pin', 'target', 'payloadId', 'resourceIndexDigest'],
    'standalone identity response',
  );

  return identity;
}

function standaloneManifest(bytes: Uint8Array): StandaloneManifest {
  const value = readJsonRecord(bytes, 'standalone manifest');
  assertExactFields(
    value,
    ['schema', 'version', 'pin', 'target', 'inputs', 'payloadId', 'asset'],
    'standalone manifest',
  );
  const asset = value.asset;

  if (!isRecord(asset)) throw new Error('standalone manifest.asset must be an object');
  assertExactFields(asset, ['file', 'bytes', 'sha256'], 'standalone manifest.asset');

  return {
    schema: stringProperty(value, 'schema', 'standalone manifest'),
    version: stringProperty(value, 'version', 'standalone manifest'),
    pin: stringProperty(value, 'pin', 'standalone manifest'),
    target: stringProperty(value, 'target', 'standalone manifest'),
    payloadId: manifestPayloadId(value),
    inputs: sourceIndex(value.inputs, 'standalone manifest.inputs'),
    asset: {
      file: stringProperty(asset, 'file', 'standalone manifest.asset'),
      bytes: numberProperty(asset, 'bytes', 'standalone manifest.asset'),
      sha256: stringProperty(asset, 'sha256', 'standalone manifest.asset'),
    },
  };
}

function checkRuntimeImports(paths: readonly string[]) {
  const available = new Set(paths);
  const parser = new Bun.Transpiler({ loader: 'ts' });

  return (file: string, bytes: Buffer) => {
    if (!/^(?:bin|src)\/.*\.ts$/u.test(file)) return;
    const source = bytes.toString('utf8').replace(/^#!.*/u, '');

    for (const item of parser.scan(source).imports) {
      if (!item.path.startsWith('./') && !item.path.startsWith('../')) continue;
      const target = path.posix.join(path.posix.dirname(file), item.path);

      if (!available.has(target) && !available.has(target.replace(/\.js$/u, '.ts')))
        throw new Error(file + ' requires ' + target);
    }
  };
}

function sourceInputs(root: string, payload?: Map<string, Uint8Array>): SourceInput[] {
  const paths = standaloneBuildInputInventory(root);
  const checkImports = checkRuntimeImports(paths);

  return paths.map((relative) => {
    const bytes = readResource(root, relative);
    checkImports(relative, bytes);
    const input = { path: relative, bytes: bytes.length, sha256: resourceDigest(bytes) };

    if (payload && isStandalonePayloadInput(input)) payload.set(relative, bytes);

    return input;
  });
}

/** Environment for the pinned production dependency materialization. */
function standaloneEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };

  for (const name of Object.keys(env))
    if (
      ['NODE_OPTIONS', 'BUN_OPTIONS', 'BUN_BE_BUN', 'VIDA_STANDALONE_ROOT', 'VIDA_STANDALONE_EXECUTABLE'].includes(
        name.toUpperCase(),
      )
    )
      delete env[name];

  return env;
}

function spawnErrorMessage(error: Error | undefined): string {
  return error?.message ?? '';
}

export async function writeStandalonePayload(
  file: string,
  payload: Record<string, string | Uint8Array>,
): Promise<void> {
  const bytes = await new Bun.Archive(payload, { compress: 'gzip' }).bytes();
  assert.ok(bytes[0] === 0x1f && bytes[1] === 0x8b, 'Standalone payload must be gzip');
  writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
}

export function standaloneEntrySource(input: {
  readonly root: string;
  readonly index: SourceInput[];
  readonly payloadId: string;
  readonly resourceIndexDigest: string;
  readonly version: string;
  readonly pin: string;
  readonly bin: BuildPackageManifest['bin'];
}): string {
  const { root, index, payloadId, resourceIndexDigest, version, pin, bin } = input;
  const entry = path.join(root, 'bin/standalone.ts').replaceAll('\\', '/');

  return `import payload from './payload.tar.gz' with {type:'file'}; import {runStandalone} from ${JSON.stringify(entry)}; await runStandalone({payload,index:${JSON.stringify(index)},payloadId:${JSON.stringify(payloadId)},resourceIndexDigest:${JSON.stringify(resourceIndexDigest)},version:${JSON.stringify(version)},pin:${JSON.stringify(pin)},bin:${JSON.stringify(bin)}});`;
}

/** Bun 1.5 AOT omits the interpreter needed by BUN_BE_BUN child commands. */
export function standaloneCompileOptions(outfile: string) {
  return {
    outfile,
    autoloadDotenv: false,
    autoloadBunfig: false,
    autoloadPackageJson: false,
    autoloadTsconfig: false,
  };
}

type StandaloneVerificationInput = {
  readonly root: string;
  readonly folder?: string;
};

function assertStandaloneInventory(folder: string, file: string, message: string): void {
  assert.deepEqual(readdirSync(folder).sort(), [manifestName, file].sort(), message);
}

function verifyStandaloneSnapshot(input: StandaloneVerificationInput, expectedManifest?: Buffer) {
  const { root, folder = path.join(input.root, 'dist/standalone') } = input;
  resourceDirectory(root);
  resourceDirectory(folder);
  assert.equal(Bun.version, readPin(root));
  checkManifest(root, Bun.version);
  const manifestPath = path.join(folder, manifestName);
  const manifestBytes = readResource(folder, manifestName);

  if (expectedManifest)
    assert.ok(manifestBytes.equals(expectedManifest), 'Standalone publication manifest differs from build output');
  const manifest = standaloneManifest(manifestBytes);
  assert.equal(manifest.schema, 'VidaStandaloneBuild/v1');
  const packageBytes = readResource(root, 'package.json');
  assert.equal(manifest.version, buildPackageManifest(packageBytes).version);
  assert.equal(manifest.pin, Bun.version);
  assert.equal(manifest.target, targetName());
  assert.deepEqual(
    manifest.inputs,
    sourceInputs(root),
    'Standalone inputs changed; rebuild the current generated output',
  );
  assertStandalonePackageInputs(packageBytes, manifest.inputs);
  assert.equal(manifest.asset.file, 'vida-agent-' + manifest.target + (process.platform === 'win32' ? '.exe' : ''));
  assertStandaloneInventory(folder, manifest.asset.file, 'Standalone output inventory differs');
  const bytes = readResource(folder, manifest.asset.file);
  assert.equal(bytes.length, manifest.asset.bytes);
  assert.equal(resourceDigest(bytes), manifest.asset.sha256);
  const executable = path.join(folder, manifest.asset.file);
  assert.deepEqual(inspectNativeIdentity(executable), {
    schema: 'VidaStandaloneIdentity/v1',
    version: manifest.version,
    pin: manifest.pin,
    target: manifest.target.slice('bun-'.length),
    payloadId: manifest.payloadId,
    resourceIndexDigest: manifest.payloadId,
  });
  assert.equal(runStandaloneProbe(executable, 'cli'), manifest.pin, 'Standalone Bun CLI pin differs');
  assert.ok(
    readResource(folder, manifest.asset.file).equals(bytes),
    'Standalone asset changed during identity inspection',
  );
  assert.ok(
    readResource(folder, manifestName).equals(manifestBytes),
    'Standalone manifest changed during identity inspection',
  );
  assertStandaloneInventory(
    folder,
    manifest.asset.file,
    'Standalone output inventory changed during identity inspection',
  );
  assert.deepEqual(sourceInputs(root), manifest.inputs, 'Standalone source changed during identity inspection');

  return {
    manifestPath,
    manifestBytes,
    assetBytes: bytes,
    asset: {
      path: path.join(folder, manifest.asset.file),
      target: manifest.target,
      bytes: bytes.length,
      sha256: manifest.asset.sha256,
    },
  };
}

export async function verifyStandalone(input: StandaloneVerificationInput): Promise<BuildResult> {
  const { manifestPath, asset } = verifyStandaloneSnapshot(input);

  return { manifestPath, assets: [asset] };
}

export async function buildStandalone(input: { readonly root: string }): Promise<BuildResult> {
  const { root } = input;
  resourceDirectory(root);
  assert.equal(Bun.version, readPin(root));
  checkManifest(root, Bun.version);
  assert.ok(
    (process.platform === 'win32' && process.arch === 'x64') ||
      (process.platform === 'linux' && ['x64', 'arm64'].includes(process.arch)),
    'Standalone target is not implemented',
  );
  const destination = path.join(root, 'dist/standalone');

  if (resourceEntryExists(destination)) return verifyStandalone({ root });
  const destinationParent = path.dirname(destination);
  resourceDirectory(destinationParent);
  const destinationParentIdentity = ownedDirectoryIdentity(destinationParent);
  const payload = new Map<string, Uint8Array>();
  const inputs = sourceInputs(root, payload);
  const packageBytes = payloadEntry(payload, 'package.json');
  assertStandalonePackageInputs(packageBytes, inputs);
  const manifest = buildPackageManifest(packageBytes);
  const stageWorkspace = ownedTempWorkspace('vida-native-build-');
  const stage = stageWorkspace.dir;
  let publication: string | undefined;
  let publicationIdentity: OwnedDirectoryIdentity | undefined;
  let primaryFailure: { readonly error: unknown } | undefined;

  try {
    for (const relative of ['package.json', 'bun.lock', 'bunfig.toml'])
      writeFileSync(path.join(stage, relative), payloadEntry(payload, relative));
    const env = standaloneEnvironment();

    const result = spawnSync(
      process.execPath,
      [
        '--no-env-file',
        '--config=' + path.join(stage, 'bunfig.toml'),
        'install',
        '--frozen-lockfile',
        '--production',
        '--backend=copyfile',
        '--linker=hoisted',
        '--ignore-scripts',
        '--prefer-offline',
      ],
      {
        cwd: stage,
        env,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 180_000,
        maxBuffer: 16 * 1024 * 1024,
      },
    );

    assert.equal(result.error, undefined, spawnErrorMessage(result.error));
    assert.equal(result.signal, null);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    const entries = inputs.filter(isStandalonePayloadInput);

    for (const { path, bytes } of await captureStandaloneDependencies(stage)) {
      payload.set(path, bytes);
      entries.push({ path, bytes: bytes.length, sha256: resourceDigest(bytes) });
    }

    entries.sort((a, b) => a.path.localeCompare(b.path, 'en'));
    verifyDependencyManifests(stage, manifest.dependencies, payload);

    const resourceIndexDigest = resourceDigest(JSON.stringify(entries)),
      payloadId = resourceIndexDigest,
      payloadPath = path.join(stage, 'payload.tar.gz');

    const payloadArchive = sortedPayload(entries, payload);
    await writeStandalonePayload(payloadPath, payloadArchive);
    const entry = path.join(stage, 'entry.mjs');
    writeFileSync(
      entry,
      standaloneEntrySource({
        root,
        index: entries,
        payloadId,
        resourceIndexDigest,
        version: manifest.version,
        pin: Bun.version,
        bin: manifest.bin,
      }),
    );
    const output = path.join(stage, 'output');
    mkdirSync(output);
    const file = 'vida-agent-' + targetName() + (process.platform === 'win32' ? '.exe' : '');

    const built = await Bun.build({
      entrypoints: [entry],
      target: 'bun',
      format: 'esm',
      env: 'disable',
      minify: { whitespace: true, syntax: true, identifiers: false, keepNames: true },
      compile: standaloneCompileOptions(path.join(output, file)),
    });

    assert.ok(built.success, JSON.stringify(built.logs));
    assert.deepEqual(sourceInputs(root), inputs, 'Standalone source changed during build');
    const bytes = readResource(output, file);

    const manifestBytes = Buffer.from(
      JSON.stringify(
        {
          schema: 'VidaStandaloneBuild/v1',
          version: manifest.version,
          pin: Bun.version,
          target: targetName(),
          inputs,
          payloadId,
          asset: { file, bytes: bytes.length, sha256: resourceDigest(bytes) },
        },
        null,
        2,
      ) + '\n',
    );

    assert.ok(!resourceEntryExists(destination), 'Standalone output appeared during build');
    // Build staging can be on another volume. Copy files exclusively into an owned sibling, then publish once.
    publication = mkdtempSync(path.join(path.dirname(destination), '.standalone-pending-'));
    publicationIdentity = ownedDirectoryIdentity(publication);
    writeFileSync(path.join(publication, file), bytes, { flag: 'wx', mode: 0o755 });
    writeFileSync(path.join(publication, manifestName), manifestBytes, { flag: 'wx', mode: 0o600 });
    const verifiedPublication = verifyStandaloneSnapshot({ root, folder: publication }, manifestBytes);
    assert.deepEqual(
      ownedDirectoryIdentity(publication),
      publicationIdentity,
      'Standalone publication directory changed',
    );
    assert.deepEqual(
      ownedDirectoryIdentity(destinationParent),
      destinationParentIdentity,
      'Standalone output parent changed',
    );
    assert.ok(!resourceEntryExists(destination), 'Standalone output conflict');
    renameSync(publication, destination);
    assert.deepEqual(
      ownedDirectoryIdentity(destinationParent),
      destinationParentIdentity,
      'Standalone output parent changed',
    );
    assert.ok(
      readResource(destination, file).equals(verifiedPublication.assetBytes),
      'Published standalone asset differs',
    );
    assert.ok(
      readResource(destination, manifestName).equals(verifiedPublication.manifestBytes),
      'Published standalone manifest differs',
    );
    assertStandaloneInventory(destination, file, 'Published standalone inventory differs');

    return {
      manifestPath: path.join(destination, manifestName),
      assets: [{ ...verifiedPublication.asset, path: path.join(destination, file) }],
    };
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [() => removeOwnedDirectory(publication, publicationIdentity), () => cleanupOwnedWorkspace(stageWorkspace)],
      primaryFailure,
    );
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.ok(
    [3, 4].includes(process.argv.length) &&
      (process.argv[2] === '--build' || process.argv[2] === '--verify') &&
      (process.argv.length === 3 || process.argv[3] === '--quiet'),
    'Usage: build-standalone.ts --build|--verify',
  );
  const root = path.resolve(import.meta.dirname, '..');
  const result = await (process.argv[2] === '--build' ? buildStandalone({ root }) : verifyStandalone({ root }));

  if (process.argv[3] !== '--quiet') console.log(JSON.stringify(result));
}
