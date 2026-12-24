import { readRuntimePackageResourceText, runtimePackageAccess } from './runtime-package-access.js';
import type { SafeRepositoryAccess } from './safe-repository-access.js';
import { RUNTIME_INITIALIZATION_PATH } from './project-paths.js';
import { validateRuntimeInitializationReceipt } from './runtime-initialization-receipt-validation.js';

export type { RuntimeInitializationReceipt } from './runtime-initialization-receipt-validation.js';

/** Read through the same containment boundary as configuration and retain exact CAS bytes. */
export function readRuntimeInitializationReceipt(access: SafeRepositoryAccess) {
  const bytes = access.readBytes(RUNTIME_INITIALIZATION_PATH, 'runtime initialization receipt');
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const value: unknown = JSON.parse(text);

  const schema = readRuntimePackageResourceText(
    runtimePackageAccess(),
    'schemas/runtime-initialization.v1.schema.json',
    'initialization schema',
  );

  return { receipt: validateRuntimeInitializationReceipt(value, schema), bytes };
}
