import assert from 'node:assert/strict';
import { validateDependencyCache } from '../../../../tooling/agent/release-ci-evidence.ts';

export function assertCacheReceipts(
  keyTemplate: string,
  restoreTemplate: string,
  hashExpression: string,
  selectedBunPin: string,
) {
  for (const [os, arch] of [
    ['Windows', 'X64'],
    ['Linux', 'X64'],
  ]) {
    const expand = (value: string, digest: string) =>
      value
        .replace('${{ runner.os }}', os!)
        .replace('${{ runner.arch }}', arch!)
        .replace('${{ steps.bun.outputs.bun-version }}', selectedBunPin)
        .replace(hashExpression, digest);

    const key = expand(keyTemplate, 'a'.repeat(64));
    const prefix = expand(restoreTemplate, '');
    const later = expand(keyTemplate, 'b'.repeat(64));
    const old = `vida-bun-install-v1-${os}-${arch}-bun-${selectedBunPin}-${'a'.repeat(64)}`;
    const oldPrefix = old.slice(0, -64);
    const fenced = `vida-bun-install-v1-${os}-${arch}-release3-bun-${selectedBunPin}-${'a'.repeat(64)}`;
    const earlier = `vida-bun-install-v1-${os}-${arch}-release2-bun-${selectedBunPin}-${'a'.repeat(64)}`;
    assert.equal(prefix, `vida-bun-install-v1-${os}-${arch}-release4-bun-${selectedBunPin}-`);
    assert.ok(key.startsWith(prefix) && later.startsWith(prefix));
    assert.ok(!old.startsWith(key) && !old.startsWith(prefix));
    assert.ok(!key.startsWith(old) && !key.startsWith(oldPrefix));
    assert.ok(!fenced.startsWith(prefix) && !earlier.startsWith(prefix));

    const receipt = {
      id: 1,
      key,
      ref: 'refs/heads/main',
      version: 'v1',
      size_in_bytes: 1,
      restore: 'hit',
      matched_key: key,
      save: 'confirmed',
      save_action: 'skipped',
    };

    assert.deepEqual(validateDependencyCache(receipt), receipt);
    const oldReceipt = { ...receipt, key: old, matched_key: old };
    assert.deepEqual(validateDependencyCache(oldReceipt), oldReceipt);
    const fencedReceipt = { ...receipt, key: fenced, matched_key: fenced };
    assert.deepEqual(validateDependencyCache(fencedReceipt), fencedReceipt);
    const earlierReceipt = { ...receipt, key: earlier, matched_key: earlier };
    assert.deepEqual(validateDependencyCache(earlierReceipt), earlierReceipt);
    const fallbackReceipt = { ...receipt, restore: 'miss', matched_key: later, save_action: 'success' };
    assert.deepEqual(validateDependencyCache(fallbackReceipt), fallbackReceipt);
    const keyPattern = new RegExp('^' + prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[a-f0-9]{64}$');
    assert.ok(keyPattern.test(key) && keyPattern.test(later));

    for (const invalid of [
      old,
      fenced,
      earlier,
      prefix + 'a'.repeat(63),
      prefix + 'a'.repeat(65),
      prefix + 'z'.repeat(64),
    ]) {
      assert.ok(!keyPattern.test(invalid));
      assert.throws(() =>
        validateDependencyCache({ ...receipt, restore: 'miss', matched_key: invalid, save_action: 'success' }),
      );
    }
  }
}
