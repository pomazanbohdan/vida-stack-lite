type DependencyCacheEvidence = {
  id: number;
  key: string;
  ref: string;
  version: string;
  size_in_bytes: number;
  restore: 'miss';
  matched_key: null;
  save: 'confirmed';
  save_action: 'success';
};

export function dependencyCacheFixture(): DependencyCacheEvidence {
  return {
    id: 1,
    key: 'vida-bun-install-v1-lock-bun-1.4.2-' + 'a'.repeat(64),
    ref: 'refs/heads/main',
    version: 'inert fixture cache version',
    size_in_bytes: 1,
    restore: 'miss',
    matched_key: null,
    save: 'confirmed',
    save_action: 'success',
  };
}

export function pinnedZIPReaderFixture() {
  return {
    declared: { dependencies: { '@openclaw/fs-safe': '0.25.0' } },
    lock: '{"jszip": ["jszip@3.10.2", "", {}]}',
    fsSafe: { name: '@openclaw/fs-safe', version: '0.25.0' },
    zip: { name: 'jszip', version: '3.10.2' },
  };
}
