import assert from 'node:assert/strict';
import { spawn as fixtureSpawn } from 'node:child_process';
import { spyOn } from 'bun:test';
import { type RetargetCase } from './release-retarget-core.ts';

const adapterCases: RetargetCase[] = [
  [
    'fixture spawn adapter intercepts imported owner binding',
    async () => {
      const childProcess = await import('node:child_process');

      const adapter = spyOn(childProcess, 'spawn').mockImplementation(() => {
        throw Error('fixture spawn stopped');
      });

      try {
        assert.throws(() => fixtureSpawn(process.execPath, ['--version']), /fixture spawn stopped/);
      } finally {
        adapter.mockRestore();
      }
    },
  ],
];

export { adapterCases };
