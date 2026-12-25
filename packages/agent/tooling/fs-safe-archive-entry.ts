import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ensureFsSafeAttestation } from '../src/config/safe-repository-access.ts';
import type { AgentFsSafeArchiveModule } from './release-dependency-types.ts';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import { isFunctionValue } from '../src/contracts/predicate-primitives.ts';

/** Resolve the archive API from the caller's qualified Agent package, never the root adapter workspace. */
export function fsSafeArchiveEntry(packageRoot: string): string {
  return createRequire(path.join(packageRoot, 'package.json')).resolve('@openclaw/fs-safe/archive');
}

function isArchiveModule(value: unknown): value is AgentFsSafeArchiveModule {
  return (
    isRecord(value) &&
    isFunctionValue(value.readArchiveEntry) &&
    isFunctionValue(value.loadZipArchiveWithPreflight) &&
    isFunctionValue(value.extractArchive)
  );
}

/**
 * Load the archive API only after attestation, which installs the Windows Bun close
 * bridge. Without it native extraction calls libuv `uv_fs_close` and Bun panics.
 */
export async function importFsSafeArchive(packageRoot: string): Promise<AgentFsSafeArchiveModule> {
  if (!(await ensureFsSafeAttestation())) throw new Error('fs-safe package attestation is not established');

  const loaded: unknown = await import(pathToFileURL(fsSafeArchiveEntry(packageRoot)).href);

  if (!isArchiveModule(loaded)) throw new Error('qualified archive API is malformed');

  return loaded;
}
