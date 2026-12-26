import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { foreignSpawnSyncResult } from '../tooling/coverage-cli-child.ts';

test('foreign CLI launch preserves native spawn failure without claiming completion', () => {
  const missing = path.join(tmpdir(), 'missing-cli-' + randomUUID());
  const native = spawnSync(missing, [], { encoding: 'utf8' });
  const result = foreignSpawnSyncResult(native);
  expect(result.error).toBe(native.error);
  expect(result.signal).toBeNull();
  expect(result.error).toMatchObject({ code: 'ENOENT' });
  expect(result.status).toBeNull();
});
