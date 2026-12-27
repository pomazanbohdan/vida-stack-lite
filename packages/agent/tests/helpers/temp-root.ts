import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export function withTempRoot(prefix: string, check: (root: string) => undefined) {
  const root = mkdtempSync(path.join(tmpdir(), prefix));

  try {
    check(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
