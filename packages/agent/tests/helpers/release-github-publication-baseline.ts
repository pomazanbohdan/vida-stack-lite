import assert from 'node:assert/strict';
import { spyOn } from 'bun:test';
import JSZip from 'jszip';
import path from 'node:path';
import { releaseDigest, releaseJSON } from '../../src/config/local-release-artifacts-boundary.ts';
import { observePublishedRelease } from '../../../../tooling/agent/release-github-publication.ts';
import {
  observeGitHubPublisherAttempt,
  validateGitHubPublicationReceiptBytes,
} from '../../../../tooling/agent/release-ci-evidence.ts';
import { identity, producers, MemoryGitHub, publish } from './github-publication.ts';

export const managedAssets = [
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
  steps: [step('publish-release', 1, '01', '10'), step('upload-publication-receipt', 2, '20', '40')],
};

function step(name: string, number: number, start: string, end: string) {
  return {
    name,
    number,
    status: 'completed',
    conclusion: 'success',
    started_at: '2026-10-30T12:00:' + start + 'Z',
    completed_at: '2026-10-30T12:00:' + end + 'Z',
  };
}

export async function receipt() {
  const api = new MemoryGitHub();
  const receipt = await publish(api, managedAssets);
  const observed = await observe(api);
  const root = path.resolve(import.meta.dir, '../../../..');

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
}

export async function inventory() {
  const api = new MemoryGitHub();
  await publish(api, managedAssets);
  const before = api.mutations.length;
  const result = await observe(api);
  assert.equal(result.kind, 'published_version_baseline');
  assert.equal(result.claim.source_commit, identity.source_commit);
  assert.equal(result.claim.assets.length, 9);
  assert.equal(result.assetInventoryDigest, releaseDigest(releaseJSON(result.claim.assets)));
  assert.equal(api.mutations.length, before);
}

export async function rejectInventory(kind: string) {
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
}
