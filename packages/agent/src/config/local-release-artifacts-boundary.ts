/**
 * Boundary for the local-release-artifacts path helpers migrated verbatim
 * from bin/local-release-artifacts.ts (pilot B-E20bp). Each symbol keeps its
 * legacy body, rejection message, and declaration order byte-for-byte; the
 * bin and its repair/preparation consumers import them single-owner from
 * here. The moved set is effect-free: version parsing, the release
 * assertion, the unknown-array predicate, the release file identity number
 * guard, and the relative-path validator. The FS-effectful releasePath
 * observer stays with its bin-owned observeReleasePath dependency (later
 * lane); the pack-integrity family stays until its bin-private helper layer
 * moves (B-E20bn STOP).
 */

type ReleaseAssertion = (value: unknown, message: string) => asserts value;

export function parseReleaseVersion(value: unknown): { major: number; minor: number; patch: number } | null {
  const match = typeof value === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(value);

  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);

  return [major, minor, patch].every(Number.isSafeInteger) ? { major, minor, patch } : null;
}

export const requireRelease: ReleaseAssertion = (value, message) => {
  if (!value) throw Error('Local release: ' + message);
};

export function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

export function finiteReleaseIdentityNumber(value: unknown): number {
  requireRelease(typeof value === 'number' && Number.isFinite(value), 'release file identity number invalid');

  return value;
}

export function releaseRelative(value: unknown): string {
  requireRelease(
    typeof value === 'string' &&
      value.length > 0 &&
      value.length <= 1024 &&
      !/[\\\p{Cc}]/u.test(value) &&
      !value.startsWith('/') &&
      value
        .split('/')
        .every(
          (part) =>
            part &&
            part !== '.' &&
            part !== '..' &&
            !/[<>:"|?*]/.test(part) &&
            !/[. ]$/.test(part) &&
            !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
        ),
    'invalid relative path',
  );

  return value;
}
