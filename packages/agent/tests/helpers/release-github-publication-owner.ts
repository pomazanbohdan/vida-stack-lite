import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { releaseDigest, releaseJSON } from '../../src/config/local-release-artifacts-boundary.ts';
import {
  publicationFailureReason,
  type PublicationClaim,
} from '../../../../tooling/agent/release-github-publication.ts';
import { PublicationDiagnostic } from '../../../../tooling/agent/release-ci-publisher.ts';
import { contents, identity, producers, MemoryGitHub, publish } from './github-publication.ts';

type DraftObservation = 'visible' | 'missing-id' | 'wrong-id' | 'published-id' | 'unlisted' | 'duplicate' | 'tag-drift';

class DelayedDraftGitHub extends MemoryGitHub {
  draftLists = 0;
  exactReads = 0;

  constructor(
    private readonly observation: DraftObservation = 'visible',
    private readonly firstVisibleList = 2,
  ) {
    super();
  }

  override async json(...args: Parameters<MemoryGitHub['json']>) {
    const [method, suffix, , allow404] = args;
    const draft = this.releases.find((release) => release.draft);

    if (method === 'GET' && suffix === '/releases?per_page=100' && draft && draft.assets.length === 0) {
      this.draftLists++;

      if (this.draftLists < this.firstVisibleList || this.observation === 'unlisted') return [];

      if (this.observation === 'duplicate') return [draft, { ...draft, id: 78 }];

      if (this.observation === 'tag-drift') {
        const ref = this.refs.get(draft.tag_name);
        assert.ok(ref);
        const tag = this.tags.get(ref.object.sha);
        assert.ok(tag);
        const sha = 'f'.repeat(40);
        this.tags.set(sha, tag);
        this.refs.set(draft.tag_name, { ...ref, object: { ...ref.object, sha } });
      }
    }

    if (method === 'GET' && suffix === '/releases/77') {
      this.exactReads++;
      assert.ok(draft && allow404);
      assert.equal(this.draftLists, 1);

      if (this.observation === 'missing-id') return null;

      if (this.observation === 'wrong-id') return { ...draft, id: 78 };

      if (this.observation === 'published-id') return { ...draft, draft: false };

      return draft;
    }

    return super.json(...args);
  }
}

const waits = [1_000, 3_000, 8_000, 16_000, 32_000];

export async function publishClaim() {
  const api = new MemoryGitHub();
  const receipt = await publish(api);
  assert.equal(receipt.status, 'published');
  assert.equal(receipt.tag, 'v0.1.6');
  assert.equal(receipt.release_id, 77);
  assert.equal(api.refs.size, 1);
  assert.equal(api.releases.length, 1);
  assert.equal(api.releases[0]?.draft, false);
  assert.deepEqual(
    api.releases[0]?.assets.map(({ id, name }) => ({ id, name })),
    [
      { id: 500, name: contents[0]?.file },
      { id: 501, name: contents[1]?.file },
    ],
  );
  assert.equal(
    receipt.claim_sha256,
    releaseDigest(
      releaseJSON({
        schema: 'VidaGitHubPublication/v1',
        ...identity,
        producers: producers(),
        assets: contents
          .map(({ file, data }) => ({ file, bytes: data.length, sha256: releaseDigest(data) }))
          .sort((a, b) => a.file.localeCompare(b.file)),
      }),
    ),
  );
}

export async function delayed(late: boolean) {
  const api = late ? new DelayedDraftGitHub('visible', 7) : new DelayedDraftGitHub();
  const receipt = await publish(api);
  assert.equal(receipt.status, 'published');
  assert.equal(receipt.release_id, 77);
  assert.equal(api.draftLists, late ? 7 : 2);
  assert.equal(api.exactReads, 1);
  assert.deepEqual(api.draftListingWaits, late ? waits : []);
  assert.equal(api.mutations.filter((mutation) => mutation === 'POST /releases').length, 1);
  assert.equal(api.releases[0]?.assets.length, late ? contents.length : 2);
  const snapshot = [...api.mutations];
  assert.equal((await publish(api)).status, 'already-published');
  assert.deepEqual(api.mutations, snapshot);
}

async function rejected(api: MemoryGitHub, reason: string) {
  await assert.rejects(
    () => publish(api),
    (error) => publicationFailureReason(error) === reason,
  );
}

export async function draftFailure(observation: DraftObservation, reason: string) {
  const lateConflict = observation === 'duplicate' || observation === 'tag-drift';
  const api = new DelayedDraftGitHub(observation, lateConflict ? 7 : 2);
  await rejected(api, reason);
  assert.equal(api.exactReads, 1);
  const mustWait = lateConflict || observation === 'unlisted';
  assert.deepEqual(api.draftListingWaits, mustWait ? waits : []);
  assert.deepEqual(api.mutations, ['POST /git/tags', 'POST /git/refs', 'POST /releases']);
  assert.equal(api.releases.length, 1);
  assert.equal(api.releases[0]?.draft, true);
  assert.equal(api.releases[0]?.assets.length, 0);
}

export async function metadata() {
  const api = new MemoryGitHub();
  api.unrelatedReleases.push({ tag_name: 'v0.0.1', name: null, body: null });
  assert.equal((await publish(api)).status, 'published');
  const snapshot = [...api.mutations];
  assert.equal((await publish(api)).status, 'already-published');
  api.unrelatedReleases.push({ tag_name: null });
  await rejected(api, 'release_list_invalid');
  assert.deepEqual(api.mutations, snapshot);
}

export async function competing() {
  const api = new MemoryGitHub();
  const original = api.json.bind(api);
  api.json = async (...args) => {
    const draft = api.releases[0];

    if (args[0] === 'GET' && args[1] === '/releases?per_page=100' && draft?.assets.length === contents.length)
      return [draft, { ...draft, id: 78 }];

    return original(...args);
  };

  await rejected(api, 'release_list_ambiguous');
  assert.equal(api.releases[0]?.assets.length, contents.length);
  assert.equal(api.releases[0]?.draft, true);
  assert.ok(api.mutations.every((mutation) => !mutation.startsWith('PATCH')));
}

export async function readback() {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'publication-readback-diagnostic-'));

  try {
    const diagnostic = new PublicationDiagnostic(directory, '148', '1');

    try {
      await assert.rejects(
        () => publish(new DelayedDraftGitHub('unlisted')),
        (error) => {
          assert.equal(publicationFailureReason(error), 'created_draft_missing_from_list');
          diagnostic.event('error', { error });

          return true;
        },
      );
    } finally {
      diagnostic.close('failure');
    }

    const raw = readFileSync(path.join(directory, 'diagnostic-148-1.ndjson'), 'utf8');
    assert.match(raw, /"reason":"created_draft_missing_from_list"/);
    assert.doesNotMatch(raw, /GitHub publication:|created draft missing from release list/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export async function retry() {
  const api = new MemoryGitHub();
  await publish(api);
  const before = api.mutations.length;
  const existing: Array<PublicationClaim | null> = [];
  const receipt = await publish(api, contents, existing);
  assert.equal(receipt.status, 'already-published');
  assert.equal(api.mutations.length, before);
  assert.equal(api.refs.size, 1);
  assert.equal(existing[0]?.schema, 'VidaGitHubPublication/v1');
  assert.equal(existing[0]?.source_commit, identity.source_commit);
  assert.deepEqual(
    api.releases[0]?.assets.map((asset) => asset.id),
    [500, 501],
  );
}

export async function reconcile(_label: string, fault: string) {
  const api = new MemoryGitHub();
  api.failAfter = fault;
  await assert.rejects(() => publish(api));

  const firstEffects = {
    refs: api.refs.size,
    releases: api.releases.length,
    assets: api.releases[0]?.assets.length ?? 0,
  };

  const firstAssetIds = api.releases[0]?.assets.map((asset) => asset.id) ?? [];
  await publish(api);
  assert.equal(api.refs.size, 1);
  assert.equal(api.releases.length, 1);
  assert.equal(api.releases[0]?.draft, false);
  assert.equal(api.releases[0]?.assets.length, 2);
  assert.deepEqual(
    api.releases[0]?.assets.slice(0, firstAssetIds.length).map((asset) => asset.id),
    firstAssetIds,
  );

  if (fault === '/git/refs') assert.equal(firstEffects.refs, 1);

  if (fault === '/releases') assert.equal(firstEffects.releases, 1);

  if (fault === 'UPLOAD') assert.equal(firstEffects.assets, 1);

  if (fault === '/releases/77') assert.equal(firstEffects.assets, 2);
}

export async function tag() {
  const api = new MemoryGitHub();
  const sha = 'c'.repeat(40);
  const tag = { tag: 'v0.1.6', message: 'foreign', object: { type: 'commit', sha: 'd'.repeat(40) } };
  api.tags.set(sha, tag);
  api.refs.set('v0.1.6', { ref: 'refs/tags/v0.1.6', object: { type: 'tag', sha } });
  await assert.rejects(() => publish(api));
  assert.equal(api.mutations.length, 0);
  assert.equal(api.refs.get('v0.1.6')?.object.sha, sha);
}

export async function claim() {
  const api = new MemoryGitHub();
  await publish(api);
  const before = api.mutations.length;
  const changed = [{ file: contents[0]?.file ?? '', data: Buffer.from('changed-linux') }, contents[1]!];
  const claims: Array<PublicationClaim | null> = [];
  await assert.rejects(() => publish(api, changed, claims));
  assert.ok(claims[0]);
  assert.equal(api.mutations.length, before);
  assert.equal(api.releases[0]?.assets.length, 2);
}

export async function malformed(kind: string) {
  const api = new MemoryGitHub();
  await publish(api);
  const release = api.releases[0];
  assert.ok(release);

  if (kind === 'missing') release.assets.pop();

  if (kind === 'boolean') api.malformedDraft = true;

  if (kind === 'starter') release.assets[0]!.state = 'starter';

  if (kind === 'extra')
    release.assets.push({ id: 999, name: 'unexpected.zip', size: 1, state: 'uploaded', data: Buffer.from('x') });

  if (kind === 'mismatch') release.assets[0]!.data = Buffer.from('wrong-bytes');

  if (kind === 'duplicate') release.assets.push({ ...release.assets[0]!, id: 998 });
  const before = api.mutations.length;
  await assert.rejects(() => publish(api));
  assert.equal(api.mutations.length, before);

  if (kind === 'missing') assert.equal(release.assets.length, 1);
}
