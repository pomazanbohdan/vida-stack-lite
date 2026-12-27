import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { digest, resolveInstructionActivation } from '../src/research-journal-contract.ts';
import { createHistoricalResearchActivationFixture } from './helpers/historical-research-fixture.ts';

test('read-only activation trusts only an intact current cache and leaves rejected bytes untouched', () => {
  const f = createHistoricalResearchActivationFixture();

  try {
    const { root, feature, activationUse: use } = f;

    const resolve = () =>
      resolveInstructionActivation(
        {
          intent: use.trigger,
          risk: use.risk,
          lane: use.lane,
          phase: use.phase,
          lifecycle_phase: use.phase,
          contour: use.scope_id,
          scope_id: use.scope_id,
          work_item_id: use.work_item_id,
          source_revision: use.source_revision,
          artifact_kind: 'synthesis',
          triggers: [use.trigger],
          required_instruction_ids: [],
        },
        { root, write_cache: false },
      );

    const cold = resolve();
    expect(cold.cache_status).toBe('cold');
    expect(use.source_digests.length).toBeGreaterThan(0);

    const cache = {
      schema: 'InstructionActivationCache/v1',
      cache_key: digest({
        registry_digest: use.registry_digest,
        revision: cold.registry_revision,
        context: cold.context,
      }),
      registry_digest: use.registry_digest,
      registry_revision: cold.registry_revision,
      context_digest: cold.context_digest,
      instruction_ids: use.instruction_ids,
      source_digests: use.source_digests,
      created_at: '2025-01-01T00:00:00Z',
    };

    const file = feature.paths.cache;
    f.write(file, JSON.stringify(cache));
    expect(resolve()).toEqual({ ...cold, cache_status: 'hit' });

    for (const bytes of [
      '{',
      JSON.stringify({ ...cache, extra: true }),
      JSON.stringify({ ...cache, registry_revision: cache.registry_revision + 1 }),
      JSON.stringify({ ...cache, created_at: '9999-01-01T00:00:00Z' }),
      JSON.stringify({ ...cache, source_digests: cache.source_digests.map((item) => ({ ...item, extra: true })) }),
      JSON.stringify({
        ...cache,
        source_digests: cache.source_digests.map((item) => ({ ...item, source_sha256: '0'.repeat(64) })),
      }),
    ]) {
      f.write(file, bytes);
      expect(resolve()).toEqual(cold);
      expect(readFileSync(path.join(root, file), 'utf8')).toBe(bytes);
    }
  } finally {
    f.dispose();
  }
});
