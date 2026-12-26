import { test } from 'bun:test';
import {
  completedSourceRecoveryCase,
  ownedFixture,
  fixtureTimeout,
} from './helpers/initial-source-continuation-shared.ts';

test(
  'refreshes SAME prepared code plan with unchanged Host state and guarded crash concurrency',
  ownedFixture(import.meta.path, completedSourceRecoveryCase('guards')),
  fixtureTimeout,
);

test(
  'retries SAME prepared code plan after terminated publication before replacement',
  ownedFixture(import.meta.path, completedSourceRecoveryCase('crash-before')),
  fixtureTimeout,
);
