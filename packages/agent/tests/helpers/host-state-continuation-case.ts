import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { cleanupContinuationFixtures, retainContinuationFixtureRoot } from './delivered-work-continuation-fixture.ts';

export async function withContinuationCleanup(body: (root: string) => Promise<void> | void): Promise<void> {
  const root = mkdtempSync(path.join(tmpdir(), 'delivered-work-continuation-'));
  retainContinuationFixtureRoot(root);
  let primaryFailure: { error: unknown } | undefined;

  try {
    await body(root);
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          cleanupContinuationFixtures();
        },
      ],
      primaryFailure,
    );
  }
}
