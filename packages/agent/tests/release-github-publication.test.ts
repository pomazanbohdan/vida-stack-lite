import { describe, spyOn, test } from 'bun:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import JSZip from 'jszip';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runBoundedSubprocess } from './helpers/bounded-subprocess.ts';
import * as releaseArtifacts from '../bin/local-release-artifacts.ts';
import { getReleaseSourceRoots, releaseState, withReleaseAdmission } from '../bin/local-release-artifacts.ts';
import { releaseDigest, releaseJSON } from '../src/config/local-release-artifacts-boundary.ts';
import * as releaseBoundary from '../src/config/local-release-artifacts-boundary.ts';
import {
  publishReleasePreparation,
  readCommittedReleaseRecipe,
  readReleasePreparation,
  resumeReleasePreparation,
} from '../bin/release-preparation.ts';
import {
  publicationFailureReason,
  publishGitHubRelease,
  observePublishedRelease,
  observeNativePairReplacementFence,
  type PublicationAPI,
  type PublicationAsset,
  type PublicationClaim,
  type PublicationIdentity,
  type PublicationProducer,
} from '../../../tooling/agent/release-github-publication.ts';
import {
  recordCIDeliveryRequest,
  observeGitHubPublisherAttempt,
  validateGitHubPublicationReceiptBytes,
  type CIDeliveryRequest,
} from '../../../tooling/agent/release-ci-evidence.ts';
import { main as releaseMain } from '../../../tooling/agent/release-local.ts';
import {
  main as publisherMain,
  observedPublicationFetch,
  PublicationDiagnostic,
  createPublishedReleaseReadClient,
} from '../../../tooling/agent/release-ci-publisher.ts';
import { isRecord } from '../src/contracts/forward-controller-values.ts';

const identity: PublicationIdentity = {
  operation_id: 'release-2026-10-30',
  version: '0.1.6',
  source_commit: 'a'.repeat(40),
  source_binding: 'b'.repeat(64),
};

const taggerDate = '2026-10-30T12:00:00Z';
const retirementWorkflow = '/actions/workflows/374583166';
const firstRetirementRunPage = `${retirementWorkflow}/runs?per_page=100&page=1`;
const lastRetirementRunPage = `${retirementWorkflow}/runs?per_page=100&page=2`;

const retirementRule = {
  id: 104,
  source_type: 'Repository',
  source: 'pomazanbohdan/vida-stack-lite',
  target: 'tag',
  enforcement: 'active',
  bypass_actors: [],
  conditions: { ref_name: { include: ['refs/tags/v0.1.6'], exclude: [] } },
  rules: [{ type: 'creation' }],
};

function retirementProvider(
  version = identity.version,
  override?: (suffix: string) => Response | Promise<Response> | undefined,
) {
  const calls: string[] = [];

  const fetcher = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    const root = 'https://api.github.com/repos/pomazanbohdan/vida-stack-lite';
    assert.ok(url.href === root || url.href.startsWith(root + '/'));
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer fixture-read-token');
    const suffix = url.href.slice(root.length);
    calls.push(suffix);
    const replacement = override?.(suffix);

    if (replacement) return Promise.resolve(replacement);

    const response = (() => {
      switch (suffix) {
        case '':
          return Response.json({
            id: 1340911900,
            full_name: 'pomazanbohdan/vida-stack-lite',
            default_branch: 'main',
            permissions: { push: true },
          });
        case retirementWorkflow:
          return Response.json({
            id: 374583166,
            path: '.github/workflows/agent-native-delivery.yml',
            state: 'disabled_manually',
          });
        case '/actions/variables/VIDA_NATIVE_CI_ENABLED':
          return Response.json({ name: 'VIDA_NATIVE_CI_ENABLED', value: 'false' });
        case '/rulesets/104':
          return Response.json({
            ...retirementRule,
            conditions: { ref_name: { include: [`refs/tags/v${version}`], exclude: [] } },
          });
        case firstRetirementRunPage: {
          const runs = Array.from({ length: 100 }, (_, offset) => ({
            id: offset + 1,
            workflow_id: 374583166,
            head_sha: identity.source_commit,
            status: 'completed',
          }));

          return Response.json(
            { total_count: 101, workflow_runs: runs },
            { headers: { Link: `<${root}${lastRetirementRunPage}>; rel="next"` } },
          );
        }

        case lastRetirementRunPage:
          return Response.json({
            total_count: 101,
            workflow_runs: [{ id: 101, workflow_id: 374583166, head_sha: identity.source_commit, status: 'completed' }],
          });
        case '/releases?per_page=100&page=1':
          return Response.json([{ id: 31, tag_name: 'v0.1.5', draft: false }]);
        default:
          assert.match(suffix, /^(?:\/git\/ref\/tags\/v\d+\.\d+\.\d+|\/actions\/variables\/VIDA_NATIVE_CI_ADMISSION)$/);

          return new Response(null, { status: 404 });
      }
    })();

    return Promise.resolve(response);
  };

  return { calls, fetcher: Object.assign(fetcher, { preconnect: () => undefined }) };
}

describe('issued native pair retirement fence', () => {
  const retirement = {
    operation_id: identity.operation_id,
    version: identity.version,
    pair_digest: 'e'.repeat(64),
    ruleset_id: 104,
  };

  test('checks the bound ruleset and every visible run without disqualifying a completed old run', async () => {
    const { calls, fetcher } = retirementProvider();
    const api = createPublishedReleaseReadClient('fixture-read-token', fetcher);
    assert.deepEqual(await observeNativePairReplacementFence(api, retirement, '0.1.7'), {
      workflow_id: 374583166,
      run_count: 101,
      release_count: 1,
    });
    assert.equal(calls.filter((call) => call === firstRetirementRunPage).length, 1);
    assert.equal(calls.filter((call) => call === lastRetirementRunPage).length, 1);
    assert.equal(calls.filter((call) => call === '/rulesets/104').length, 2);
    assert.equal(calls.at(-1), '/rulesets/104');
    await assert.rejects(api.json('GET', firstRetirementRunPage), /GitHub pagination incomplete/);
  });

  for (const check of [
    {
      suffix: '/rulesets/104',
      reply: { ...retirementRule, bypass_actors: [{ actor_id: 41 }] },
      error: /without bypass/,
    },
    { suffix: '/rulesets/104', reply: { ...retirementRule, enforcement: 'evaluate' }, error: /active creation/ },
    {
      suffix: lastRetirementRunPage,
      reply: {
        total_count: 101,
        workflow_runs: [{ id: 101, workflow_id: 374583166, head_sha: identity.source_commit, status: 'queued' }],
      },
      error: /unfinished runs/,
    },
    {
      suffix: lastRetirementRunPage,
      reply: { total_count: 102, workflow_runs: [] },
      error: /run census is incomplete/,
    },
    {
      suffix: '/releases?per_page=100&page=1',
      reply: [{ id: 31, tag_name: 'v0.1.7', draft: true }],
      error: /release or draft/,
    },
    { suffix: '/git/ref/tags/v0.1.6', reply: { ref: 'refs/tags/v0.1.6' }, error: /tag exists/ },
  ]) {
    test(`refuses ${check.suffix} with ${check.error.source}`, async () => {
      const { fetcher } = retirementProvider(identity.version, (suffix) =>
        suffix === check.suffix ? Response.json(check.reply) : undefined,
      );

      const api = createPublishedReleaseReadClient('fixture-read-token', fetcher);
      await assert.rejects(observeNativePairReplacementFence(api, retirement, '0.1.7'), check.error);
    });
  }

  test('refuses version reuse and a workflow that reactivates during the census', async () => {
    let reads = 0;

    const { calls, fetcher } = retirementProvider(identity.version, (suffix) =>
      suffix === retirementWorkflow && ++reads === 2 ? Response.json({ state: 'active' }) : undefined,
    );

    const api = createPublishedReleaseReadClient('fixture-read-token', fetcher);
    await assert.rejects(observeNativePairReplacementFence(api, retirement, retirement.version), /next patch version/);
    assert.deepEqual(calls, []);
    await assert.rejects(
      observeNativePairReplacementFence(api, retirement, '0.1.7'),
      /workflow must be manually disabled/,
    );
  });
});

const contents: PublicationAsset[] = [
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

function producers(): PublicationProducer[] {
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

class MemoryGitHub implements PublicationAPI {
  readonly refs = new Map<string, { ref: string; object: { type: string; sha: string } }>();
  readonly tags = new Map<string, StoredTag>();
  readonly releases: StoredRelease[] = [];
  readonly mutations: string[] = [];
  readonly unrelatedReleases: unknown[] = [];
  readonly draftListingWaits: number[] = [];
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
    body?: unknown,
    allow404 = false,
  ): Promise<object | null> {
    this.note(method, suffix);

    if (method === 'GET' && suffix.startsWith('/git/ref/tags/')) {
      const key = suffix.slice('/git/ref/tags/'.length);

      return this.refs.get(key) ?? (allow404 ? null : assert.fail(`missing ref ${suffix}`));
    }

    if (method === 'GET' && suffix.startsWith('/git/tags/')) {
      const tag = this.tags.get(suffix.slice('/git/tags/'.length));

      return tag ?? assert.fail(`missing tag ${suffix}`);
    }

    if (method === 'POST' && suffix === '/git/tags') {
      const input = this.object(body);

      const tag: StoredTag = {
        tag: this.string(input.tag),
        message: this.string(input.message),
        object: { type: this.string(input.type), sha: this.string(input.object) },
      };

      const sha = releaseDigest(releaseJSON(tag)).slice(0, 40);
      this.tags.set(sha, tag);
      this.after(suffix);

      return { ...tag, sha };
    }

    if (method === 'POST' && suffix === '/git/refs') {
      const input = this.object(body);
      const refName = this.string(input.ref);
      const key = refName.replace(/^refs\/tags\//, '');

      if (this.refs.has(key)) throw new Error(`ref already exists ${refName}`);
      const sha = this.string(input.sha);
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
      const input = this.object(body);

      if (this.releases.some((release) => release.tag_name === input.tag_name))
        throw new Error('release tag already exists');

      const release: StoredRelease = {
        id: 77,
        tag_name: this.string(input.tag_name),
        target_commitish: this.string(input.target_commitish),
        name: this.string(input.name),
        body: this.string(input.body),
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
      const input = this.object(body);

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

  private object(value: unknown): Record<string, unknown> {
    if (!isRecord(value)) throw new Error('expected object');

    return value;
  }

  private string(value: unknown): string {
    if (typeof value !== 'string') throw new Error('expected string');

    return value;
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

  override async json(
    method: 'GET' | 'POST' | 'PATCH',
    suffix: string,
    body?: unknown,
    allow404 = false,
  ): Promise<object | null> {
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

    return super.json(method, suffix, body, allow404);
  }
}

async function publish(
  api: MemoryGitHub,
  formedAssets: PublicationAsset[] = contents,
  existingClaims: Array<PublicationClaim | null> = [],
): Promise<Awaited<ReturnType<typeof publishGitHubRelease>>> {
  return publishGitHubRelease({
    api,
    identity,
    tagger_date: taggerDate,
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

const managedAssets = [
  'SHA256SUMS-linux-x64',
  'SHA256SUMS-windows-x64',
  'install-windows.ps1',
  'install.sh',
  'publication-provenance.json',
  'vida-agent-bun-linux-x64',
  'vida-agent-bun-linux-x64.manifest.json',
  'vida-agent-bun-windows-x64.exe',
  'vida-agent-bun-windows-x64.manifest.json',
].map((file) => ({ file, data: Buffer.from(file) }));

function observe(
  api: MemoryGitHub,
  requests = new Map(producers().map(({ request }) => [request.request_id, request])),
) {
  return observePublishedRelease({ api, operation_id: identity.operation_id, version: identity.version, requests });
}

test('publisher receipt joins the independently observed hosted release', async () => {
  const api = new MemoryGitHub();
  const receipt = await publish(api, managedAssets);
  const observed = await observe(api);
  const root = path.resolve(import.meta.dir, '../../..');
  const workflow = Buffer.from('publisher workflow fixture');

  const policy = {
    repository: 'pomazanbohdan/vida-stack-lite',
    repository_id: 1234,
    workflow_id: 7,
    source_commit: identity.source_commit,
    workflow_path: '.github/workflows/agent-native-delivery.yml',
    workflow_sha256: releaseDigest(workflow),
    job: 'unused',
    steps: [],
  };

  const run = {
    id: 123,
    run_attempt: 2,
    repository: { id: 1234, full_name: policy.repository },
    head_repository: { id: 1234 },
    workflow_id: 7,
    path: policy.workflow_path,
    event: 'workflow_dispatch',
    status: 'completed',
    conclusion: 'success',
    head_sha: identity.source_commit,
  };

  const job = {
    id: 55,
    name: 'publish-public-release',
    run_id: 123,
    run_attempt: 2,
    status: 'completed',
    conclusion: 'success',
    started_at: '2026-10-30T12:00:00Z',
    completed_at: '2026-10-30T12:01:00Z',
    steps: [
      {
        name: 'publish-release',
        number: 1,
        status: 'completed',
        conclusion: 'success',
        started_at: '2026-10-30T12:00:01Z',
        completed_at: '2026-10-30T12:00:10Z',
      },
      {
        name: 'upload-publication-receipt',
        number: 2,
        status: 'completed',
        conclusion: 'success',
        started_at: '2026-10-30T12:00:20Z',
        completed_at: '2026-10-30T12:00:40Z',
      },
    ],
  };

  try {
    for (const wrong of [false, true]) {
      const value = wrong ? { ...receipt, claim_sha256: 'f'.repeat(64) } : receipt;
      const raw = Buffer.from(JSON.stringify(value) + '\n');
      const zip = await new JSZip().file('receipt.json', raw).generateAsync({ type: 'nodebuffer' });

      const artifact = {
        id: 66,
        name: 'vida-publication-123-2',
        expired: false,
        created_at: '2026-10-30T12:00:30Z',
        digest: 'sha256:' + releaseDigest(zip),
        workflow_run: { id: 123, repository_id: 1234, head_repository_id: 1234, head_sha: identity.source_commit },
      };

      const fetcher = async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);

        if (url === 'https://productionresults.blob.core.windows.net/test') {
          assert.equal(new Headers(init?.headers).has('Authorization'), false);

          return new Response(new Uint8Array(zip));
        }

        if (url.endsWith('/runs/123/attempts/2')) return Response.json(run);

        if (url.includes('/contents/'))
          return Response.json({ encoding: 'base64', content: workflow.toString('base64') });

        if (url.includes('/jobs?')) return Response.json({ total_count: 1, jobs: [job] });

        if (url.endsWith('/runs/123/artifacts?per_page=100'))
          return Response.json({ total_count: 1, artifacts: [artifact] });

        if (url.endsWith('/artifacts/66')) return Response.json(artifact);

        if (url.endsWith('/artifacts/66/zip'))
          return new Response(null, {
            status: 302,
            headers: { location: 'https://productionresults.blob.core.windows.net/test' },
          });
        throw Error('unexpected fetch ' + url);
      };

      const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
        Object.assign(fetcher, { preconnect: () => undefined }),
      );

      try {
        const publisher = await observeGitHubPublisherAttempt({
          root,
          policy,
          run_id: 123,
          run_attempt: 2,
          token: 'fixture',
        });

        if (wrong)
          assert.throws(() => validateGitHubPublicationReceiptBytes({ bytes: publisher.receipt_bytes, observed }));
        else validateGitHubPublicationReceiptBytes({ bytes: publisher.receipt_bytes, observed });
      } finally {
        fetchSpy.mockRestore();
      }
    }
  } finally {
    assert.ok(api.mutations.length > 0);
  }
});

describe('published version baseline', () => {
  test('public preparation observes the publication and selects a descendant commit despite manifest WIP', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vida-committed-publication-'));

    const write = (relative: string, bytes: string | Buffer) => {
      const file = path.join(root, relative);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, bytes);
    };

    const git = (...args: string[]) =>
      execFileSync(
        'git',
        [
          '-c',
          'core.autocrlf=false',
          '-c',
          'user.name=fixture',
          '-c',
          'user.email=fixture@invalid',
          '-C',
          root,
          ...args,
        ],
        { encoding: 'utf8', windowsHide: true, timeout: 3000 },
      ).trim();

    const predecessor = {
      schema: 'VidaLocalReleaseState/v1',
      operation_id: identity.operation_id,
      version: identity.version,
      status: 'awaiting_assurance',
    } as const;

    const manifest = {
      name: 'vida-agent',
      version: predecessor.version,
      bin: { 'vida-agent': './bin/vida-agent.ts' },
      engines: { bun: '1.4.5' },
      packageManager: 'bun@1.4.5',
    };

    const manifestFile = 'packages/agent/package.json';
    const custody = '.agent/work/agent-local-release';
    const oldToken = process.env.GH_TOKEN;
    const api = new MemoryGitHub();
    let fetchSpy: { mockRestore(): void } | undefined;

    try {
      for (const source of getReleaseSourceRoots()) {
        write(source.kind === 'file' ? source.path : source.path + '/fixture.txt', '{}\n');
      }

      write(manifestFile, releaseJSON(manifest));
      write('packages/agent/.bun-version', '1.4.5\n');
      write('AGENTS.md', 'fixture policy\n');
      write(
        'agent-runtime.config.v1.yaml',
        readFileSync(path.resolve(import.meta.dir, '../../..', 'agent-runtime.config.v1.yaml')),
      );
      git('init', '-qb', 'main');
      git('add', '-A');
      git('commit', '-qm', 'published fixture');
      const publishedCommit = git('rev-parse', 'HEAD');
      await withReleaseAdmission(root, () => publishReleasePreparation(root, predecessor, manifest, null));
      const context = { schema: 'ProjectContext/v1', repository_id: 'vida-agent', project_ids: ['agent'] };

      const issued = producers().map((item) => ({
        ...item,
        request: recordCIDeliveryRequest({
          root,
          operation: predecessor.operation_id,
          context,
          target: item.request.target,
        }),
      }));

      const source_binding = issued[0]?.request.source_binding ?? assert.fail('missing predecessor request');
      await publishGitHubRelease({
        api,
        identity: { ...identity, source_commit: publishedCommit, source_binding },
        tagger_date: taggerDate,
        formAssets: async () => ({ producers: issued, assets: managedAssets }),
      });
      const beforeRemote = [...api.mutations];
      const predecessorRelative = `${custody}/${predecessor.operation_id}/release.json`;
      const predecessorJournal = path.join(root, predecessorRelative);
      const oldJournal = readFileSync(predecessorJournal);
      write('packages/agent/patch.txt', 'reviewed patch\n');
      git('add', '--', 'packages/agent/patch.txt');
      git('commit', '-qm', 'reviewed patch');
      const base = git('rev-parse', 'HEAD');
      const unrelated = git('commit-tree', 'HEAD^{tree}', '-m', 'unrelated root');
      const wip = Buffer.from('working manifest bytes\r\n');
      write(manifestFile, wip);
      await assert.rejects(releaseMain(['--prepare-after-publication', predecessor.operation_id], root), /Usage:/);
      await assert.rejects(releaseMain(['--issue-native-pair', predecessor.operation_id], root), /Usage:/);
      let observedRequests = 0;
      let changeJournalDuringRead: (() => void) | undefined;
      let fence: ReturnType<typeof retirementProvider> | undefined;

      const fetcher = async (input: string | URL | Request, init?: RequestInit) => {
        observedRequests++;
        changeJournalDuringRead?.();

        if (fence) return fence.fetcher(input, init);
        const url = new URL(input instanceof Request ? input.url : input);
        const prefix = '/repos/pomazanbohdan/vida-stack-lite';
        assert.equal(url.origin, 'https://api.github.com');
        assert.ok(url.pathname.startsWith(prefix + '/'));
        assert.equal(init?.method ?? 'GET', 'GET');
        const suffix = url.pathname.slice(prefix.length) + url.search;
        const asset = /^\/releases\/assets\/(\d+)$/.exec(suffix);

        if (asset) {
          const bytes = await api.download(Number(asset[1]));

          return new Response(new Uint8Array(bytes), { headers: { 'Content-Length': String(bytes.length) } });
        }

        return Response.json(await api.json('GET', suffix));
      };

      fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(Object.assign(fetcher, { preconnect: () => undefined }));
      process.env.GH_TOKEN = 'fixture-read-token';
      const originalRead = releaseBoundary.readReleaseBytes;
      const pendingPath = path.join(root, custody, 'pending.json');
      const beforePending = readFileSync(pendingPath);
      let captured = false;

      const journalCapture = spyOn(releaseBoundary, 'readReleaseBytes').mockImplementation((...args) => {
        const bytes = originalRead(...args);

        if (captured || args[0] !== root || args[1] !== predecessorRelative) return bytes;
        captured = true;

        return Buffer.from(releaseJSON({ ...predecessor, status: 'failed' }));
      });

      try {
        await assert.rejects(
          releaseMain(['--prepare-after-publication', predecessor.operation_id, base], root),
          /not the current uninstalled pending candidate/,
        );
      } finally {
        journalCapture.mockRestore();
      }

      assert.ok(captured);
      assert.equal(observedRequests, 0);
      assert.deepEqual(readFileSync(pendingPath), beforePending);
      assert.deepEqual(readFileSync(predecessorJournal), oldJournal);
      const changedJournal = Buffer.concat([oldJournal, Buffer.from('\n')]);
      changeJournalDuringRead = () => {
        changeJournalDuringRead = undefined;
        writeFileSync(predecessorJournal, changedJournal);
      };

      try {
        await assert.rejects(
          releaseMain(['--prepare-after-publication', predecessor.operation_id, base], root),
          /Published predecessor changed during observation/,
        );
        assert.deepEqual(readFileSync(pendingPath), beforePending);
        assert.deepEqual(readFileSync(predecessorJournal), changedJournal);
      } finally {
        changeJournalDuringRead = undefined;
        writeFileSync(predecessorJournal, oldJournal);
      }

      await assert.rejects(
        releaseMain(['--prepare-after-publication', predecessor.operation_id, unrelated], root),
        /does not descend/,
      );
      assert.deepEqual(readFileSync(predecessorJournal), oldJournal);
      assert.equal(releaseState(path.join(root, custody, 'pending.json')).operation_id, predecessor.operation_id);
      await releaseMain(['--prepare-after-publication', predecessor.operation_id, base], root);
      const successor = releaseState(path.join(root, custody, 'pending.json'));
      const recipe = readCommittedReleaseRecipe(root, successor) ?? assert.fail('missing successor recipe');
      assert.equal(successor.version, '0.1.7');
      assert.equal(recipe.commit, base);
      assert.equal(
        Buffer.from(recipe.manifest_after, 'base64').toString(),
        releaseJSON({ ...manifest, version: '0.1.7' }),
      );
      const versionedManifest = Buffer.from(recipe.manifest_after, 'base64');
      write(manifestFile, versionedManifest);
      write('packages/agent/patch.txt', 'reviewed corrections\n');
      git('add', '--', manifestFile, 'packages/agent/patch.txt');
      git('commit', '-qm', 'versioned correction');
      const revisedSource = git('rev-parse', 'HEAD');
      write(manifestFile, wip);
      const successorRoot = `${custody}/${successor.operation_id}`;

      const successorImages = ['committed-source.json', 'disposition.json', 'preparation.json', 'release.json'].map(
        (name) => [name, readFileSync(path.join(root, successorRoot, name))] as const,
      );

      const priorPending = readFileSync(path.join(root, custody, 'pending.json'));
      const issue = (operation: string) => releaseMain(['--issue-native-pair', operation, revisedSource], root);

      const revise = () =>
        releaseMain(['--prepare-independent-successor', successor.operation_id, revisedSource], root);

      write(`${successorRoot}/worker.sqlite`, 'retained worker custody');
      await assert.rejects(revise(), /worker, request, or archive custody/);
      assert.deepEqual(readFileSync(path.join(root, custody, 'pending.json')), priorPending);
      unlinkSync(path.join(root, successorRoot, 'worker.sqlite'));

      const revised = await revise();
      const current = releaseState(path.join(root, custody, 'pending.json'));
      const currentRecipe = readCommittedReleaseRecipe(root, current) ?? assert.fail('missing revised recipe');
      assert.notEqual(current.operation_id, successor.operation_id);
      assert.equal(current.version, successor.version);
      assert.equal(currentRecipe.commit, revisedSource);
      assert.equal(currentRecipe.predecessor_operation_id, predecessor.operation_id);
      assert.deepEqual(Buffer.from(currentRecipe.manifest_before, 'base64'), versionedManifest);
      assert.equal(currentRecipe.manifest_after, currentRecipe.manifest_before);
      assert.deepEqual(await revise(), revised);
      await assert.rejects(
        releaseMain(['--prepare-independent-successor', successor.operation_id, base], root),
        /unissued preparation retry differs/,
      );
      await assert.rejects(issue(successor.operation_id), /request operation differs/);
      const requests = await issue(current.operation_id);
      assert.ok(requests !== null && 'windows' in requests && 'linux' in requests);
      assert.ok(isRecord(requests.linux) && typeof requests.linux.request_id === 'string');
      await assert.rejects(
        releaseMain(['--prepare-independent-successor', current.operation_id, revisedSource], root),
        /worker, request, or archive custody/,
      );
      const inspect = () => releaseMain(['--inspect-native-pair-retirement', current.operation_id, '104'], root);
      const sealedPath = path.join(root, custody, current.operation_id, 'native-pair.json');
      const beforeSeal = readFileSync(sealedPath);
      const pendingAfterIssue = readFileSync(pendingPath);
      fence = retirementProvider(current.version);
      let receiptReads = 0;

      const capture = spyOn(releaseBoundary, 'readReleaseBytes').mockImplementation((...args) => {
        if (args[0] === root && args[1] === `${custody}/${current.operation_id}/preparation.json`) receiptReads++;

        return originalRead(...args);
      });

      const proof = await inspect().finally(() => capture.mockRestore());
      assert.ok(proof && 'historical_outcome' in proof);
      assert.equal(proof.historical_outcome, 'UNKNOWN');
      assert.equal(proof.successor_version, '0.1.8');
      assert.equal(receiptReads, 2);
      assert.deepEqual(readFileSync(pendingPath), pendingAfterIssue);
      assert.deepEqual(readFileSync(sealedPath), beforeSeal);

      const previousCalls = fence.calls.length;
      const result = `${custody}/${current.operation_id}/ci/${requests.linux.request_id}/result.json`;
      write(result, '{}');

      try {
        await assert.rejects(inspect(), /existing CI result or foreign request custody/);
        assert.equal(fence.calls.length, previousCalls);
      } finally {
        unlinkSync(path.join(root, result));
      }

      changeJournalDuringRead = () => {
        changeJournalDuringRead = undefined;
        writeFileSync(sealedPath, Buffer.concat([beforeSeal, Buffer.from('\n')]));
      };

      try {
        await assert.rejects(inspect(), /native pair selection bytes differ/);
        assert.deepEqual(readFileSync(pendingPath), pendingAfterIssue);
      } finally {
        changeJournalDuringRead = undefined;
        writeFileSync(sealedPath, beforeSeal);
      }

      const nextVersion = '0.1.8';
      const nextManifest = releaseJSON({ ...manifest, version: nextVersion });
      write(manifestFile, nextManifest);
      git('add', '--', manifestFile);
      const nextTree = git('write-tree');
      git('reset', '-q', '--', manifestFile);
      write(manifestFile, wip);
      const nextSource = git('commit-tree', nextTree, '-p', publishedCommit, '-m', 'retired-pair successor');
      assert.equal(git('merge-base', nextSource, revisedSource), publishedCommit);
      const foreignSource = git('commit-tree', nextTree, '-m', 'foreign versioned Source');
      let fenceHeld = true;
      fence = retirementProvider(current.version, (suffix) => {
        if (!fenceHeld && suffix === retirementWorkflow) return Response.json({ state: 'active' });

        if (suffix === `/git/ref/tags/v${predecessor.version}` || suffix.startsWith('/git/tags/'))
          return api.json('GET', suffix).then((value) => Response.json(value));

        return undefined;
      });

      const retire = (commit = nextSource, rule = '104') =>
        releaseMain(['--prepare-retired-native-pair', current.operation_id, commit, rule], root);

      const intentPath = path.join(root, custody, 'preparation.json');
      await assert.rejects(retire(foreignSource), /does not descend/);
      assert.equal(existsSync(intentPath), false);
      assert.deepEqual(readFileSync(pendingPath), pendingAfterIssue);

      const custodyEntries = readdirSync(path.join(root, custody)).sort();
      const competingPointer = Buffer.from(releaseJSON({ ...current, operation_id: 'competing-pending' }));
      changeJournalDuringRead = () => {
        changeJournalDuringRead = undefined;
        writeFileSync(pendingPath, competingPointer);
      };

      try {
        await assert.rejects(retire(), /native pair pending changed during GitHub observation/);
        assert.equal(existsSync(intentPath), false);
        assert.deepEqual(readFileSync(pendingPath), competingPointer);
        assert.deepEqual(readdirSync(path.join(root, custody)).sort(), custodyEntries);
      } finally {
        changeJournalDuringRead = undefined;
        writeFileSync(pendingPath, pendingAfterIssue);
      }

      assert.ok(isRecord(requests.windows) && typeof requests.windows.request_id === 'string');
      const issuedRoot = path.join(root, custody, current.operation_id);

      const issuedImages = [
        'committed-source.json',
        'disposition.json',
        'preparation.json',
        'release.json',
        'native-pair.json',
        `ci/${requests.linux.request_id}/request.json`,
        `ci/${requests.windows.request_id}/request.json`,
      ].map((name) => [name, readFileSync(path.join(issuedRoot, name))] as const);

      const actualSave = releaseArtifacts.saveReleaseState;

      const interruptBefore = spyOn(releaseArtifacts, 'saveReleaseState').mockImplementation((file, value) => {
        if (path.basename(file) === 'committed-source.json')
          throw new Error('fixture interrupted before target writes');
        actualSave(file, value);
      });

      try {
        await assert.rejects(retire(), /fixture interrupted before target writes/);
      } finally {
        interruptBefore.mockRestore();
      }

      const plan = readFileSync(intentPath);
      assert.deepEqual(readFileSync(pendingPath), pendingAfterIssue);
      await assert.rejects(
        withReleaseAdmission(root, () => resumeReleasePreparation(root), true),
        /requires fresh GitHub observation/,
      );
      const fenceCallsBeforeMismatch = fence.calls.length;
      await assert.rejects(retire(nextSource, '105'), /recorded transition/);
      assert.equal(fence.calls.length, fenceCallsBeforeMismatch);
      assert.deepEqual(readFileSync(intentPath), plan);
      assert.deepEqual(readFileSync(pendingPath), pendingAfterIssue);

      const interruptAfter = spyOn(releaseArtifacts, 'saveReleaseState').mockImplementation((file, value) => {
        actualSave(file, value);

        if (file === pendingPath) throw new Error('fixture interrupted after pointer write');
      });

      try {
        await assert.rejects(retire(), /fixture interrupted after pointer write/);
      } finally {
        interruptAfter.mockRestore();
      }

      const advancedPointer = readFileSync(pendingPath);
      const advanced = releaseState(pendingPath);
      assert.equal(advanced.version, nextVersion);
      assert.notEqual(advanced.operation_id, current.operation_id);
      await assert.rejects(
        withReleaseAdmission(root, () => resumeReleasePreparation(root), true),
        /requires fresh GitHub observation/,
      );
      fenceHeld = false;
      await assert.rejects(retire(), /workflow must be manually disabled/);
      fenceHeld = true;
      assert.deepEqual(readFileSync(intentPath), plan);
      assert.deepEqual(readFileSync(pendingPath), advancedPointer);
      assert.deepEqual(await retire(), advanced);
      const advancedReceipt = path.join(root, custody, advanced.operation_id, 'preparation.json');
      assert.equal(existsSync(intentPath), false);
      assert.deepEqual(readFileSync(advancedReceipt), plan);
      assert.deepEqual(await retire(), advanced);
      assert.deepEqual(readFileSync(advancedReceipt), plan);
      assert.deepEqual(readFileSync(pendingPath), advancedPointer);

      write(manifestFile, nextManifest);
      write('packages/agent/patch.txt', 'same-version correction after retirement\n');
      git('add', '--', manifestFile, 'packages/agent/patch.txt');
      const corrected = git('commit-tree', git('write-tree'), '-p', nextSource, '-m', 'same-version correction');
      git('reset', '-q', '--', manifestFile, 'packages/agent/patch.txt');
      write(manifestFile, wip);
      const providerCallsBeforeCorrection = fence.calls.length;
      const correct = () => releaseMain(['--prepare-independent-successor', advanced.operation_id, corrected], root);

      const interruptedCorrection = spyOn(releaseArtifacts, 'saveReleaseState').mockImplementation((file, value) => {
        if (path.basename(file) === 'committed-source.json') throw new Error('fixture interrupted a correction');
        actualSave(file, value);
      });

      try {
        await assert.rejects(correct(), /fixture interrupted a correction/);
      } finally {
        interruptedCorrection.mockRestore();
      }

      await withReleaseAdmission(root, () => resumeReleasePreparation(root), true);
      const correctedPending = releaseState(pendingPath);
      assert.equal(correctedPending.version, nextVersion);
      assert.equal(fence.calls.length, providerCallsBeforeCorrection);
      const retirementWitness = readReleasePreparation(root, correctedPending)?.disposition;
      assert.ok(isRecord(retirementWitness));
      assert.deepEqual(retirementWitness.retired_native_pair, {
        operation_id: current.operation_id,
        version: current.version,
        pair_digest: proof.pair_digest,
        ruleset_id: 104,
      });

      for (const [name, bytes] of issuedImages) {
        assert.deepEqual(readFileSync(path.join(issuedRoot, name)), bytes);
      }

      for (const [name, bytes] of successorImages) {
        assert.deepEqual(readFileSync(path.join(root, successorRoot, name)), bytes);
      }

      assert.deepEqual(readFileSync(path.join(root, manifestFile)), wip);
      assert.deepEqual(readFileSync(predecessorJournal), oldJournal);
      assert.deepEqual(api.mutations, beforeRemote);
    } finally {
      fetchSpy?.mockRestore();

      if (oldToken === undefined) delete process.env.GH_TOKEN;
      else process.env.GH_TOKEN = oldToken;
      assert.ok(path.basename(root).startsWith('vida-committed-publication-'));
      rmSync(root, { recursive: true, force: true });
    }
  }, 15_000);

  test('reads exact managed assets without mutation', async () => {
    const api = new MemoryGitHub();
    await publish(api, managedAssets);
    const before = api.mutations.length;
    const result = await observe(api);
    assert.equal(result.kind, 'published_version_baseline');
    assert.equal(result.claim.source_commit, identity.source_commit);
    assert.equal(result.claim.assets.length, 9);
    assert.equal(result.assetInventoryDigest, releaseDigest(releaseJSON(result.claim.assets)));
    assert.equal(api.mutations.length, before);
  });

  test.each(['draft', 'foreign', 'lightweight', 'request', 'bytes', 'missing', 'extra', 'drift'])(
    'rejects %s without mutation',
    async (kind) => {
      const api = new MemoryGitHub();
      await publish(api, managedAssets);
      const release = api.releases[0]!;
      const ref = api.refs.get('v0.1.6')!;
      const tag = api.tags.get(ref.object.sha)!;
      const requests = new Map(producers().map(({ request }) => [request.request_id, request]));

      if (kind === 'draft') release.draft = true;

      if (kind === 'foreign') tag.message = 'foreign';

      if (kind === 'lightweight') ref.object.type = 'commit';

      if (kind === 'request') {
        const first = producers()[0]!.request;
        requests.set(first.request_id, { ...first, source_binding: 'c'.repeat(64) });
      }

      if (kind === 'bytes') release.assets[0]!.data = Buffer.from('changed');

      if (kind === 'missing') release.assets.pop();

      if (kind === 'extra')
        release.assets.push({ id: 999, name: 'extra', size: 1, state: 'uploaded', data: Buffer.from('x') });

      if (kind === 'drift') {
        const download = api.download.bind(api);
        api.download = async (id) => {
          const data = await download(id);
          release.body = 'changed';

          return data;
        };
      }

      const before = api.mutations.length;
      await assert.rejects(() => observe(api, requests));
      assert.equal(api.mutations.length, before);
    },
  );

  test('read transport rejects mutation methods before fetch', async () => {
    let calls = 0;

    const api = createPublishedReleaseReadClient('token', async () => {
      calls++;
      throw new Error('unexpected fetch');
    });

    const unsafeCandidate: unknown = api;

    const hasMutationJson = (
      value: unknown,
    ): value is {
      readonly json: (method: string, suffix: string, body: unknown) => Promise<object | null>;
      readonly upload?: unknown;
    } => typeof value === 'object' && value !== null && 'json' in value && typeof value.json === 'function';

    if (!hasMutationJson(unsafeCandidate)) throw new Error('read client json method shape is invalid');
    const unsafe = unsafeCandidate;
    await assert.rejects(() => unsafe.json('POST', '/releases', {}));
    await assert.rejects(() => unsafe.json('PATCH', '/releases/1', {}));
    assert.equal(typeof unsafe.upload, 'undefined');
    assert.equal(calls, 0);
  });

  test('bounded read client reconstructs ranges with one storage deadline', async () => {
    const storageUrl = 'https://release-assets.githubusercontent.com/download?signature=secret';
    const data = Buffer.alloc(2 * 1024 * 1024 + 3, 0x5a);
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];

    const api = createPublishedReleaseReadClient('secret-token', async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      calls.push({ url, init });

      if (url === 'https://api.github.com/repos/pomazanbohdan/vida-stack-lite/releases/assets/42')
        return new Response(null, { status: 302, headers: { location: storageUrl } });
      const range = new Headers(init?.headers).get('range');

      if (range === 'bytes=0-2097151')
        return new Response(data.subarray(0, 2 * 1024 * 1024), {
          status: 206,
          headers: { 'content-range': `bytes 0-2097151/${data.length}` },
        });

      if (range === 'bytes=2097152-2097154')
        return new Response(data.subarray(2 * 1024 * 1024), {
          status: 206,
          headers: { 'content-range': `bytes 2097152-${data.length - 1}/${data.length}` },
        });
      throw new Error(`unexpected range ${range}`);
    });

    assert.deepEqual(await api.download(42), data);
    assert.equal(calls.length, 3);
    assert.equal(calls[1]?.url, storageUrl);
    assert.equal(calls[2]?.url, storageUrl);
    assert.equal(new Headers(calls[0]?.init?.headers).get('authorization'), 'Bearer secret-token');

    for (const call of calls.slice(1)) {
      assert.equal(new Headers(call.init?.headers).get('authorization'), null);
      assert.equal(call.init?.redirect, 'error');
      assert.equal(call.init?.signal, calls[1]?.init?.signal);
    }
  });

  test('bounded read client preserves direct API200 and initial storage200 bodies', async () => {
    const direct = Buffer.from('direct-api-body');
    let directCalls = 0;

    const directClient = createPublishedReleaseReadClient('secret-token', async () => {
      directCalls++;

      return new Response(direct, { status: 200 });
    });

    assert.deepEqual(await directClient.download(43), direct);
    assert.equal(directCalls, 1);

    const storageUrl = 'https://release-assets.githubusercontent.com/full?signature=secret';
    const stored = Buffer.from('storage-full-body');
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];

    const storageClient = createPublishedReleaseReadClient('secret-token', async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      calls.push({ url, init });

      return url.startsWith('https://api.github.com/')
        ? new Response(null, { status: 302, headers: { location: storageUrl } })
        : new Response(stored, { status: 200 });
    });

    assert.deepEqual(await storageClient.download(44), stored);
    assert.equal(calls.length, 2);
    assert.equal(new Headers(calls[1]?.init?.headers).get('range'), 'bytes=0-2097151');
  });

  test('bounded read client returns one exact short206 range as a complete asset', async () => {
    const storageUrl = 'https://release-assets.githubusercontent.com/one?signature=secret';
    const data = Buffer.from('complete');
    let storageCalls = 0;

    const client = createPublishedReleaseReadClient('secret-token', async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

      if (url.startsWith('https://api.github.com/')) {
        assert.equal(init?.redirect, 'manual');

        return new Response(null, { status: 302, headers: { location: storageUrl } });
      }

      storageCalls++;
      assert.equal(new Headers(init?.headers).get('range'), 'bytes=0-2097151');

      return new Response(data, {
        status: 206,
        headers: { 'content-range': `bytes 0-${data.length - 1}/${data.length}` },
      });
    });

    assert.deepEqual(await client.download(49), data);
    assert.equal(storageCalls, 1);
  });

  test.each([2 * 1024 * 1024, 2 * 1024 * 1024 + 1])(
    'bounded read client reconstructs the exact %i-byte boundary',
    async (total) => {
      const chunkSize = 2 * 1024 * 1024;
      const data = Buffer.alloc(total, 0x35);
      data[total - 1] = 0x7a;
      const ranges: string[] = [];

      const client = createPublishedReleaseReadClient('token', async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

        if (url.startsWith('https://api.github.com/'))
          return new Response(null, {
            status: 302,
            headers: { location: 'https://release-assets.githubusercontent.com/boundary' },
          });
        const start = ranges.length * chunkSize;
        const end = Math.min(start + chunkSize, total);
        const requested = new Headers(init?.headers).get('range');
        assert.equal(requested, `bytes=${start}-${start === 0 ? chunkSize - 1 : end - 1}`);
        assert.ok(requested);
        ranges.push(requested);

        return new Response(data.subarray(start, end), {
          status: 206,
          headers: { 'content-range': `bytes ${start}-${end - 1}/${total}`, 'content-length': String(end - start) },
        });
      });

      assert.deepEqual(await client.download(60), data);
      assert.equal(ranges.length, Math.ceil(total / chunkSize));
    },
  );

  test.each(['direct', 'storage'])('bounded read client preserves empty200 through %s', async (mode) => {
    const storage = mode === 'storage';
    let calls = 0;

    const client = createPublishedReleaseReadClient('token', async (_input, init) => {
      calls++;

      if (storage && calls === 1)
        return new Response(null, {
          status: 302,
          headers: { location: 'https://release-assets.githubusercontent.com/empty' },
        });

      if (storage) assert.equal(new Headers(init?.headers).get('authorization'), null);

      return new Response(Buffer.alloc(0), { status: 200 });
    });

    assert.deepEqual(await client.download(61), Buffer.alloc(0));
    assert.equal(calls, storage ? 2 : 1);
  });

  test.each([
    ['missing range', null],
    ['wrong start', 'bytes 1-3/4'],
    ['unsafe total', 'bytes 0-3/9007199254740992'],
    ['zero total', 'bytes 0-0/0'],
    ['unknown total', 'bytes 0-3/*'],
    ['nonnumeric total', 'bytes 0-3/NaN'],
    ['noncanonical offset', 'bytes 00-3/4'],
    ['foreign range unit', 'items 0-3/4'],
    ['reversed bounds', 'bytes 3-0/4'],
  ])('bounded read client rejects %s without retry', async (_label, contentRange) => {
    const storageUrl = 'https://release-assets.githubusercontent.com/range?signature=secret';
    let storageCalls = 0;

    const client = createPublishedReleaseReadClient('secret-token', async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

      if (url.startsWith('https://api.github.com/'))
        return new Response(null, { status: 302, headers: { location: storageUrl } });
      storageCalls++;

      return new Response(Buffer.from('abcd'), {
        status: 206,
        headers: contentRange === null ? {} : { 'content-range': contentRange },
      });
    });

    await assert.rejects(() => client.download(45));
    assert.equal(storageCalls, 1);
  });

  test.each([
    ['overlong body', 'abcde', '4'],
    ['short Content-Length', 'abcd', '3'],
    ['long Content-Length', 'abcd', '5'],
    ['noncanonical Content-Length', 'abcd', '04'],
  ])('bounded read client refuses %s without retry', async (_label, body, contentLength) => {
    let storageCalls = 0;

    const client = createPublishedReleaseReadClient('token', async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

      if (url.startsWith('https://api.github.com/'))
        return new Response(null, {
          status: 302,
          headers: { location: 'https://release-assets.githubusercontent.com/length' },
        });
      storageCalls++;

      return new Response(body, {
        status: 206,
        headers: { 'content-range': 'bytes 0-3/4', 'content-length': contentLength },
      });
    });

    await assert.rejects(() => client.download(62), /response exceeds size limit|release asset range length invalid/);
    assert.equal(storageCalls, 1);
  });

  test.each([
    ['first', 302],
    ['later', 302],
    ['first', 307],
    ['later', 307],
    ['first', 404],
    ['later', 503],
    ['first', 204],
    ['later', 416],
  ] as const)(
    'bounded read client rejects storage status %s/%i without following or retrying',
    async (phase, status) => {
      const later = phase === 'later';
      let storageCalls = 0;

      const client = createPublishedReleaseReadClient('token', async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

        if (url.startsWith('https://api.github.com/'))
          return new Response(null, {
            status: 302,
            headers: { location: 'https://release-assets.githubusercontent.com/status' },
          });
        storageCalls++;
        assert.equal(url, 'https://release-assets.githubusercontent.com/status');
        assert.equal(init?.redirect, 'error');
        assert.equal(new Headers(init?.headers).get('authorization'), null);

        if (later && storageCalls === 1)
          return new Response(Buffer.alloc(2 * 1024 * 1024), {
            status: 206,
            headers: { 'content-range': 'bytes 0-2097151/2097153' },
          });

        return new Response(null, { status, headers: { location: 'https://foreign.invalid/denied' } });
      });

      await assert.rejects(() => client.download(63), /release asset range status rejected/);
      assert.equal(storageCalls, later ? 2 : 1);
    },
  );

  test.each([
    null,
    'not-a-url',
    'http://release-assets.githubusercontent.com/file',
    'https://foreign.invalid/file',
    'https://release-assets.githubusercontent.com.foreign.invalid/file',
    'https://user:password@release-assets.githubusercontent.com/file',
    'https://release-assets.githubusercontent.com:444/file',
    'https://release-assets.githubusercontent.com/file#fragment',
  ])('bounded read client refuses untrusted storage location %s before storage fetch', async (location) => {
    let calls = 0;

    const client = createPublishedReleaseReadClient('token', async (input) => {
      calls++;
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      assert.equal(url, 'https://api.github.com/repos/pomazanbohdan/vida-stack-lite/releases/assets/64');

      return new Response(null, { status: 302, headers: location === null ? {} : { location } });
    });

    await assert.rejects(() => client.download(64), /artifact redirect/);
    assert.equal(calls, 1);
  });

  test.each(['identity', 'Identity'])('bounded read client accepts explicit %s content encoding', async (encoding) => {
    let storageCalls = 0;

    const client = createPublishedReleaseReadClient('token', async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

      if (url.startsWith('https://api.github.com/'))
        return new Response(null, {
          status: 302,
          headers: { location: 'https://release-assets.githubusercontent.com/identity' },
        });
      storageCalls++;

      return new Response('abcd', {
        status: 206,
        headers: { 'content-range': 'bytes 0-3/4', 'content-length': '4', 'content-encoding': encoding },
      });
    });

    assert.deepEqual(await client.download(65), Buffer.from('abcd'));
    assert.equal(storageCalls, 1);
  });

  test.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
    'publisher public entry supplies the original full-download transport',
    async () => {
      const fixture = mkdtempSync(path.join(os.tmpdir(), 'vida-publisher-full-mode-'));
      const repoRoot = path.resolve(import.meta.dir, '../../..');
      const runId = String(randomInt(1_000_000_000_000, 9_000_000_000_000));
      const diagnostic = path.join(repoRoot, '.tmp/ci-publication', `diagnostic-${runId}-1.ndjson`);
      const script = path.join(fixture, 'publisher-full-mode.mjs');
      const moduleURL = (relative: string) => pathToFileURL(path.join(repoRoot, relative)).href;
      let completed = false;

      try {
        assert.equal(existsSync(diagnostic), false);
        // Isolate the transport from repository scanning and publication effects.
        writeFileSync(
          script,
          `
import { mock } from 'bun:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
const root = ${JSON.stringify(repoRoot)};
const artifactsURL = ${JSON.stringify(moduleURL('packages/agent/bin/local-release-artifacts.ts'))};
const artifacts = await import(artifactsURL);
const boundaryURL = ${JSON.stringify(moduleURL('packages/agent/src/config/local-release-artifacts-boundary.ts'))};
const { releaseJSON, releaseDigest } = await import(boundaryURL);
const version = JSON.parse(readFileSync(path.join(root, 'packages/agent/package.json'), 'utf8')).version;
const binding = 'b'.repeat(64);
let sourceReads = 0;
mock.module(artifactsURL, () => ({ ...artifacts, releaseSourceBinding: observedRoot => {
  assert.equal(observedRoot, root);
  sourceReads++;
  return { source_binding: binding };
} }));
const source = 'a'.repeat(40);
const request = (target, sourceBinding = binding) => {
  const body = { schema: 'VidaCIDeliveryRequest/v1', operation_id: 'publisher-transport-unit', version,
    repository_id: 'vida-agent', project_ids: ['agent'], target, source_binding: sourceBinding };
  return JSON.stringify({ ...body, request_id: releaseDigest(releaseJSON(body)) });
};
const windows = request('bun-windows-x64');
const linux = request('bun-linux-x64');
const admission = (win, lin) => ['publish', source, releaseDigest(win), releaseDigest(lin)].join(':');
const ownerURL = ${JSON.stringify(moduleURL('tooling/agent/release-github-publication.ts'))};
const actual = await import(ownerURL);
const stop = new Error('unit consumer stopped before publication');
let consumed = 0;
let storageCalls = 0;
mock.module(ownerURL, () => ({ ...actual, publishGitHubRelease: async ({ api }) => {
  consumed++;
  assert.deepEqual(await api.download(99), Buffer.from('legacy-full-body'));
  throw stop;
} }));
globalThis.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url.endsWith('/git/commits/' + source))
    return Response.json({ sha: source, committer: { date: '2026-10-30T12:00:00Z' } });
  if (url === 'https://api.github.com/repos/pomazanbohdan/vida-stack-lite/releases/assets/99')
    return new Response(null, { status: 302, headers: { location: 'https://release-assets.githubusercontent.com/publisher-unit' } });
  assert.equal(url, 'https://release-assets.githubusercontent.com/publisher-unit');
  assert.equal(new Headers(init?.headers).get('range'), null);
  assert.equal(new Headers(init?.headers).get('authorization'), null);
  assert.equal(init?.redirect, 'error');
  storageCalls++;
  return new Response('legacy-full-body', { status: 200 });
};
const { main } = await import(${JSON.stringify(moduleURL('tooling/agent/release-ci-publisher.ts'))});
const publisherEnv = { CI: 'true', GITHUB_ACTIONS: 'true', VIDA_NATIVE_CI_ENABLED: 'false',
  VIDA_NATIVE_CI_ADMISSION: admission(windows, linux), CI_PUBLICATION: 'true', CI_DIAGNOSE_RUNTIME: 'false',
  GITHUB_JOB: 'publish', GITHUB_REPOSITORY: 'pomazanbohdan/vida-stack-lite', GITHUB_REPOSITORY_ID: '1340911900',
  GITHUB_WORKFLOW_REF: 'pomazanbohdan/vida-stack-lite/.github/workflows/agent-native-delivery.yml@refs/heads/main',
  GITHUB_REF: 'refs/heads/main', CI_SOURCE_COMMIT: source, GITHUB_SHA: source,
  CI_WINDOWS_RESULT: 'success', CI_LINUX_RESULT: 'success', CI_REQUEST: windows,
  CI_REQUEST_LINUX: linux, GITHUB_RUN_ID: ${JSON.stringify(runId)}, GITHUB_RUN_ATTEMPT: '1',
  CI_WINDOWS_PRODUCER_ATTEMPT: '1', CI_LINUX_PRODUCER_ATTEMPT: '1', CI_WINDOWS_ARTIFACT_ID: '1001',
  CI_LINUX_ARTIFACT_ID: '1002', GITHUB_TOKEN: 'fixture-token', GITHUB_OUTPUT: ${JSON.stringify(path.join(fixture, 'github-output'))}
};
const wrongWindows = request('bun-windows-x64', 'd'.repeat(64));
const wrongLinux = request('bun-linux-x64', 'd'.repeat(64));
await assert.rejects(() => main({
  ...publisherEnv, CI_REQUEST: wrongWindows, CI_REQUEST_LINUX: wrongLinux,
  VIDA_NATIVE_CI_ADMISSION: admission(wrongWindows, wrongLinux), GITHUB_RUN_ATTEMPT: '2'
}), /CI request identity differs/);
assert.equal(existsSync(path.join(root, '.tmp/ci-publication', 'diagnostic-' + publisherEnv.GITHUB_RUN_ID + '-2.ndjson')), false);
assert.equal(consumed, 0);
assert.equal(storageCalls, 0);
assert.equal(sourceReads, 1);
sourceReads = 0;
await assert.rejects(() => main(publisherEnv), error => error === stop);
assert.equal(consumed, 1);
assert.equal(storageCalls, 1);
assert.equal(sourceReads, 1);
console.log(JSON.stringify({ publisher_full_mode: true, storage_calls: storageCalls, binding_reads: sourceReads }));
`,
          { flag: 'wx' },
        );

        const child = await runBoundedSubprocess(process.execPath, ['--no-env-file', '--no-install', script], {
          cwd: repoRoot,
          env: {
            PATH: process.env.PATH,
            SystemRoot: process.env.SystemRoot,
            TEMP: process.env.TEMP,
            TMP: process.env.TMP,
          },
          timeoutMs: 4000,
          stdoutLimitBytes: 65536,
          stderrLimitBytes: 65536,
          terminateOnOutputLimit: true,
        });

        assert.equal(child.exitCode, 0, child.stderr.toString());
        assert.equal(child.closeObserved, true);
        assert.equal(child.timedOut, false);
        assert.equal(child.signal, null);
        assert.equal(child.childError, null);
        assert.equal(child.stdoutTruncated, false);
        assert.equal(child.stderrTruncated, false);
        const proof: unknown = JSON.parse(child.stdout.toString());
        assert.ok(isRecord(proof));
        assert.equal(proof.publisher_full_mode, true);
        assert.equal(proof.storage_calls, 1);
        assert.equal(proof.binding_reads, 1);
        completed = true;
      } finally {
        if (completed) {
          assert.equal(path.dirname(path.resolve(fixture)), path.resolve(os.tmpdir()));
          assert.ok(path.basename(fixture).startsWith('vida-publisher-full-mode-'));
          rmSync(fixture, { recursive: true, force: true });

          if (existsSync(diagnostic)) unlinkSync(diagnostic);
        } else console.error(`retained publisher transport fixture: ${fixture}; diagnostic: ${diagnostic}`);
      }
    },
  );

  test('bounded read client rejects a later200 after a partial206 without retry', async () => {
    const storageUrl = 'https://release-assets.githubusercontent.com/range?signature=secret';
    let storageCalls = 0;

    const client = createPublishedReleaseReadClient('secret-token', async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

      if (url.startsWith('https://api.github.com/'))
        return new Response(null, { status: 302, headers: { location: storageUrl } });
      storageCalls++;

      return storageCalls === 1
        ? new Response(Buffer.alloc(2 * 1024 * 1024), {
            status: 206,
            headers: { 'content-range': 'bytes 0-2097151/2097153' },
          })
        : new Response(Buffer.from('fallback'), { status: 200 });
    });

    await assert.rejects(() => client.download(46));
    assert.equal(storageCalls, 2);
  });

  test('bounded read client uses one300000ms storage deadline and refuses a later abort', async () => {
    const storageUrl = 'https://release-assets.githubusercontent.com/range?signature=secret';
    const controller = new AbortController();
    const original = Object.getOwnPropertyDescriptor(AbortSignal, 'timeout');
    const durations: number[] = [];
    Object.defineProperty(AbortSignal, 'timeout', {
      configurable: true,
      value: (milliseconds: number) => {
        durations.push(milliseconds);

        return durations.length === 1 ? new AbortController().signal : controller.signal;
      },
      writable: true,
    });
    let storageCalls = 0;
    const signals: AbortSignal[] = [];

    try {
      const client = createPublishedReleaseReadClient('secret-token', async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

        if (url.startsWith('https://api.github.com/'))
          return new Response(null, { status: 302, headers: { location: storageUrl } });
        storageCalls++;
        assert.ok(init?.signal instanceof AbortSignal);
        signals.push(init.signal);

        if (storageCalls === 1)
          return new Response(Buffer.alloc(2 * 1024 * 1024), {
            status: 206,
            headers: { 'content-range': 'bytes 0-2097151/2097153' },
          });
        controller.abort();
        throw new DOMException('aborted', 'AbortError');
      });

      await assert.rejects(() => client.download(47));
      assert.equal(storageCalls, 2);
      assert.equal(durations.length, 2);
      assert.deepEqual(durations, [300000, 300000]);
      assert.equal(signals[0]?.aborted, true);
      assert.equal(signals[1], signals[0]);
    } finally {
      if (original) Object.defineProperty(AbortSignal, 'timeout', original);
      else Reflect.deleteProperty(AbortSignal, 'timeout');
    }
  });

  test('bounded read client rejects oversized, encoded, and truncated range responses', async () => {
    const storageUrl = 'https://release-assets.githubusercontent.com/range?signature=secret';

    const cases = [
      { contentRange: 'bytes 0-2097151/268435457', encoding: null, body: Buffer.alloc(0) },
      { contentRange: 'bytes 0-2097151/2097152', encoding: 'gzip', body: Buffer.alloc(0) },
      { contentRange: 'bytes 0-2097151/2097152', encoding: null, body: Buffer.alloc(2 * 1024 * 1024 - 1) },
    ];

    for (const [index, entry] of cases.entries()) {
      let storageCalls = 0;

      const client = createPublishedReleaseReadClient('secret-token', async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

        if (url.startsWith('https://api.github.com/'))
          return new Response(null, { status: 302, headers: { location: storageUrl } });
        storageCalls++;

        const responseHeaders = { 'content-range': entry.contentRange };

        if (entry.encoding !== null) Object.assign(responseHeaders, { 'content-encoding': entry.encoding });

        return new Response(entry.body, {
          status: 206,
          headers: responseHeaders,
        });
      });

      await assert.rejects(() => client.download(48 + index));
      assert.equal(storageCalls, 1);
    }
  });

  test('bounded read client aborts its owned storage request after rejected range proof', async () => {
    const signals: AbortSignal[] = [];

    const client = createPublishedReleaseReadClient('token', async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

      if (url.startsWith('https://api.github.com/'))
        return new Response(null, {
          status: 302,
          headers: { location: 'https://release-assets.githubusercontent.com/rejected' },
        });
      assert.ok(init?.signal instanceof AbortSignal);
      signals.push(init.signal);

      return new Response(Buffer.from('untrusted'), { status: 206 });
    });

    await assert.rejects(() => client.download(50), /release asset range missing/);
    assert.equal(signals.length, 1);
    assert.equal(signals[0]?.aborted, true);
  });

  test('bounded read client awaits complete storage200 bytes before aborting owned transport', async () => {
    const signals: AbortSignal[] = [];
    let pulls = 0;

    const client = createPublishedReleaseReadClient('token', async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

      if (url.startsWith('https://api.github.com/'))
        return new Response(null, {
          status: 302,
          headers: { location: 'https://release-assets.githubusercontent.com/full-body' },
        });
      assert.ok(init?.signal instanceof AbortSignal);
      signals.push(init.signal);

      return new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            assert.equal(signals[0]?.aborted, false);
            pulls++;
            controller.enqueue(Buffer.from(pulls === 1 ? 'first' : 'last'));

            if (pulls === 2) controller.close();
          },
        }),
      );
    });

    assert.deepEqual(await client.download(51), Buffer.from('firstlast'));
    assert.equal(pulls, 2);
    assert.equal(signals.length, 1);
    assert.equal(signals[0]?.aborted, true);
  });

  test('bounded read client propagates an abort during storage body consumption', async () => {
    const timer = new AbortController();
    const original = Object.getOwnPropertyDescriptor(AbortSignal, 'timeout');
    const reason = new DOMException('body deadline', 'TimeoutError');
    let timeouts = 0;
    let storageCalls = 0;
    let pulls = 0;
    Object.defineProperty(AbortSignal, 'timeout', {
      configurable: true,
      value: () => (++timeouts === 1 ? new AbortController().signal : timer.signal),
    });

    try {
      const client = createPublishedReleaseReadClient('token', async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

        if (url.startsWith('https://api.github.com/'))
          return new Response(null, {
            status: 302,
            headers: { location: 'https://release-assets.githubusercontent.com/body-abort' },
          });
        storageCalls++;
        assert.ok(init?.signal instanceof AbortSignal);
        const signal = init.signal;

        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
            },
            pull(controller) {
              pulls++;

              if (pulls === 1) controller.enqueue(Buffer.from('a'));
              else timer.abort(reason);
            },
          }),
          { status: 206, headers: { 'content-range': 'bytes 0-2/3' } },
        );
      });

      await assert.rejects(
        () => client.download(52),
        (error) => error === reason,
      );
      assert.equal(timeouts, 2);
      assert.equal(storageCalls, 1);
      assert.equal(pulls, 2);
    } finally {
      if (original) Object.defineProperty(AbortSignal, 'timeout', original);
      else Reflect.deleteProperty(AbortSignal, 'timeout');
    }
  });

  test('bounded read client refuses changed totals, overlaps, and short later ranges without retry', async () => {
    const first = Buffer.alloc(2 * 1024 * 1024);

    for (const contentRange of [
      'bytes 2097152-2097153/2097154',
      'bytes 2097151-2097154/2097155',
      'bytes 2097152-2097153/2097155',
    ]) {
      let storageCalls = 0;

      const client = createPublishedReleaseReadClient('token', async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

        if (url.startsWith('https://api.github.com/'))
          return new Response(null, {
            status: 302,
            headers: { location: 'https://release-assets.githubusercontent.com/later-proof' },
          });
        storageCalls++;

        return storageCalls === 1
          ? new Response(first, { status: 206, headers: { 'content-range': 'bytes 0-2097151/2097155' } })
          : new Response(Buffer.from('abc'), { status: 206, headers: { 'content-range': contentRange } });
      });

      await assert.rejects(() => client.download(53), /release asset range (total changed|offset rejected)/);
      assert.equal(storageCalls, 2);
    }
  });

  test('bounded read client assembles out-of-order ranges and limits concurrent reads', async () => {
    const partSize = 2 * 1024 * 1024;
    const total = 9 * partSize + 3;

    const expected = Buffer.concat([
      ...Array.from({ length: 9 }, (_, index) => Buffer.alloc(partSize, index)),
      Buffer.from('end'),
    ]);

    const requested: number[] = [];
    const completed: number[] = [];
    let active = 0;
    let peak = 0;

    const client = createPublishedReleaseReadClient('token', async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

      if (url.startsWith('https://api.github.com/'))
        return new Response(null, {
          status: 302,
          headers: { location: 'https://release-assets.githubusercontent.com/parallel' },
        });
      const headers = new Headers(init?.headers);
      assert.equal(headers.has('authorization'), false);
      const requestedRange = /^bytes=(\d+)-(\d+)$/.exec(headers.get('range') ?? '');
      assert.ok(requestedRange);
      const start = Number(requestedRange[1]);
      const end = Number(requestedRange[2]);
      const part = start / partSize;
      assert.equal(end, Math.min(start + partSize, total) - 1);
      requested.push(part);
      peak = Math.max(peak, ++active);

      if (part > 0) await Bun.sleep(10 * (10 - part));
      active--;
      completed.push(part);

      return new Response(expected.subarray(start, end + 1), {
        status: 206,
        headers: { 'content-range': `bytes ${start}-${end}/${total}` },
      });
    });

    assert.ok((await client.download(54)).equals(expected));
    assert.deepEqual(
      requested,
      Array.from({ length: 10 }, (_, index) => index),
    );
    assert.equal(peak, 8);
    assert.equal(active, 0);
    assert.ok(completed.indexOf(8) < completed.indexOf(1));
  });

  test('bounded read client cancels sibling ranges and observes their exit before refusing', async () => {
    const storageUrl = 'https://release-assets.githubusercontent.com/cancel-batch';
    const signals: AbortSignal[] = [];
    let siblingClosed = false;

    const client = createPublishedReleaseReadClient('token', async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

      if (url.startsWith('https://api.github.com/'))
        return new Response(null, { status: 302, headers: { location: storageUrl } });
      assert.ok(init?.signal instanceof AbortSignal);
      const signal = init.signal;
      signals.push(signal);

      if (signals.length === 1)
        return new Response(Buffer.alloc(2 * 1024 * 1024), {
          status: 206,
          headers: { 'content-range': 'bytes 0-2097151/4194305' },
        });

      if (signals.length === 2) return new Response(null, { status: 200 });

      try {
        await new Promise<never>((_, reject) => {
          if (signal.aborted) reject(signal.reason);
          else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      } finally {
        await Bun.sleep(1);
        siblingClosed = true;
      }

      throw Error('unexpected sibling completion');
    });

    await assert.rejects(() => client.download(55), /release asset range status rejected/);
    assert.equal(signals.length, 3);
    assert.ok(signals.every((signal) => signal === signals[0] && signal.aborted));
    assert.ok(siblingClosed);
  });

  test('bounded read client rejects invalid asset ids before fetch', async () => {
    let calls = 0;

    const client = createPublishedReleaseReadClient('secret-token', async () => {
      calls++;

      return new Response(null, { status: 200 });
    });

    await assert.rejects(() => client.download(Number.MAX_SAFE_INTEGER + 1));
    await assert.rejects(() => client.download(0));
    assert.equal(calls, 0);
  });
});

describe('GitHub release publication owner', () => {
  test('diagnostics are exclusive, bounded, terminal, and do not retain poisoned data', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'publication-diagnostic-'));

    try {
      const log = new PublicationDiagnostic(dir, '123', '1');
      assert.throws(() => new PublicationDiagnostic(dir, '123', '1'));
      const poison = 'secret-token-body-query\n    at check (tooling/release-ci-evidence.ts:999:1)';
      const fetcher = async () => new Response(poison, { status: 403 });
      await observedPublicationFetch(
        log,
        fetcher,
        `https://api.github.com/repos/x/y/actions/artifacts/123?token=${poison}`,
      );
      log.event('error', { error: Object.assign(new Error(poison), { reason: 'created_draft_missing_from_list' }) });
      log.event('error', { error: new Error('second') });

      for (let i = 0; i < 500; i++) log.event('response', { route: poison, status: 200 });
      log.close('failure');
      const raw = readFileSync(path.join(dir, 'diagnostic-123-1.ndjson'), 'utf8');

      const rows = raw
        .trim()
        .split('\n')
        .map((line): Record<string, unknown> => {
          const value: unknown = JSON.parse(line);

          if (typeof value !== 'object' || value === null || Array.isArray(value))
            throw new Error('diagnostic log row is not an object');
          const row: Record<string, unknown> = Object.fromEntries(Object.entries(value));
          assert.equal(typeof row.event, 'string');
          assert.ok(row.kind === undefined || typeof row.kind === 'string');
          assert.ok(row.sites === undefined || Array.isArray(row.sites));
          assert.ok(row.method === undefined || typeof row.method === 'string');
          assert.ok(row.route === undefined || typeof row.route === 'string');
          assert.ok(row.status === undefined || typeof row.status === 'number');

          return row;
        });

      assert.ok(Buffer.byteLength(raw) <= 65536 && rows.length <= 256);
      assert.equal(raw.includes(poison), false);
      assert.equal(rows.filter((row) => row.event === 'error').length, 1);
      const error = rows.find((row) => row.event === 'error');
      assert.ok(error);
      assert.equal(error.kind, 'exception');
      assert.equal(error.reason, undefined);
      assert.deepEqual(error.sites, []);
      assert.ok(rows.some((row) => row.event === 'request' && row.method === 'GET'));
      assert.ok(
        rows.some((row) => row.event === 'response' && row.route === 'producer-artifact' && row.status === 403),
      );
      assert.deepEqual(rows.at(-1), { event: 'terminal', stage: 'startup', outcome: 'failure' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test('overlapping traced fetches keep their diagnostics isolated', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'publication-overlap-'));

    try {
      const first = new PublicationDiagnostic(dir, '123', '1');
      const second = new PublicationDiagnostic(dir, '123', '2');
      let release!: () => void;

      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });

      const pending = observedPublicationFetch(
        first,
        async () => {
          await gate;

          return new Response(null, { status: 201 });
        },
        'https://api.github.com/repos/x/y/releases',
        { method: 'POST' },
      );

      await observedPublicationFetch(
        second,
        async () => new Response(null, { status: 204 }),
        'https://api.github.com/repos/x/y/git/commits/a',
        { method: 'PATCH' },
      );
      release();
      await pending;
      first.close('success');
      second.close('success');
      const a = readFileSync(path.join(dir, 'diagnostic-123-1.ndjson'), 'utf8');
      const b = readFileSync(path.join(dir, 'diagnostic-123-2.ndjson'), 'utf8');
      assert.match(a, /"method":"POST"/);
      assert.doesNotMatch(a, /"route":"commit"/);
      assert.match(b, /"method":"PATCH"/);
      assert.doesNotMatch(b, /"route":"release"/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test('rejects an unapproved publisher invocation before diagnostic creation or provider access', async () => {
    const runId = String(randomInt(1_000_000_000_000, 9_000_000_000_000));
    const diagnostic = path.resolve(import.meta.dir, '../../../.tmp/ci-publication', `diagnostic-${runId}-1.ndjson`);
    const fetcher = spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected provider access'));

    try {
      await assert.rejects(
        () =>
          publisherMain({
            CI: 'true',
            GITHUB_ACTIONS: 'true',
            GITHUB_JOB: 'publish',
            GITHUB_RUN_ID: runId,
            GITHUB_RUN_ATTEMPT: '1',
            VIDA_NATIVE_CI_ENABLED: 'true',
          }),
        /dispatch approval is inactive/,
      );
      assert.equal(existsSync(diagnostic), false);
      assert.equal(fetcher.mock.calls.length, 0);
    } finally {
      fetcher.mockRestore();
    }
  });
  test('publishes one claim, annotated tag, draft release, and exact assets', async () => {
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
  });

  test('reconciles a created draft that is initially absent from the list without replaying creation', async () => {
    const api = new DelayedDraftGitHub();
    const receipt = await publish(api);
    assert.equal(receipt.status, 'published');
    assert.equal(receipt.release_id, 77);
    assert.equal(api.draftLists, 2);
    assert.equal(api.exactReads, 1);
    assert.deepEqual(api.draftListingWaits, []);
    assert.equal(api.mutations.filter((mutation) => mutation === 'POST /releases').length, 1);
    assert.equal(api.releases[0]?.assets.length, 2);
    const snapshot = [...api.mutations];
    assert.equal((await publish(api)).status, 'already-published');
    assert.deepEqual(api.mutations, snapshot);
  });

  test('publishes the same draft when its list entry is delayed beyond the immediate readback', async () => {
    const api = new DelayedDraftGitHub('visible', 7);
    const receipt = await publish(api);
    assert.equal(receipt.status, 'published');
    assert.equal(receipt.release_id, 77);
    assert.equal(api.draftLists, 7);
    assert.equal(api.exactReads, 1);
    assert.deepEqual(api.draftListingWaits, [1_000, 3_000, 8_000, 16_000, 32_000]);
    assert.equal(api.mutations.filter((mutation) => mutation === 'POST /releases').length, 1);
    assert.equal(api.releases[0]?.assets.length, contents.length);
    const snapshot = [...api.mutations];
    assert.equal((await publish(api)).status, 'already-published');
    assert.deepEqual(api.mutations, snapshot);
  });

  test.each([
    ['missing-id', 'created_draft_missing_by_id'],
    ['wrong-id', 'created_draft_id_mismatch'],
    ['published-id', 'release_metadata_mismatch'],
    ['unlisted', 'created_draft_missing_from_list'],
    ['duplicate', 'release_list_ambiguous'],
    ['tag-drift', 'tag_changed_during_draft_readback'],
  ] as const)('refuses %s during delayed draft readback before uploading assets', async (observation, reason) => {
    const lateConflict = observation === 'duplicate' || observation === 'tag-drift';
    const api = new DelayedDraftGitHub(observation, lateConflict ? 7 : 2);
    await assert.rejects(
      () => publish(api),
      (error: unknown) => publicationFailureReason(error) === reason,
    );
    assert.equal(api.exactReads, 1);
    const mustWait = lateConflict || observation === 'unlisted';
    assert.deepEqual(api.draftListingWaits, mustWait ? [1_000, 3_000, 8_000, 16_000, 32_000] : []);
    assert.deepEqual(api.mutations, ['POST /git/tags', 'POST /git/refs', 'POST /releases']);
    assert.equal(api.releases.length, 1);
    assert.equal(api.releases[0]?.draft, true);
    assert.equal(api.releases[0]?.assets.length, 0);
  });

  test('validates only the matching release metadata and refuses a list without exact tags', async () => {
    const api = new MemoryGitHub();
    api.unrelatedReleases.push({ tag_name: 'v0.0.1', name: null, body: null });
    assert.equal((await publish(api)).status, 'published');
    const snapshot = [...api.mutations];
    assert.equal((await publish(api)).status, 'already-published');
    api.unrelatedReleases.push({ tag_name: null });
    await assert.rejects(
      () => publish(api),
      (error: unknown) => publicationFailureReason(error) === 'release_list_invalid',
    );
    assert.deepEqual(api.mutations, snapshot);
  });

  test('refuses a competing release discovered after assets are uploaded', async () => {
    class CompetingRelease extends MemoryGitHub {
      override async json(
        method: 'GET' | 'POST' | 'PATCH',
        suffix: string,
        body?: unknown,
        allow404 = false,
      ): Promise<object | null> {
        const draft = this.releases[0];

        if (method === 'GET' && suffix === '/releases?per_page=100' && draft?.assets.length === contents.length)
          return [draft, { ...draft, id: 78 }];

        return super.json(method, suffix, body, allow404);
      }
    }

    const api = new CompetingRelease();
    await assert.rejects(
      () => publish(api),
      (error: unknown) => publicationFailureReason(error) === 'release_list_ambiguous',
    );
    assert.equal(api.releases[0]?.assets.length, contents.length);
    assert.equal(api.releases[0]?.draft, true);
    assert.ok(api.mutations.every((mutation) => !mutation.startsWith('PATCH')));
  });

  test('records a verified publisher readback failure reason without raw remote details', async () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'publication-readback-diagnostic-'));

    try {
      const diagnostic = new PublicationDiagnostic(directory, '148', '1');

      try {
        await assert.rejects(
          () => publish(new DelayedDraftGitHub('unlisted')),
          (error: unknown) => {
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
  });

  test('a completed retry is read-only and supplies the durable claim to recovery', async () => {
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
  });

  test.each([
    ['tag object', '/git/tags'],
    ['tag ref', '/git/refs'],
    ['draft release', '/releases'],
    ['asset upload', 'UPLOAD'],
    ['publish transition', '/releases/77'],
  ])('reconciles a response lost after %s effect without duplicate remote records', async (_label, fault) => {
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
  });

  test('rejects a tag bound to a different source before writes', async () => {
    const api = new MemoryGitHub();
    const sha = 'c'.repeat(40);
    const tag = { tag: 'v0.1.6', message: 'foreign', object: { type: 'commit', sha: 'd'.repeat(40) } };
    api.tags.set(sha, tag);
    api.refs.set('v0.1.6', { ref: 'refs/tags/v0.1.6', object: { type: 'tag', sha } });
    await assert.rejects(() => publish(api));
    assert.equal(api.mutations.length, 0);
    assert.equal(api.refs.get('v0.1.6')?.object.sha, sha);
  });

  test('rejects durable claim drift in newly formed producer assets before writes', async () => {
    const api = new MemoryGitHub();
    await publish(api);
    const before = api.mutations.length;
    const changed = [{ file: contents[0]?.file ?? '', data: Buffer.from('changed-linux') }, contents[1]!];
    const claims: Array<PublicationClaim | null> = [];
    await assert.rejects(() => publish(api, changed, claims));
    assert.ok(claims[0]);
    assert.equal(api.mutations.length, before);
    assert.equal(api.releases[0]?.assets.length, 2);
  });

  test('does not fill a missing asset on an already published release', async () => {
    const api = new MemoryGitHub();
    await publish(api);
    const release = api.releases[0];
    assert.ok(release);
    release.assets.pop();
    const before = api.mutations.length;
    await assert.rejects(() => publish(api));
    assert.equal(api.mutations.length, before);
    assert.equal(release.assets.length, 1);
  });

  test.each(['starter', 'extra', 'mismatch', 'duplicate'])(
    'rejects malformed remote asset inventory: %s',
    async (kind) => {
      const api = new MemoryGitHub();
      await publish(api);
      const release = api.releases[0];
      assert.ok(release);

      if (kind === 'starter') release.assets[0]!.state = 'starter';

      if (kind === 'extra')
        release.assets.push({ id: 999, name: 'unexpected.zip', size: 1, state: 'uploaded', data: Buffer.from('x') });

      if (kind === 'mismatch') release.assets[0]!.data = Buffer.from('wrong-bytes');

      if (kind === 'duplicate') release.assets.push({ ...release.assets[0]!, id: 998 });
      const before = api.mutations.length;
      await assert.rejects(() => publish(api));
      assert.equal(api.mutations.length, before);
    },
  );

  test('rejects a malformed release boolean before publication', async () => {
    const api = new MemoryGitHub();
    await publish(api);
    const release = api.releases[0];
    assert.ok(release);
    api.malformedDraft = true;
    const before = api.mutations.length;
    await assert.rejects(() => publish(api));
    assert.equal(api.mutations.length, before);
  });
});
