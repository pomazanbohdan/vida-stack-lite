// ISC rec-none recovery chunk extracted from tests/initial-source-continuation.test.ts
// (lane B-E20bz121, S10-P2 chunk pilot). The registration below is verbatim from the
// original file modulo the explicit child re-run target: this chunk file spawns itself
// as the fixture child so the recovered report scenario executes from this chunk.
import { fileURLToPath } from 'node:url';
import { completedSourceRecoveryCase, registerFixtureTest } from './helpers/initial-source-continuation-shared.ts';

registerFixtureTest(
  'recovers the exact completed Initial Source writer report into a readonly follow-up under current code',
  completedSourceRecoveryCase('none'),
  fileURLToPath(import.meta.url),
);
