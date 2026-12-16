/**
 * Project configuration input digest leaf: projectConfigurationInputDigest,
 * the COMPONENT_KEYS component-key table, and the ComponentKey type, moved
 * verbatim from project-configuration.ts (lane B-E20bz77, SCC config B
 * project-configuration input digest leaf). The formerly module-private
 * surface gained only the export prefix where former owners import it back.
 * The leaf imports only the A2 snapshot leaf, the A1 error leaf, contracts
 * and project-paths, never a config-cluster owner, so it cannot take part
 * in a config-cluster cycle.
 */

import { isPlainRecord } from '../contracts/public-ingress.js';
import { isStringValue } from '../contracts/predicate-primitives.js';
import { snapshotRuntimeConfig } from './config-json-snapshot-boundary.js';
import { PROJECT_CONFIGURATION_PATHS } from './project-paths.js';
import { MAX_CONFIG_BYTES, RuntimeConfigError } from './runtime-config-error-boundary.js';

export type ComponentKey = keyof typeof PROJECT_CONFIGURATION_PATHS;

export const COMPONENT_KEYS: readonly ComponentKey[] = ['project', 'agents', 'flows'];

/** Hash the bounded fixed inputs without parsing YAML, for a validated loader-cache lookup. */
export function projectConfigurationInputDigest(inputs: unknown): string {
  const sources = snapshotRuntimeConfig(inputs);

  if (
    Object.keys(PROJECT_CONFIGURATION_PATHS).length !== COMPONENT_KEYS.length ||
    !isPlainRecord(sources) ||
    Object.keys(sources).length !== COMPONENT_KEYS.length
  )
    throw new RuntimeConfigError('Project configuration requires exactly project, agents and flows text inputs.');
  const binding = new Bun.CryptoHasher('sha256').update('VidaProjectConfigurationInputs/v1\0');
  let bytes = 0;

  for (const key of COMPONENT_KEYS) {
    const raw = sources[key];

    if (!isStringValue(raw)) throw new RuntimeConfigError('Project configuration input must be UTF-8 text.');
    const size = Buffer.byteLength(raw, 'utf8');
    bytes += size;

    if (bytes > MAX_CONFIG_BYTES) throw new RuntimeConfigError('Project configuration inputs exceed the byte budget.');

    if (Buffer.from(raw, 'utf8').toString('utf8') !== raw)
      throw new RuntimeConfigError('Project configuration input contains invalid Unicode.');
    binding.update(PROJECT_CONFIGURATION_PATHS[key]).update('\0').update(String(size)).update('\0').update(raw);
  }

  return binding.digest('hex');
}
