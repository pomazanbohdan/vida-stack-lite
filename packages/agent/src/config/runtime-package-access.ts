/** Executing-package resource access: the one verified root for package bytes and inventory. */
import { fileURLToPath } from 'node:url';
import { existsSync, realpathSync } from 'node:fs';
import { runtimeExecutableInventory } from '../../tooling/maintained-source-inventory.js';
import path from 'node:path';
import { z } from 'zod';
import { requireSafeRepositoryAccess, type SafeRepositoryAccess } from './safe-repository-access.js';
import { isPlainRecord } from '../contracts/public-ingress.js';
import {
  MAX_RUNTIME_PACKAGE_RESOURCE_BYTES,
  readRuntimePackageSourceResourceBytes,
} from '../orchestration/scoped-source-snapshot.js';
import { assertCondition } from './runtime-config-error-boundary.js';

const resourceRoot = path.dirname(
  path.dirname(fileURLToPath(new URL('../../schemas/agent-runtime-config.v1.schema.json', import.meta.url))),
);

const RUNTIME_PACKAGE_ROOT = existsSync(path.join(resourceRoot, 'package.json'))
  ? resourceRoot
  : path.dirname(resourceRoot);

/** Package resources are owned by the executing npm package, never the consumer. */
export function runtimePackageAccess(): SafeRepositoryAccess {
  const access = requireSafeRepositoryAccess(RUNTIME_PACKAGE_ROOT);

  const manifest = z
    .unknown()
    .parse(JSON.parse(readRuntimePackageResourceText(access, 'package.json', 'runtime package identity')));

  assertCondition(isPlainRecord(manifest), 'runtime package identity differs');
  assertCondition(manifest.name === 'vida-agent', 'runtime package identity differs');

  return access;
}

/** Read one immutable resource from the executing package through its verified byte reader. */
export function readRuntimePackageResourceBytes(
  access: SafeRepositoryAccess,
  target: string,
  label: string,
  maxBytes = MAX_RUNTIME_PACKAGE_RESOURCE_BYTES,
): Buffer {
  assertCondition(
    path.resolve(access.repository_root) === realpathSync(RUNTIME_PACKAGE_ROOT),
    'runtime package access root differs',
  );

  return readRuntimePackageSourceResourceBytes(access, target, label, maxBytes);
}

/** Decode one immutable executing-package resource as strict UTF-8 text. */
export function readRuntimePackageResourceText(
  access: SafeRepositoryAccess,
  target: string,
  label: string,
  maxBytes = MAX_RUNTIME_PACKAGE_RESOURCE_BYTES,
): string {
  const bytes = readRuntimePackageResourceBytes(access, target, label, maxBytes);

  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
}

/** Logical inventory paths never expose a developer home or consumer checkout. */

export function runtimePackageCodePaths(
  bundle: string,
  access: SafeRepositoryAccess = runtimePackageAccess(),
): readonly string[] {
  assertCondition(
    path.resolve(access.repository_root) === realpathSync(RUNTIME_PACKAGE_ROOT),
    'runtime package access root differs',
  );
  // Discovery keeps the existing scanner; byte consumers retain live SafeAccess checks.

  return runtimeExecutableInventory(
    access.repository_root,
    resourceRoot === RUNTIME_PACKAGE_ROOT ? 'source' : 'dist',
  ).map((file) => bundle + '/' + file);
}
