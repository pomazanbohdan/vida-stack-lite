import { test } from 'bun:test';
import {
  completedSourceRecoveryCase,
  ownedFixture,
  fixtureTimeout,
} from './helpers/initial-source-continuation-shared.ts';

test(
  'recovers the exact completed Initial Source writer report into a readonly follow-up under current code',
  ownedFixture(import.meta.path, completedSourceRecoveryCase('none')),
  fixtureTimeout,
);
