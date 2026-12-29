import { expect, test } from 'bun:test';
import { mkdirSync, readdirSync, readFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import { CLEAN_INIT_FAULT_CASE_TIMEOUT_MS } from './helpers/consumer-clean-initialization-support.ts';
import { recoverLostAcknowledgements } from './helpers/consumer-clean-initialization-recovery-cases.ts';

test(
  'clean-init recovers real archive, initializer and retirement lost acknowledgements',
  () => recoverLostAcknowledgements(assertRetiredDirectoryCustody),
  CLEAN_INIT_FAULT_CASE_TIMEOUT_MS,
);

async function assertRetiredDirectoryCustody(metadata: string, retry: () => Promise<void>) {
  const directory = path.dirname(metadata);
  const retained = directory + '.retained';
  const bytes = readFileSync(metadata);
  renameSync(directory, retained);
  mkdirSync(directory);

  for (const name of readdirSync(retained)) renameSync(path.join(retained, name), path.join(directory, name));

  await expect(retry()).rejects.toThrow('archive directory identity changed');
  expect(readFileSync(metadata)).toEqual(bytes);
}
