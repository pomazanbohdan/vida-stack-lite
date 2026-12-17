// ISC recovery guards + crash-before chunks extracted from tests/initial-source-continuation.test.ts
// (lane B-E20bz122, S10-P2 chunk 2). The registrations below are verbatim from the
// original file modulo the explicit child re-run target: this chunk file spawns itself
// as the fixture child so the recovered report scenarios execute from this chunk.
import { fileURLToPath } from 'node:url';
import { completedSourceRecoveryCase, registerFixtureTest } from './helpers/initial-source-continuation-shared.ts';

registerFixtureTest(
  'refreshes SAME prepared code plan with unchanged Host state and guarded crash concurrency',
  completedSourceRecoveryCase('guards'),
  fileURLToPath(import.meta.url),
);

registerFixtureTest(
  'retries SAME prepared code plan after terminated publication before replacement',
  completedSourceRecoveryCase('crash-before'),
  fileURLToPath(import.meta.url),
);
