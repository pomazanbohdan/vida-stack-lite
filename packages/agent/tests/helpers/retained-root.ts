import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export async function withRetainedRoot(prefix: string, diagnostic: string, check: (root: string) => Promise<void>) {
  const root = mkdtempSync(path.join(tmpdir(), prefix));

  try {
    await check(root);
  } catch (error) {
    console.error(diagnostic + root);
    throw error;
  }

  rmSync(root, { recursive: true, force: true });
}
