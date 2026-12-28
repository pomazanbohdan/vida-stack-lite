import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { readHistoricalObservedResearchLineage } from '../src/research-decision.ts';
import { createHistoricalResearchFixture } from './helpers/historical-research-fixture.ts';

test('historical research lineage reads an admitted prefix without a write gate and rejects altered lineage', () => {
  const f = createHistoricalResearchFixture();

  const input: Parameters<typeof readHistoricalObservedResearchLineage>[0] = {
    root: f.root,
    feature: f.feature,
    plan: f.plan,
    activation_plan: f.activationPlan,
    activation_use: f.activationUse,
  };

  const read = () => readHistoricalObservedResearchLineage(input);
  const bytes = (relative: string) => readFileSync(path.join(f.root, ...relative.split('/')));

  const snapshot = () => ({
    record: bytes(f.recordPath),
    history: bytes(f.historyPath),
    changelog: bytes(f.changelogPath),
  });

  const original = snapshot();

  try {
    expect(read()).toEqual(f.result);
    expect(snapshot()).toEqual(original);

    const suffix = Buffer.from(f.changelogBytes.replace('documentation-event-', 'other-event-'));
    f.write(f.changelogPath, Buffer.concat([original.changelog, suffix]));
    expect(read()).toEqual(f.result);
    const actor = suffix.indexOf('fixture-agent');
    expect(actor).toBeGreaterThan(0);
    suffix[actor] = 0xff;
    f.write(f.changelogPath, Buffer.concat([original.changelog, suffix]));
    expect(read).toThrow('exact UTF-8');
    f.write(f.changelogPath, original.changelog);

    const { digest: _useDigest, ...previous } = { ...f.activationUse, use_id: 'use-' + '9'.repeat(40) };
    const prefix = JSON.stringify({ ...previous, digest: canonicalJsonDigest(previous) }) + '\r\n';
    const history = prefix + f.historyBytes;

    const { digest: _planDigest, ...body } = {
      ...f.activationPlan,
      history_pre_sha256: createHash('sha256').update(prefix).digest('hex'),
      history_sha256: createHash('sha256').update(history).digest('hex'),
    };

    const activation_plan = { ...body, digest: canonicalJsonDigest(body) };
    const readExtended = () => readHistoricalObservedResearchLineage({ ...input, activation_plan });
    f.write(f.historyPath, history);
    expect(readExtended()).toEqual(f.result);
    f.write(f.historyPath, history + f.historyBytes);
    expect(readExtended).toThrow('duplicate use_id');
    f.write(f.historyPath, original.history);

    for (const [key, file, from, to] of [
      ['record', f.recordPath, 'The sources agree.', 'Tampered finding.'],
      ['history', f.historyPath, f.activationUse.use_id, 'use-tampered'],
      ['changelog', f.changelogPath, 'fixture-agent', 'foreign-agent'],
    ] as const) {
      const tampered = Buffer.from(original[key].toString('utf8').replace(from, to));
      expect(tampered).not.toEqual(original[key]);
      f.write(file, tampered);
      expect(read).toThrow();
      expect(snapshot()).toEqual({ ...original, [key]: tampered });
      f.write(file, original[key]);
    }

    const { digest: _digest, ...foreignBody } = {
      ...f.activationPlan,
      binding: { ...f.activationPlan.binding, scope_id: 'foreign-scope' },
    };

    const foreignActivationPlan = { ...foreignBody, digest: canonicalJsonDigest(foreignBody) };
    expect(() => readHistoricalObservedResearchLineage({ ...input, activation_plan: foreignActivationPlan })).toThrow();
    expect(snapshot()).toEqual(original);
  } finally {
    f.dispose();
  }
});
