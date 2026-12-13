import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, renameSync } from 'node:fs';
import path from 'node:path';
import { checkManifest, readPin } from './bun.ts';
import {
  assertCommittedReleaseAncestry,
  parseReleaseState,
  parseReleaseVersion,
  readReleaseBytes,
  releaseDirectory,
  releaseDigest,
  releaseJSON,
  releasePath,
  releaseSourceBinding,
  requireRelease,
  saveReleaseState,
  withCommittedReleaseSource,
  withReleaseAdmission,
} from './local-release-artifacts.ts';
import {
  assertReconcileOptionKeys,
  reconcileAllowedOptions,
  reconcileCliContracts,
} from './reconcile-cli-contracts.ts';

const releaseRoot = '.agent/work/agent-local-release';
const intentPath = `${releaseRoot}/preparation.json`;
const manifestPath = 'packages/agent/package.json';
const pendingPath = `${releaseRoot}/pending.json`;
const byteLimit = 8 * 1024 * 1024;

type PreparedRelease = {
  schema: 'VidaLocalReleaseState/v1';
  operation_id: string;
  version: string;
  status: 'awaiting_assurance';
};

type PreparationTarget = {
  path: string;
  before: string | null;
  after: string;
};

type PreparationIdentity = {
  operation_id: string;
  version: string;
};

type PreparationIntent = {
  schema: 'VidaReleasePreparation/v1';
  prepared: PreparedRelease;
  targets: PreparationTarget[];
};

export type CommittedReleaseRecipe = {
  schema: 'VidaCommittedReleaseSource/v1';
  operation_id: string;
  predecessor_operation_id: string;
  commit: string;
  version: string;
  manifest_path: string;
  manifest_before: string;
  manifest_after: string;
  expected_source_binding: string;
};

export type NativePairRetirement = {
  operation_id: string;
  version: string;
  pair_digest: string;
  ruleset_id: number;
};

export type NativePairRetirementTarget = { commit: string; rulesetId: number };

type NativePairRetirementGuard = Readonly<{
  retirement: NativePairRetirement;
  publishedSource: string;
  preparation: ReturnType<typeof inspectIssuedNativePairPreparation>;
  recheck: () => ReturnType<typeof inspectIssuedNativePairPreparation>;
}>;

type PreparationSuccessor = Readonly<{
  predecessor: string;
  commit: string;
  retirement?: NativePairRetirementGuard;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function exactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return isRecord(value) && Object.keys(value).sort().join(',') === [...keys].sort().join(',');
}

export function nextReleasePatch(value: unknown): string | null {
  const version = parseReleaseVersion(value);

  return version && version.patch < Number.MAX_SAFE_INTEGER
    ? `${version.major}.${version.minor}.${version.patch + 1}`
    : null;
}

function parseNativePairRetirement(value: unknown): NativePairRetirement | null {
  if (value === undefined) return null;
  requireRelease(
    exactKeys(value, ['operation_id', 'version', 'pair_digest', 'ruleset_id']) &&
      typeof value.operation_id === 'string' &&
      /^[a-z0-9][a-z0-9-]{0,95}$/.test(value.operation_id) &&
      typeof value.version === 'string' &&
      nextReleasePatch(value.version) !== null &&
      typeof value.pair_digest === 'string' &&
      /^[a-f0-9]{64}$/.test(value.pair_digest) &&
      typeof value.ruleset_id === 'number' &&
      Number.isSafeInteger(value.ruleset_id) &&
      value.ruleset_id > 0,
    'native pair retirement witness invalid',
  );

  return {
    operation_id: value.operation_id,
    version: value.version,
    pair_digest: value.pair_digest,
    ruleset_id: value.ruleset_id,
  };
}

function isPreparedRelease(value: unknown): value is PreparedRelease {
  return (
    exactKeys(value, ['schema', 'operation_id', 'version', 'status']) &&
    value.schema === 'VidaLocalReleaseState/v1' &&
    typeof value.operation_id === 'string' &&
    typeof value.version === 'string' &&
    value.status === 'awaiting_assurance'
  );
}

function parsePreparedRelease(value: unknown): PreparedRelease {
  const parsed = parseReleaseState(value);
  requireRelease(isPreparedRelease(parsed), 'preparation must precede worker effects');

  return parsed;
}

function readImage(root: string, relative: string): string | null {
  const file = releasePath(root, relative, true);

  if (!existsSync(file)) return null;

  return readReleaseBytes(root, relative, byteLimit).toString('base64');
}

function decodeImage(image: unknown): Buffer {
  requireRelease(typeof image === 'string' && image.length <= byteLimit * 2, 'preparation image invalid');
  const bytes = Buffer.from(image, 'base64');
  requireRelease(bytes.length <= byteLimit && bytes.toString('base64') === image, 'preparation image encoding differs');

  return bytes;
}

function committedSourcePath(operationRoot: string): string {
  return `${operationRoot}/committed-source.json`;
}

function parseCommittedRecipe(value: unknown, prepared: PreparedRelease): CommittedReleaseRecipe {
  requireRelease(
    exactKeys(value, [
      'schema',
      'operation_id',
      'predecessor_operation_id',
      'commit',
      'version',
      'manifest_path',
      'manifest_before',
      'manifest_after',
      'expected_source_binding',
    ]),
    'committed release recipe shape differs',
  );
  const predecessor = value.predecessor_operation_id;
  const commit = value.commit;
  const manifestBefore = value.manifest_before;
  const manifestAfter = value.manifest_after;
  const expected = value.expected_source_binding;
  requireRelease(
    value.schema === 'VidaCommittedReleaseSource/v1' && value.operation_id === prepared.operation_id,
    'committed release recipe binding differs',
  );
  requireRelease(
    typeof predecessor === 'string' && /^[a-z0-9][a-z0-9-]{0,95}$/.test(predecessor),
    'committed release recipe binding differs',
  );
  requireRelease(
    typeof commit === 'string' && /^[0-9a-f]{40}$/.test(commit),
    'committed release recipe binding differs',
  );
  requireRelease(
    value.version === prepared.version && value.manifest_path === manifestPath,
    'committed release recipe binding differs',
  );
  requireRelease(
    typeof manifestBefore === 'string' &&
      typeof manifestAfter === 'string' &&
      typeof expected === 'string' &&
      /^[a-f0-9]{64}$/.test(expected),
    'committed release recipe binding differs',
  );

  const beforeBytes = decodeImage(manifestBefore);
  const afterBytes = decodeImage(manifestAfter);
  const beforeValue: unknown = JSON.parse(beforeBytes.toString('utf8'));
  requireRelease(
    isRecord(beforeValue) &&
      beforeValue.name === 'vida-agent' &&
      typeof beforeValue.version === 'string' &&
      parseReleaseVersion(beforeValue.version) !== null &&
      afterBytes.equals(
        beforeValue.version === prepared.version
          ? beforeBytes
          : Buffer.from(releaseJSON({ ...beforeValue, version: prepared.version })),
      ),
    'committed release recipe afterimage differs',
  );

  return {
    schema: 'VidaCommittedReleaseSource/v1',
    operation_id: prepared.operation_id,
    predecessor_operation_id: predecessor,
    commit,
    version: prepared.version,
    manifest_path: manifestPath,
    manifest_before: manifestBefore,
    manifest_after: manifestAfter,
    expected_source_binding: expected,
  };
}

/**
 * Bind the exact committed pre-version Source: the validated manifest beforeimage,
 * its version-only afterimage and the expected final inventory digest with only
 * the manifest entry substituted. Working-root WIP cannot enter this binding.
 */
export function committedReleaseRecipe(
  root: string,
  commit: string,
  prepared: PreparedRelease,
  predecessorOperationId: string,
  expectedManifestVersion: string,
): { recipe: CommittedReleaseRecipe; source_binding: string } {
  requireRelease(
    /^[0-9a-f]{40}$/.test(commit) &&
      /^[a-z0-9][a-z0-9-]{0,95}$/.test(predecessorOperationId) &&
      parseReleaseVersion(prepared.version) !== null &&
      parseReleaseVersion(expectedManifestVersion) !== null,
    'committed release selection is invalid',
  );

  return withCommittedReleaseSource(root, commit, (sourceRoot) => {
    const manifestBytes = readReleaseBytes(sourceRoot, manifestPath);
    const committedManifest: unknown = JSON.parse(manifestBytes.toString('utf8'));
    requireRelease(
      isRecord(committedManifest) &&
        committedManifest.name === 'vida-agent' &&
        isRecord(committedManifest.bin) &&
        committedManifest.bin['vida-agent'] === './bin/vida-agent.ts' &&
        committedManifest.version === expectedManifestVersion,
      'committed release manifest differs from the published predecessor',
    );
    const packageRoot = path.join(sourceRoot, 'packages/agent');
    checkManifest(packageRoot, readPin(packageRoot));
    const sameVersion = committedManifest.version === prepared.version;

    const manifestAfter = sameVersion
      ? manifestBytes
      : Buffer.from(releaseJSON({ ...committedManifest, version: prepared.version }));

    const binding = releaseSourceBinding(sourceRoot);

    const expectedEntries = sameVersion
      ? binding.entries
      : binding.entries.map((entry) =>
          entry.path === manifestPath ? { ...entry, sha256: releaseDigest(manifestAfter) } : entry,
        );

    requireRelease(
      expectedEntries.filter((entry) => entry.path === manifestPath).length === 1,
      'committed release manifest inventory differs',
    );

    const recipe: CommittedReleaseRecipe = {
      schema: 'VidaCommittedReleaseSource/v1',
      operation_id: prepared.operation_id,
      predecessor_operation_id: predecessorOperationId,
      commit,
      version: prepared.version,
      manifest_path: manifestPath,
      manifest_before: manifestBytes.toString('base64'),
      manifest_after: manifestAfter.toString('base64'),
      expected_source_binding: sameVersion ? binding.source_binding : releaseDigest(JSON.stringify(expectedEntries)),
    };

    return { recipe, source_binding: binding.source_binding };
  });
}

function validatePreparationTarget(
  value: unknown,
  expectedPath: string | undefined,
  operationRoot: string,
): PreparationTarget {
  requireRelease(
    exactKeys(value, ['path', 'before', 'after']) && value.path === expectedPath,
    'preparation target path or shape differs',
  );

  if (value.before !== null) decodeImage(value.before);
  const before = value.before;
  requireRelease(before === null || typeof before === 'string', 'preparation image invalid');
  const afterImage = value.after;
  const after = decodeImage(afterImage);
  requireRelease(typeof afterImage === 'string', 'preparation image invalid');
  const targetPath = value.path;
  requireRelease(typeof targetPath === 'string', 'preparation target path or shape differs');
  const afterJson: unknown = JSON.parse(after.toString('utf8'));
  requireRelease(
    targetPath === manifestPath || Buffer.from(releaseJSON(afterJson)).equals(after),
    'preparation afterimage is not exact release JSON',
  );

  if (targetPath.startsWith(operationRoot + '/'))
    requireRelease(before === null, 'preparation operation already existed');

  return { path: targetPath, before, after: afterImage };
}

function validateIntent(value: unknown): PreparationIntent {
  requireRelease(
    exactKeys(value, ['schema', 'prepared', 'targets']) && value.schema === 'VidaReleasePreparation/v1',
    'preparation intent shape differs',
  );
  const prepared = parsePreparedRelease(value.prepared);
  requireRelease(
    Array.isArray(value.targets) && [3, 4].includes(value.targets.length),
    'preparation target count differs',
  );
  const operationRoot = `.agent/work/agent-local-release/${prepared.operation_id}`;
  const committedPath = committedSourcePath(operationRoot);
  const first: unknown = value.targets[0];
  const committed = isRecord(first) && first.path === committedPath;
  requireRelease(!committed || value.targets.length === 4, 'preparation target count differs');

  const paths = committed
    ? [committedPath, `${operationRoot}/disposition.json`, `${operationRoot}/release.json`, pendingPath]
    : [
        manifestPath,
        ...(value.targets.length === 4 ? [`${operationRoot}/disposition.json`] : []),
        `${operationRoot}/release.json`,
        pendingPath,
      ];

  const targets = value.targets.map((target, index) => validatePreparationTarget(target, paths[index], operationRoot));
  let priorVersion: unknown = null;
  let committedRecipe: CommittedReleaseRecipe | null = null;

  if (committed) {
    const recipeTarget = targets[0];
    requireRelease(recipeTarget !== undefined, 'preparation committed target missing');
    committedRecipe = parseCommittedRecipe(JSON.parse(decodeImage(recipeTarget.after).toString('utf8')), prepared);
    const beforeManifest: unknown = JSON.parse(decodeImage(committedRecipe.manifest_before).toString('utf8'));
    requireRelease(isRecord(beforeManifest), 'committed release recipe beforeimage invalid');
    priorVersion = beforeManifest.version;
  } else {
    const manifest = targets[0];
    requireRelease(manifest !== undefined, 'preparation manifest target missing');
    requireRelease(manifest.before !== null, 'preparation manifest beforeimage missing');
    const originalValue: unknown = JSON.parse(decodeImage(manifest.before).toString('utf8'));
    requireRelease(
      isRecord(originalValue) &&
        originalValue.name === 'vida-agent' &&
        ((originalValue.version === prepared.version && manifest.after === manifest.before) ||
          (originalValue.version !== prepared.version &&
            Buffer.from(releaseJSON({ ...originalValue, version: prepared.version })).equals(
              decodeImage(manifest.after),
            ))),
      'preparation changes more than the manifest version',
    );
    priorVersion = isRecord(originalValue) ? originalValue.version : null;
  }

  const stateImage = Buffer.from(releaseJSON(prepared)).toString('base64');
  requireRelease(
    targets.at(-1)?.after === stateImage && targets.at(-2)?.after === stateImage,
    'preparation journal or pending identity differs',
  );

  if (targets.length === 4) {
    const metadata = targets[1];
    requireRelease(metadata, 'preparation metadata missing');
    const witness: unknown = JSON.parse(decodeImage(metadata.after).toString('utf8'));
    requireRelease(
      !committedRecipe || (isRecord(witness) && witness.schema === 'VidaPublishedVersionBaseline/v1'),
      'committed release requires the published baseline witness',
    );

    if (isRecord(witness) && witness.schema === 'VidaPublishedVersionBaseline/v1') {
      const supersededDigest = witness.superseded_preparation_digest;
      const replacesPreparation = supersededDigest !== undefined;
      const retirement = parseNativePairRetirement(witness.retired_native_pair);
      requireRelease(
        (!committedRecipe || replacesPreparation === (priorVersion === prepared.version)) &&
          (!retirement || replacesPreparation),
        'committed release recipe version transition differs',
      );
      requireRelease(
        exactKeys(witness, [
          'schema',
          'role',
          'operation_id',
          'version',
          'tag_sha',
          'release_id',
          'claim_digest',
          'assets_digest',
          'historical_source_binding',
          'current_source_binding',
          'requests',
          'pending_digest',
          'journal_digest',
          ...(replacesPreparation ? ['superseded_preparation_digest'] : []),
          ...(retirement ? ['retired_native_pair'] : []),
        ]) &&
          witness.role === 'baseline-only' &&
          typeof witness.operation_id === 'string' &&
          /^[a-z0-9][a-z0-9-]{0,95}$/.test(witness.operation_id) &&
          (replacesPreparation
            ? typeof supersededDigest === 'string' &&
              /^[a-f0-9]{64}$/.test(supersededDigest) &&
              committedRecipe !== null &&
              committedRecipe.expected_source_binding === witness.current_source_binding
            : witness.version === priorVersion) &&
          typeof witness.tag_sha === 'string' &&
          /^[a-f0-9]{40}$/.test(witness.tag_sha) &&
          typeof witness.release_id === 'number' &&
          Number.isSafeInteger(witness.release_id) &&
          witness.release_id > 0 &&
          [
            'claim_digest',
            'assets_digest',
            'historical_source_binding',
            'current_source_binding',
            'pending_digest',
            'journal_digest',
          ].every((key) => {
            const digest = witness[key];

            return typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest);
          }) &&
          Array.isArray(witness.requests) &&
          witness.requests.length === 2 &&
          witness.requests.every(
            (request: unknown) =>
              exactKeys(request, ['request_id', 'digest']) &&
              typeof request.request_id === 'string' &&
              typeof request.digest === 'string' &&
              /^[a-f0-9]{64}$/.test(request.digest),
          ) &&
          new Set(witness.requests.map((request: unknown) => (isRecord(request) ? request.request_id : undefined)))
            .size === 2,
        'published baseline witness invalid',
      );

      if (committedRecipe)
        requireRelease(
          witness.operation_id === committedRecipe.predecessor_operation_id,
          'committed release recipe predecessor differs',
        );
      const previous = targets.at(-1)?.before;
      requireRelease(previous !== null && previous !== undefined, 'published baseline pending beforeimage missing');
      const pendingBytes = decodeImage(previous);
      const pending = parseReleaseState(JSON.parse(pendingBytes.toString('utf8')));
      const retiredDirectly = retirement?.operation_id === pending.operation_id;
      requireRelease(
        pending.status === 'awaiting_assurance' &&
          (replacesPreparation
            ? isPreparedRelease(pending) &&
              pending.operation_id !== witness.operation_id &&
              pending.operation_id !== prepared.operation_id &&
              pending.version === (retiredDirectly ? retirement.version : prepared.version)
            : pending.operation_id === witness.operation_id &&
              pending.version === witness.version &&
              releaseDigest(pendingBytes) === witness.pending_digest),
        'published baseline pending beforeimage differs',
      );
      requireRelease(
        parseReleaseVersion(witness.version) !== null &&
          (!retirement ||
            (typeof witness.version === 'string' &&
              retirement.operation_id !== witness.operation_id &&
              retirement.operation_id !== prepared.operation_id &&
              Bun.semver.order(retirement.version, witness.version) > 0)) &&
          prepared.version === nextReleasePatch(retirement?.version ?? witness.version),
        'published baseline successor version differs',
      );
    }
  }

  return { schema: 'VidaReleasePreparation/v1', prepared, targets };
}

function decodeIntent(bytes: Buffer): PreparationIntent {
  requireRelease(bytes.length <= byteLimit, 'preparation intent exceeds its byte bound');
  const parsed: unknown = JSON.parse(bytes.toString('utf8'));

  return validateIntent(parsed);
}

function readIntent(root: string, file: string): { bytes: Buffer; intent: PreparationIntent } {
  const relative = path.relative(root, file).split(path.sep).join('/');
  const bytes = readReleaseBytes(root, relative, byteLimit);

  return { bytes, intent: decodeIntent(bytes) };
}

function receiptPath(root: string, prepared: PreparationIdentity): string {
  return releasePath(root, `.agent/work/agent-local-release/${prepared.operation_id}/preparation.json`, true);
}

/** The retained beforeimage makes an acknowledged or interrupted version override retryable. */
export function readReleasePreparation(
  root: string,
  prepared: PreparationIdentity,
  includePreviousPending?: false,
  capturedReceipt?: Buffer,
): { priorVersion: unknown; disposition: unknown } | null;
export function readReleasePreparation(
  root: string,
  prepared: PreparationIdentity,
  includePreviousPending: true,
  capturedReceipt?: Buffer,
): { priorVersion: unknown; disposition: unknown; previousPending: Buffer | null } | null;
export function readReleasePreparation(
  root: string,
  prepared: PreparationIdentity,
  includePreviousPending = false,
  capturedReceipt?: Buffer,
): { priorVersion: unknown; disposition: unknown; previousPending?: Buffer | null } | null {
  let intent: PreparationIntent;

  if (capturedReceipt) intent = decodeIntent(capturedReceipt);
  else {
    const file = receiptPath(root, prepared);

    if (!existsSync(file)) return null;
    intent = readIntent(root, file).intent;
  }

  requireRelease(
    intent.prepared.operation_id === prepared.operation_id && intent.prepared.version === prepared.version,
    'preparation receipt differs from pending release',
  );
  const dispositionTarget = readPreparationDisposition(root, intent);
  const priorTarget = intent.targets[0];
  requireRelease(priorTarget, 'preparation first target missing');
  let priorVersion: unknown;

  if (priorTarget.path === committedSourcePath(`.agent/work/agent-local-release/${intent.prepared.operation_id}`)) {
    requireRelease(
      readImage(root, priorTarget.path) === priorTarget.after,
      'committed release recipe differs; preserve UNKNOWN',
    );
    const recipe = parseCommittedRecipe(JSON.parse(decodeImage(priorTarget.after).toString('utf8')), intent.prepared);
    const priorManifest: unknown = JSON.parse(decodeImage(recipe.manifest_before).toString('utf8'));
    requireRelease(isRecord(priorManifest), 'committed release recipe beforeimage invalid');
    priorVersion = priorManifest.version;
  } else {
    const priorBytes = priorTarget.before;
    requireRelease(priorBytes !== null, 'preparation manifest beforeimage missing');
    const priorManifest: unknown = JSON.parse(decodeImage(priorBytes).toString('utf8'));
    requireRelease(isRecord(priorManifest), 'preparation manifest beforeimage invalid');
    priorVersion = priorManifest.version;
  }

  const disposition: unknown = dispositionTarget
    ? JSON.parse(decodeImage(dispositionTarget.after).toString('utf8'))
    : null;

  const result = { priorVersion, disposition };

  if (!includePreviousPending) return result;
  const pendingTarget = intent.targets.at(-1);
  requireRelease(pendingTarget, 'preparation pending target missing');

  return {
    ...result,
    previousPending: pendingTarget.before === null ? null : decodeImage(pendingTarget.before),
  };
}

function readPreparationDisposition(root: string, intent: PreparationIntent): PreparationTarget | null {
  if (intent.targets.length !== 4) return null;
  const target = intent.targets[1];
  requireRelease(target, 'preparation disposition target missing');
  requireRelease(readImage(root, target.path) === target.after, 'preparation disposition receipt changed');

  return target;
}

/** Resume only exact before/after images. An uncertain worker is never launched here. */
export function resumeReleasePreparation(root: string, successor?: PreparationSuccessor): PreparedRelease | null {
  const file = releasePath(root, intentPath, true);

  if (!existsSync(file)) return null;
  const { bytes, intent } = readIntent(root, file);

  if (successor) {
    const witness = referencedRevision(intent, successor.predecessor, successor.commit);
    verifySupersededPreparation(root, intent, witness, successor.retirement);
  } else if (intent.targets.length === 4) {
    const metadata = intent.targets[1];
    requireRelease(metadata, 'preparation metadata missing');
    const witness: unknown = JSON.parse(decodeImage(metadata.after).toString('utf8'));

    if (isRecord(witness) && witness.schema === 'VidaPublishedVersionBaseline/v1') {
      if (typeof witness.superseded_preparation_digest === 'string') verifySupersededPreparation(root, intent, witness);
      else verifyPublishedBaselineJournal(root, witness);
    }
  }

  return settleReleasePreparation(root, file, bytes, intent, successor !== undefined);
}

function settleReleasePreparation(
  root: string,
  file: string,
  bytes: Buffer,
  intent: PreparationIntent,
  verifyBeforeReplay: boolean,
): PreparedRelease {
  const receipt = receiptPath(root, intent.prepared);
  requireRelease(!existsSync(receipt), 'preparation receipt already exists; retain the intent');

  const currentImage = (target: PreparationTarget): string | null => {
    const current = readImage(root, target.path);
    requireRelease(
      current === target.before || current === target.after,
      'preparation target changed; preserve the intent and do not repeat effects',
    );

    return current;
  };
  // Validate the whole set before the first write; recheck each target at publication.

  intent.targets.forEach((target) => currentImage(target));

  if (verifyBeforeReplay)
    requireRelease(
      readReleaseBytes(root, intentPath, byteLimit).equals(bytes),
      'preparation successor intent changed before replay; preserve UNKNOWN',
    );
  releaseDirectory(root, `.agent/work/agent-local-release/${intent.prepared.operation_id}`);
  releaseDirectory(root, `.tmp/releases/${intent.prepared.operation_id}`);

  for (const target of intent.targets) {
    if (currentImage(target) !== target.after)
      saveReleaseState(releasePath(root, target.path, true), JSON.parse(decodeImage(target.after).toString('utf8')));
  }

  requireRelease(
    intent.targets.every((target) => readImage(root, target.path) === target.after) &&
      readReleaseBytes(root, intentPath, byteLimit).equals(bytes),
    'preparation changed before completion',
  );
  renameSync(file, receipt);

  return intent.prepared;
}

/** Caller holds release admission; the pending pointer is published last. */
export function publishReleasePreparation(
  root: string,
  prepared: PreparedRelease,
  manifest: unknown,
  disposition: unknown,
): PreparedRelease | null {
  const file = releasePath(root, intentPath, true);
  requireRelease(!existsSync(file), 'resume the pending preparation before selecting a version');
  const operationRoot = `.agent/work/agent-local-release/${prepared.operation_id}`;
  requireRelease(!existsSync(receiptPath(root, prepared)), 'preparation operation already existed');

  const values: Array<readonly [string, unknown]> = disposition
    ? [
        [manifestPath, manifest],
        [`${operationRoot}/disposition.json`, disposition],
        [`${operationRoot}/release.json`, prepared],
        [pendingPath, prepared],
      ]
    : [
        [manifestPath, manifest],
        [`${operationRoot}/release.json`, prepared],
        [pendingPath, prepared],
      ];

  const intent = validateIntent({
    schema: 'VidaReleasePreparation/v1',
    prepared,
    targets: values.map(([relative, after]) => preparationTarget(root, relative, after)),
  });

  requireRelease(Buffer.byteLength(releaseJSON(intent)) <= byteLimit, 'preparation intent exceeds its byte bound');
  saveReleaseState(file, intent);

  return resumeReleasePreparation(root);
}

/**
 * Committed-Source preparation custody: the operation-owned recipe replaces the
 * canonical manifest target, so this route never writes packages/agent/package.json.
 */
export function publishCommittedReleasePreparation(
  root: string,
  prepared: PreparedRelease,
  recipe: CommittedReleaseRecipe,
  witness: unknown,
  retirement?: NativePairRetirementGuard,
): PreparedRelease | null {
  const file = releasePath(root, intentPath, true);
  requireRelease(!existsSync(file), 'resume the pending preparation before selecting a version');
  const operationRoot = `.agent/work/agent-local-release/${prepared.operation_id}`;
  requireRelease(!existsSync(receiptPath(root, prepared)), 'preparation operation already existed');

  const values: Array<readonly [string, unknown]> = [
    [committedSourcePath(operationRoot), recipe],
    [`${operationRoot}/disposition.json`, witness],
    [`${operationRoot}/release.json`, prepared],
    [pendingPath, prepared],
  ];

  const intent = validateIntent({
    schema: 'VidaReleasePreparation/v1',
    prepared,
    targets: values.map(([relative, after]) => preparationTarget(root, relative, after)),
  });

  const bytes = Buffer.from(releaseJSON(intent));
  requireRelease(bytes.length <= byteLimit, 'preparation intent exceeds its byte bound');
  const hasRetirement = isRecord(witness) && witness.retired_native_pair !== undefined;

  if (hasRetirement) verifySupersededPreparation(root, intent, witness, retirement);
  else requireRelease(!retirement, 'native pair retirement witness invalid');
  saveReleaseState(file, intent);

  if (hasRetirement) return settleReleasePreparation(root, file, bytes, intent, true);

  return resumeReleasePreparation(root);
}

export function assertUnsealedReleaseSourceAllowed(root: string, operation: string): void {
  const operationRoot = `.agent/work/agent-local-release/${operation}`;
  const recipePath = committedSourcePath(operationRoot);
  const receipt = releasePath(root, operationRoot + '/preparation.json', true);
  requireRelease(
    readImage(root, recipePath) === null &&
      (!existsSync(receipt) || readIntent(root, receipt).intent.targets[0]?.path !== recipePath),
    'native pair selection is missing for committed preparation; preserve UNKNOWN',
  );
}

/** Require intact preparation custody. Ordinary manifest-first preparations have no recipe. */
export function readCommittedReleaseRecipe(root: string, prepared: PreparationIdentity): CommittedReleaseRecipe | null {
  const file = receiptPath(root, prepared);
  requireRelease(existsSync(file), 'preparation receipt is missing; preserve UNKNOWN');
  const { intent } = readIntent(root, file);

  return committedPreparation(root, prepared, intent)?.recipe ?? null;
}

function committedPreparation(root: string, prepared: PreparationIdentity, intent: PreparationIntent) {
  requireRelease(
    intent.prepared.operation_id === prepared.operation_id && intent.prepared.version === prepared.version,
    'preparation receipt differs from pending release',
  );
  const disposition = readPreparationDisposition(root, intent);
  const witness: unknown = disposition ? JSON.parse(decodeImage(disposition.after).toString('utf8')) : null;
  const target = intent.targets[0];
  const recipePath = committedSourcePath(`.agent/work/agent-local-release/${prepared.operation_id}`);

  if (!target || target.path !== recipePath) {
    requireRelease(
      !(isRecord(witness) && witness.schema === 'VidaPublishedVersionBaseline/v1') &&
        readImage(root, recipePath) === null,
      'committed release preparation receipt differs; preserve UNKNOWN',
    );

    return null;
  }

  requireRelease(readImage(root, recipePath) === target.after, 'committed release recipe differs; preserve UNKNOWN');
  requireRelease(isRecord(witness), 'committed release baseline is missing');
  const recipe = parseCommittedRecipe(JSON.parse(decodeImage(target.after).toString('utf8')), intent.prepared);

  return { recipe, witness };
}

function readSupersededCommittedPreparation(
  root: string,
  prepared: PreparedRelease,
  pointer: Buffer,
  custody: 'unissued' | 'native-pair' = 'unissued',
) {
  const operationRoot = `${releaseRoot}/${prepared.operation_id}`;
  const entries = readdirSync(releasePath(root, operationRoot), { withFileTypes: true });
  const archiveRoot = releasePath(root, `.tmp/releases/${prepared.operation_id}`, true);

  const expected =
    custody === 'native-pair'
      ? 'ci,committed-source.json,disposition.json,native-pair.json,preparation.json,release.json'
      : 'committed-source.json,disposition.json,preparation.json,release.json';

  requireRelease(
    entries.every((entry) => (entry.name === 'ci' ? entry.isDirectory() : entry.isFile())) &&
      entries
        .map((entry) => entry.name)
        .sort()
        .join(',') === expected &&
      (!existsSync(archiveRoot) || readdirSync(archiveRoot).length === 0),
    'superseded preparation has worker, request, or archive custody; preserve UNKNOWN',
  );
  requireRelease(
    pointer.equals(Buffer.from(releaseJSON(prepared))) &&
      readReleaseBytes(root, `${operationRoot}/release.json`).equals(pointer),
    'superseded preparation journal differs; preserve UNKNOWN',
  );

  for (const name of ['formed.json', 'successful.json']) {
    const relative = `${releaseRoot}/${name}`;
    const image = readImage(root, relative);

    if (image === null) continue;
    const state: unknown = JSON.parse(decodeImage(image).toString('utf8'));
    requireRelease(
      isRecord(state) &&
        typeof state.operation_id === 'string' &&
        state.operation_id !== prepared.operation_id &&
        typeof state.version === 'string' &&
        parseReleaseVersion(state.version) !== null &&
        Bun.semver.order(state.version, prepared.version) < 0,
      'superseded preparation already has local release evidence; preserve UNKNOWN',
    );
  }

  const { bytes, intent } = readIntent(root, receiptPath(root, prepared));
  const retained = committedPreparation(root, prepared, intent);
  requireRelease(retained, 'superseded preparation must bind committed Source');
  verifyPublishedBaselineJournal(root, retained.witness);

  return { ...retained, preparationDigest: releaseDigest(bytes) };
}

export function inspectIssuedNativePairPreparation(
  root: string,
  operation: string,
  version: string,
  successor?: NativePairRetirementTarget & { pairDigest: string },
) {
  requireRelease(
    !existsSync(releasePath(root, '.vida/project.yaml', true)),
    'native pair retirement requires independent preparation custody',
  );
  const file = releasePath(root, intentPath, true);
  const interrupted = existsSync(file);
  const pointer = readReleaseBytes(root, pendingPath);
  const pending = parsePreparedRelease(JSON.parse(pointer.toString('utf8')));
  let previous = pointer;
  let transitionDigest: string | null = null;

  if (interrupted || pending.operation_id !== operation) {
    requireRelease(successor, 'native pair retirement requires settled predecessor custody');
    const { intent, bytes } = readIntent(root, interrupted ? file : receiptPath(root, pending));
    const witness = referencedRevision(intent, operation, successor.commit);
    const retirement = parseNativePairRetirement(witness.retired_native_pair);
    requireRelease(
      retirement?.operation_id === operation &&
        retirement.version === version &&
        retirement.pair_digest === successor.pairDigest &&
        retirement.ruleset_id === successor.rulesetId,
      'native pair retirement differs from the recorded transition',
    );
    const target = intent.targets.at(-1);
    const image = pointer.toString('base64');
    requireRelease(
      target &&
        (image === target.after || (interrupted && image === target.before)) &&
        (interrupted ||
          (committedPreparation(root, pending, intent) &&
            readReleaseBytes(root, `${releaseRoot}/${pending.operation_id}/release.json`).equals(pointer))),
      'native pair retirement pending or successor differs; preserve UNKNOWN',
    );
    previous = decodeImage(target.before);
    transitionDigest = releaseDigest(bytes);
  }

  const predecessor = previous === pointer ? pending : parsePreparedRelease(JSON.parse(previous.toString('utf8')));
  requireRelease(
    predecessor.operation_id === operation && predecessor.version === version,
    'native pair retirement predecessor differs',
  );

  return {
    ...readSupersededCommittedPreparation(root, predecessor, previous, 'native-pair'),
    transitionDigest,
    pendingDigest: releaseDigest(pointer),
  };
}

function verifyPublishedBaselineJournal(root: string, witness: Record<string, unknown>): void {
  const operation = witness.operation_id;
  requireRelease(typeof operation === 'string', 'published baseline operation missing');
  const journal = readReleaseBytes(root, `${releaseRoot}/${operation}/release.json`, byteLimit);
  requireRelease(
    releaseDigest(journal) === witness.journal_digest,
    'published baseline journal changed; preserve the intent',
  );
}

function supersedingWitness(
  retained: ReturnType<typeof readSupersededCommittedPreparation>,
  sourceBinding: unknown,
  retirement?: NativePairRetirement,
) {
  const result = {
    ...retained.witness,
    current_source_binding: sourceBinding,
    superseded_preparation_digest: retained.preparationDigest,
  };

  if (retirement) Object.assign(result, { retired_native_pair: retirement });

  return result;
}

function verifySupersededPreparation(
  root: string,
  intent: PreparationIntent,
  witness: Record<string, unknown>,
  guard?: NativePairRetirementGuard,
): void {
  const previous = decodeImage(intent.targets.at(-1)?.before);
  const superseded = parsePreparedRelease(JSON.parse(previous.toString('utf8')));
  const retirement = parseNativePairRetirement(witness.retired_native_pair);
  const direct = retirement?.operation_id === superseded.operation_id ? retirement : undefined;
  let retained: ReturnType<typeof readSupersededCommittedPreparation>;

  if (direct) {
    requireRelease(
      guard &&
        releaseJSON(guard.retirement) === releaseJSON(direct) &&
        previous.equals(Buffer.from(releaseJSON(superseded))),
      'native pair retirement requires fresh GitHub observation for the exact transition',
    );

    const recipe = parseCommittedRecipe(
      JSON.parse(decodeImage(intent.targets[0]?.after).toString('utf8')),
      intent.prepared,
    );

    assertCommittedReleaseAncestry(root, guard.publishedSource, recipe.commit);
    retained = guard.recheck();
  } else {
    requireRelease(!guard, 'native pair retirement transition differs; preserve UNKNOWN');
    retained = readSupersededCommittedPreparation(root, superseded, previous);
  }

  requireRelease(
    releaseJSON(supersedingWitness(retained, witness.current_source_binding, direct)) === releaseJSON(witness),
    'superseded preparation changed; preserve the intent',
  );
}

function referencedRevision(intent: PreparationIntent, predecessor: string, commit: string): Record<string, unknown> {
  const first = intent.targets[0];
  const metadata = intent.targets[1];
  requireRelease(
    first?.path === committedSourcePath(`${releaseRoot}/${intent.prepared.operation_id}`) && metadata,
    'unissued preparation retry differs; preserve UNKNOWN',
  );
  const recipe = parseCommittedRecipe(JSON.parse(decodeImage(first.after).toString('utf8')), intent.prepared);
  const witness: unknown = JSON.parse(decodeImage(metadata.after).toString('utf8'));
  const previous = decodeImage(intent.targets.at(-1)?.before);
  const superseded = parsePreparedRelease(JSON.parse(previous.toString('utf8')));
  requireRelease(
    superseded.operation_id === predecessor &&
      recipe.commit === commit &&
      isRecord(witness) &&
      typeof witness.superseded_preparation_digest === 'string',
    'unissued preparation retry differs; preserve UNKNOWN',
  );

  return witness;
}

/** A direct issued-pair successor needs its current provider observation and a higher patch. */
export function prepareCommittedSourceSuccessor(
  root: string,
  predecessor: string,
  commit: string,
  retirement?: NativePairRetirementGuard,
) {
  requireRelease(/^[a-z0-9][a-z0-9-]{0,95}$/.test(predecessor), 'superseded operation identity invalid');
  requireRelease(/^[a-f0-9]{40}$/.test(commit), 'unissued preparation requires an exact versioned commit');

  return withReleaseAdmission(
    root,
    () => {
      requireRelease(
        !existsSync(releasePath(root, '.vida/project.yaml', true)),
        'independent successor does not support initialized service custody',
      );
      const successorPreparation = { predecessor, commit };

      if (retirement) Object.assign(successorPreparation, { retirement });

      const resumed = resumeReleasePreparation(root, successorPreparation);

      if (resumed) return resumed;
      const pointer = readReleaseBytes(root, pendingPath);

      if (retirement)
        requireRelease(
          releaseDigest(pointer) === retirement.preparation.pendingDigest,
          'native pair pending changed during GitHub observation; preserve UNKNOWN',
        );
      const pending = parsePreparedRelease(JSON.parse(pointer.toString('utf8')));

      if (pending.operation_id !== predecessor) {
        const receipt = readIntent(root, receiptPath(root, pending)).intent;
        const witness = referencedRevision(receipt, predecessor, commit);
        requireRelease(
          committedPreparation(root, pending, receipt) &&
            pointer.equals(Buffer.from(releaseJSON(pending))) &&
            readReleaseBytes(root, `${releaseRoot}/${pending.operation_id}/release.json`).equals(pointer),
          'unissued preparation retry differs; preserve UNKNOWN',
        );
        verifySupersededPreparation(root, receipt, witness, retirement);

        return pending;
      }

      const retained = retirement?.preparation ?? readSupersededCommittedPreparation(root, pending, pointer);
      requireRelease(commit !== retained.recipe.commit, 'unissued preparation Source is already selected');

      if (!retirement) assertCommittedReleaseAncestry(root, retained.recipe.commit, commit);
      const version = retirement ? nextReleasePatch(retirement.retirement.version) : pending.version;
      requireRelease(version, 'native pair retirement successor version is unavailable');
      const prepared = { ...pending, operation_id: `local-${randomUUID()}`, version };

      const { recipe } = committedReleaseRecipe(
        root,
        commit,
        prepared,
        retained.recipe.predecessor_operation_id,
        prepared.version,
      );

      requireRelease(
        recipe.expected_source_binding !== retained.recipe.expected_source_binding,
        'unissued preparation already binds these Source bytes',
      );

      return publishCommittedReleasePreparation(
        root,
        prepared,
        recipe,
        supersedingWitness(retained, recipe.expected_source_binding, retirement?.retirement),
        retirement,
      );
    },
    true,
  );
}

function preparationTarget(root: string, relative: string, after: unknown): PreparationTarget {
  const before = readImage(root, relative);
  const previousManifest: unknown = before === null ? null : JSON.parse(decodeImage(before).toString('utf8'));
  const afterJson = releaseJSON(after);
  const unchangedManifest = relative === manifestPath && before !== null && releaseJSON(previousManifest) === afterJson;

  return { path: relative, before, after: unchangedManifest ? before : Buffer.from(afterJson).toString('base64') };
}

/** Bundle-owned exact forward resume; it never selects a version or starts a worker. */
export function runReleasePreparation(args: readonly string[]): Promise<PreparedRelease | { status: 'settled' }> {
  const contract = reconcileCliContracts['release-preparation'];
  requireRelease(contract, 'release preparation command declaration missing');
  const options = preparationOptions(args, reconcileAllowedOptions('release-preparation'));
  const selectedMode = String(options.get('--mode'));
  assertReconcileOptionKeys(
    Object.fromEntries(options),
    'release-preparation',
    selectedMode,
    'release preparation options differ from declaration',
  );
  const projectRoot = options.get('--project-root');
  requireRelease(
    options.get('--kind') === 'release-preparation' &&
      contract.modes.includes(selectedMode) &&
      typeof projectRoot === 'string' &&
      path.isAbsolute(projectRoot),
    'release preparation supports exact resume only',
  );

  return withReleaseAdmission(projectRoot, () => resumeReleasePreparation(projectRoot) ?? { status: 'settled' }, true);
}

function preparationOptions(args: readonly string[], allowedOptions: readonly string[]): Map<string, string> {
  const options = new Map<string, string>();
  const input: unknown = args;
  requireRelease(
    Array.isArray(input) && input.length === 6,
    'release preparation requires kind, mode and project root',
  );

  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    const value = args[index + 1];
    requireRelease(
      typeof key === 'string' && allowedOptions.includes(key) && !options.has(key) && typeof value === 'string',
      'release preparation arguments differ',
    );
    options.set(key, value);
  }

  return options;
}
