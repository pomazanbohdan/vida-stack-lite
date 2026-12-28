import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import {
  applyInstructionActivationUseWriteAsync,
  prepareInstructionActivationUseWrite,
  readHistoricalObservedActivationUse,
  readHistoricalObservedResearchLineage,
} from '../src/research-decision.ts';
import { HostStateStore, openHostStateDatabase } from '../src/host-state.ts';
import { deriveWorkspaceId } from '../src/workspace-identity.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../src/config/storage-read-admission.ts';
import { createHistoricalResearchFixture } from './helpers/historical-research-fixture.ts';

test('activation reservation and replay bind the exact preceding history and the issued use', async () => {
  const f = createHistoricalResearchFixture();
  const workspace = deriveWorkspaceId('synthetic-repository', f.root);
  const db = openHostStateDatabase(f.root, 'host-state.sqlite', workspace);

  try {
    const host = new HostStateStore(db, workspace, undefined, undefined, undefined, undefined, f.root);

    const input = {
      root: f.root,
      host_state: host,
      binding: f.binding,
      use: f.activationUse,
      readCurrent: () => f.binding,
    };

    const file = path.join(f.root, f.historyPath);
    unlinkSync(file);
    const plan = await prepareInstructionActivationUseWrite(input);
    expect(plan.history_pre_sha256).toBeNull();
    const apply = () => applyInstructionActivationUseWriteAsync({ ...input, plan });
    expect((await apply()).replay).toBe(false);
    expect((await apply()).replay).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe(f.historyBytes);

    const { digest: _prior, ...body } = { ...f.activationUse, use_id: 'use-' + '8'.repeat(40) };
    const second = { ...input, use: { ...body, digest: canonicalJsonDigest(body) } };
    const next = await prepareInstructionActivationUseWrite(second);
    expect(next.history_pre_sha256).toBe(plan.history_sha256);
    const append = () => applyInstructionActivationUseWriteAsync({ ...second, plan: next });
    expect((await append()).replay).toBe(false);
    expect((await append()).replay).toBe(true);
    expect(readHistoricalObservedActivationUse({ ...input, feature: f.feature, plan })).toEqual(f.activationUse);
    await expect(apply()).rejects.toThrow('changed after reservation');
    f.write(f.historyPath, f.historyBytes);

    const { digest: _digest, ...wrong } = { ...plan, history_pre_sha256: 'a'.repeat(64) };
    const rebound = { ...wrong, digest: canonicalJsonDigest(wrong) };
    await expect(applyInstructionActivationUseWriteAsync({ ...input, plan: rebound })).rejects.toThrow('reservation');

    f.write(f.historyPath, f.historyBytes.trimEnd());
    await expect(prepareInstructionActivationUseWrite(second)).rejects.toThrow('framing');
    f.write(f.historyPath, '\n');
    await expect(prepareInstructionActivationUseWrite(input)).rejects.toThrow('framing');
    f.write(f.historyPath, Buffer.from([0xff]));
    await expect(prepareInstructionActivationUseWrite(input)).rejects.toThrow('exact UTF-8');
    f.write(f.historyPath, '');
    const empty = await prepareInstructionActivationUseWrite(input);
    expect(empty.history_pre_sha256).toBe(createHash('sha256').update('').digest('hex'));
    expect((await applyInstructionActivationUseWriteAsync({ ...input, plan: empty })).replay).toBe(false);
    await expect(prepareInstructionActivationUseWrite(input)).rejects.toThrow('already exists');
  } finally {
    closeWorkspaceDatabaseWithAdmission(db);
    f.dispose();
  }
});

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
