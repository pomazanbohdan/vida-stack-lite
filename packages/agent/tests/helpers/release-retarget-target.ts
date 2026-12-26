import { existsSync } from 'node:fs';
import path from 'node:path';
import { releaseSourceBinding } from '../../bin/local-release-artifacts.ts';
import { releaseDigest as sha, releaseJSON as json } from '../../src/config/local-release-artifacts-boundary.ts';
import type { CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import { standaloneBuildInputInventory } from '../../tooling/maintained-source-inventory.ts';
import { read, fixtureJSONRecord } from './release-retarget-data.ts';
import { operation, version } from './release-retarget-core.ts';
import { write, metadata } from './release-retarget-candidate.ts';

function captureTargetFixtureInputs(root: string) {
  const buildInputs = new Map<string, Buffer>();

  for (const file of standaloneBuildInputInventory(path.join(root, 'packages/agent')))
    buildInputs.set(file, read(root, 'packages/agent/' + file));
  const readMember = (file: string) => buildInputs.get(file) ?? read(root, 'packages/agent/' + file);

  const manifest = fixtureJSONRecord(
    readMember('package.json').toString('utf8'),
    'captured package manifest is malformed',
  );

  const inputs = [...buildInputs].map(([file, bytes]) => ({ path: file, bytes: bytes.length, sha256: sha(bytes) }));

  const members = { 'package/package.json': json(manifest) };

  if (existsSync(path.join(root, 'packages/agent/lib.js')))
    Object.assign(members, { 'package/lib.js': readMember('lib.js') });

  Object.assign(members, {
    'package/dist/src/index.d.ts': readMember('dist/src/index.d.ts'),
    'package/dist/src/trusted-host.d.ts': readMember('dist/src/trusted-host.d.ts'),
    ...Object.fromEntries([...buildInputs].map(([file, bytes]) => ['package/' + file, bytes])),
  });

  return { inputs, members, pin: readMember('.bun-version').toString('utf8').trim() };
}

async function targetCandidateFixture(
  root: string,
  target: 'bun-linux-x64' | 'bun-windows-x64',
  manifestTarget = target,
  selectedOperation = operation,
  selectedVersion = version,
  source = captureTargetFixtureInputs(root),
  issuedBinding?: string,
) {
  const file = 'vida-agent-' + manifestTarget + (manifestTarget.startsWith('bun-windows-') ? '.exe' : '');
  const asset = Buffer.from('inert asset ' + manifestTarget);

  const native = {
    schema: 'VidaStandaloneBuild/v1',
    version: selectedVersion,
    pin: source.pin,
    target: manifestTarget,
    payloadId: sha('inert embedded payload'),
    inputs: source.inputs,
    asset: { file, bytes: asset.length, sha256: sha(asset) },
  };

  const manifestBytes = Buffer.from(json(native));

  const contents = {
    ...source.members,
    'package/dist/standalone/manifest.json': manifestBytes,
    ['package/dist/standalone/' + file]: asset,
  };

  const bytes = Buffer.from(await new Bun.Archive(contents, { compress: 'gzip' }).bytes());

  const files = Object.entries(contents).map(([file, value]) => ({
    path: file.slice(8),
    size: Buffer.byteLength(value),
  }));

  const archivePath = '.tmp/' + target + '/vida-agent-' + selectedVersion + '.tgz';
  const candidatePath = '.tmp/' + target + '.json';
  write(root, archivePath, bytes);
  write(root, candidatePath, {
    schema: 'VidaNativeRetargetCandidate/v2',
    operation_id: selectedOperation,
    version: selectedVersion,
    target,
    archive: archivePath,
    pack_metadata: metadata(bytes, files, selectedVersion),
    source_binding: issuedBinding ?? releaseSourceBinding(root).source_binding,
  });

  return { candidatePath, bytes, manifestBytes, asset, assetFile: file };
}

/** Pins the fixture package to the running Bun: engines, packageManager and .bun-version must agree. */
function pinRunningBun(root: string, overrides: Record<string, CanonicalJsonValue>) {
  const file = 'packages/agent/package.json';
  write(root, file, {
    ...fixtureJSONRecord(read(root, file).toString(), 'fixture manifest is not a record'),
    ...overrides,
    packageManager: `bun@${Bun.version}`,
    engines: { bun: Bun.version, node: '24.0.0', npm: '12.x' },
  });
  write(root, 'packages/agent/.bun-version', Bun.version + '\n');
}

export { targetCandidateFixture, captureTargetFixtureInputs, pinRunningBun };
