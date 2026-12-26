import assert from 'node:assert/strict';
import { z } from 'zod';
import { releaseDigest, releaseJSON } from '../../src/config/local-release-artifacts-boundary.ts';
import type { CIDeliveryRequest } from '../../../../tooling/agent/release-ci-evidence.ts';
import {
  publishGitHubRelease,
  type PublicationAPI,
  type PublicationAsset,
  type PublicationClaim,
  type PublicationIdentity,
  type PublicationProducer,
} from '../../../../tooling/agent/release-github-publication.ts';

export const identity: PublicationIdentity = {
  operation_id: 'release-2026-10-30',
  version: '0.1.6',
  source_commit: 'a'.repeat(40),
  source_binding: 'b'.repeat(64),
};

export const taggerDate = '2026-10-30T12:00:00Z';

export const contents: PublicationAsset[] = [
  { file: 'vida-agent-linux', data: Buffer.from('linux-binary') },
  { file: 'vida-agent-windows.exe', data: Buffer.from('windows-binary') },
];

function producer(target: string, artifactId: string): PublicationProducer {
  const body = {
    schema: 'VidaCIDeliveryRequest/v1' as const,
    operation_id: identity.operation_id,
    version: identity.version,
    repository_id: 'vida-agent',
    project_ids: ['agent'],
    target,
    source_binding: identity.source_binding,
  };

  const request: CIDeliveryRequest = { ...body, request_id: releaseDigest(releaseJSON(body)) };

  return { request, run_id: '123', run_attempt: 1, artifact_id: artifactId };
}

export function producers(): PublicationProducer[] {
  return [producer('bun-linux-x64', '1001'), producer('bun-windows-x64', '1002')];
}

type StoredAsset = { id: number; name: string; size: number; state: string; data: Buffer };

type StoredRelease = {
  id: number;
  tag_name: string;
  target_commitish: string;
  name: string;
  body: string;
  prerelease: boolean;
  draft: boolean;
  assets: StoredAsset[];
};

type StoredTag = { tag: string; message: string; object: { type: string; sha: string } };

export class MemoryGitHub implements PublicationAPI {
  readonly refs = new Map<string, { ref: string; object: { type: string; sha: string } }>();
  readonly tags = new Map<string, StoredTag>();
  readonly releases: StoredRelease[] = [];
  readonly mutations: string[] = [];
  readonly unrelatedReleases: unknown[] = [];
  readonly draftListingWaits: number[] = [];
  readonly refWaits: number[] = [];
  hiddenRefReads = 0;
  refFault?: 'different' | 'transport';
  nextAssetId = 500;
  failAfter: string | null = null;
  malformedDraft = false;

  private after(path: string): void {
    if (this.failAfter === path) {
      this.failAfter = null;
      throw new Error(`lost response after ${path}`);
    }
  }

  private note(method: string, suffix: string): void {
    if (method !== 'GET') this.mutations.push(`${method} ${suffix}`);
  }

  async json(
    method: 'GET' | 'POST' | 'PATCH',
    suffix: string,
    body?: Parameters<PublicationAPI['json']>[2],
    allow404 = false,
  ): Promise<object | null> {
    this.note(method, suffix);

    if (method === 'GET' && suffix.startsWith('/git/ref/tags/')) {
      const key = suffix.slice('/git/ref/tags/'.length);
      const ref = this.refs.get(key);

      if (ref && allow404 && this.hiddenRefReads > 0) {
        this.hiddenRefReads--;

        return null;
      }

      if (ref && this.refFault === 'transport') throw new Error('ref transport failed');

      if (ref && this.refFault === 'different') {
        const sha = 'e'.repeat(40);
        this.tags.set(sha, this.tags.get(ref.object.sha) ?? assert.fail('missing tag'));

        return { ...ref, object: { ...ref.object, sha } };
      }

      return this.refs.get(key) ?? (allow404 ? null : assert.fail(`missing ref ${suffix}`));
    }

    if (method === 'GET' && suffix.startsWith('/git/tags/')) {
      const tag = this.tags.get(suffix.slice('/git/tags/'.length));

      return tag ?? assert.fail(`missing tag ${suffix}`);
    }

    if (method === 'POST' && suffix === '/git/tags') {
      const input = z
        .object({ tag: z.string(), message: z.string(), type: z.string(), object: z.string() })
        .parse(body);

      const tag: StoredTag = {
        tag: input.tag,
        message: input.message,
        object: { type: input.type, sha: input.object },
      };

      const sha = releaseDigest(releaseJSON(tag)).slice(0, 40);
      this.tags.set(sha, tag);
      this.after(suffix);

      return { ...tag, sha };
    }

    if (method === 'POST' && suffix === '/git/refs') {
      const input = z.object({ ref: z.string(), sha: z.string() }).parse(body);
      const refName = input.ref;
      const key = refName.replace(/^refs\/tags\//, '');

      if (this.refs.has(key)) throw new Error(`ref already exists ${refName}`);
      const sha = input.sha;
      this.refs.set(key, { ref: refName, object: { type: 'tag', sha } });
      this.after(suffix);

      return this.refs.get(key) ?? assert.fail('ref insertion failed');
    }

    if (method === 'GET' && suffix === '/releases?per_page=100') {
      const rows = this.releases.map(({ assets: _assets, ...release }) => release);

      return [
        ...this.unrelatedReleases,
        ...(this.malformedDraft ? rows.map((release) => ({ ...release, draft: 'false' })) : rows),
      ];
    }

    if (method === 'POST' && suffix === '/releases') {
      const input = z
        .object({
          tag_name: z.string(),
          target_commitish: z.string(),
          name: z.string(),
          body: z.string(),
          draft: z.boolean(),
          prerelease: z.boolean(),
        })
        .parse(body);

      if (this.releases.some((release) => release.tag_name === input.tag_name))
        throw new Error('release tag already exists');

      const release: StoredRelease = {
        id: 77,
        tag_name: input.tag_name,
        target_commitish: input.target_commitish,
        name: input.name,
        body: input.body,
        draft: input.draft === true,
        prerelease: input.prerelease === true,
        assets: [],
      };

      this.releases.push(release);
      this.after(suffix);

      return this.releaseJSON(release);
    }

    if (method === 'GET' && suffix.startsWith('/releases/') && suffix.endsWith('/assets?per_page=100')) {
      const release = this.releaseByPath(suffix);

      return release.assets.map(({ data: _data, ...asset }) => asset);
    }

    if (method === 'PATCH' && suffix.startsWith('/releases/')) {
      const release = this.releaseByPath(suffix);
      const input = z.object({ draft: z.boolean() }).parse(body);

      if (input.draft === false) release.draft = false;
      this.after(suffix);

      return this.releaseJSON(release);
    }

    throw new Error(`unsupported API operation ${method} ${suffix}`);
  }

  async upload(releaseId: number, file: string, data: Buffer): Promise<object> {
    this.mutations.push(`UPLOAD ${file}`);
    const release = this.release(releaseId);

    if (release.assets.some((asset) => asset.name === file)) throw new Error(`asset already exists ${file}`);

    const asset: StoredAsset = {
      id: this.nextAssetId++,
      name: file,
      size: data.length,
      state: 'uploaded',
      data: Buffer.from(data),
    };

    release.assets.push(asset);
    this.after('UPLOAD');
    const { data: _data, ...metadata } = asset;

    return metadata;
  }

  async download(assetId: number): Promise<Buffer> {
    const asset = this.releases.flatMap((release) => release.assets).find((candidate) => candidate.id === assetId);

    if (!asset) throw new Error(`missing asset ${assetId}`);

    return Buffer.from(asset.data);
  }

  private release(id: number): StoredRelease {
    const release = this.releases.find((candidate) => candidate.id === id);

    if (!release) throw new Error(`missing release ${id}`);

    return release;
  }

  private releaseByPath(suffix: string): StoredRelease {
    const match = /^\/releases\/(\d+)/.exec(suffix);

    if (!match?.[1]) throw new Error(`invalid release path ${suffix}`);

    return this.release(Number(match[1]));
  }

  private releaseJSON(release: StoredRelease): Omit<StoredRelease, 'assets'> {
    const { assets: _assets, ...metadata } = release;

    return metadata;
  }
}

export async function publish(
  api: MemoryGitHub,
  formedAssets: PublicationAsset[] = contents,
  existingClaims: Array<PublicationClaim | null> = [],
): Promise<Awaited<ReturnType<typeof publishGitHubRelease>>> {
  return publishGitHubRelease({
    api,
    identity,
    tagger_date: taggerDate,
    waitForTagRef: async (delayMs: number) => {
      assert.deepEqual(api.mutations, ['POST /git/tags', 'POST /git/refs']);
      api.refWaits.push(delayMs);
    },
    waitForDraftListing: async (delayMs) => {
      assert.deepEqual(api.mutations, ['POST /git/tags', 'POST /git/refs', 'POST /releases']);
      api.draftListingWaits.push(delayMs);
    },
    formAssets: async (existing) => {
      existingClaims.push(existing);

      return { producers: producers(), assets: formedAssets };
    },
  });
}
