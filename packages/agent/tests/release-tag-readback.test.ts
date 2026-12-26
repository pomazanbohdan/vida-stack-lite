import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { MemoryGitHub, publish } from './helpers/github-publication.ts';

test('created tag readback tolerates only temporary absence without repeating writes', async () => {
  const api = new MemoryGitHub();
  api.hiddenRefReads = 2;
  assert.equal((await publish(api)).status, 'published');
  assert.deepEqual(api.refWaits, [1000, 3000]);
  assert.deepEqual(
    api.mutations.filter((item) => item.startsWith('POST /git/')),
    ['POST /git/tags', 'POST /git/refs'],
  );

  for (const fault of ['missing', 'different', 'transport'] as const) {
    const failed = new MemoryGitHub();

    if (fault === 'missing') failed.hiddenRefReads = 6;
    else failed.refFault = fault;

    const reason = {
      missing: /release tag missing/,
      different: /created tag ref differs/,
      transport: /ref transport failed/,
    };

    await assert.rejects(publish(failed), reason[fault]);
    assert.deepEqual(failed.refWaits, fault === 'missing' ? [1000, 3000, 8000, 16000, 32000] : []);
    assert.deepEqual(failed.mutations, ['POST /git/tags', 'POST /git/refs']);
  }
});
