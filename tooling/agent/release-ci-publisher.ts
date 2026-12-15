import { createHash } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, writeFileSync, writeSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  downloadGitHubCIProducerArtifact,
  readCIProducerFormationMembers,
  validateCIProducerFormationMembers,
  readAuthorizedNativeCIDispatch,
  validateCIDownloadLocation,
} from './release-ci-evidence.ts';
import {
  publicationFailureReason,
  publishGitHubRelease,
  type PublicationAPI,
  type NativePairFenceReadAPI,
  type PublicationReadAPI,
  type PublicationProducer,
} from './release-github-publication.ts';
import { releaseSourceBinding, releasePath } from '../../packages/agent/bin/local-release-artifacts.ts';
import { releaseJSON } from '../../packages/agent/src/config/local-release-artifacts-boundary.ts';
import { checkManifest, readPin } from '../../packages/agent/bin/bun.ts';

const repo = 'pomazanbohdan/vida-stack-lite';
const apiBase = `https://api.github.com/repos/${repo}`;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
type Fetch = (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>;
const guardErrors = new WeakSet<Error>();
const good = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
function need(ok: unknown, why: string): asserts ok {
  if (!ok) {
    const error = new Error(why);
    guardErrors.add(error);
    throw error;
  }
}
const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const controlled = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && !/[\p{Cc}]/u.test(v);
const positive = (v: string | undefined): number => {
  need(v !== undefined && /^[1-9]\d*$/.test(v), 'invalid producer identity');
  const n = Number(v);
  need(Number.isSafeInteger(n), 'invalid producer identity');
  return n;
};
async function response(
  fetcher: Fetch,
  url: string,
  init: RequestInit,
  redirect: RequestInit['redirect'] = 'error',
): Promise<Response> {
  const res = await fetcher(url, {
    ...init,
    redirect,
    signal: AbortSignal.timeout(300000),
  });
  if (!res.ok) throw new Error(`GitHub HTTP ${res.status}`);
  return res;
}
async function bodyBytes(res: Response, limit: number): Promise<Buffer> {
  need(res.body !== null, 'response body missing');
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      const chunk: unknown = item.value;
      need(chunk instanceof Uint8Array, 'response body chunk invalid');
      size += chunk.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new Error('response exceeds size limit');
      }
      chunks.push(chunk);
    }
  } catch (error) {
    await reader.cancel();
    throw error;
  }
  return Buffer.concat(
    chunks.map((chunk) => Buffer.from(chunk)),
    size,
  );
}

type ReleaseAssetByteRange = { start: number; end: number; total: number };

function parseReleaseAssetByteRange(header: string | null): ReleaseAssetByteRange {
  need(header !== null, 'release asset range missing');
  const match = /^bytes (0|[1-9]\d*)-(0|[1-9]\d*)\/(0|[1-9]\d*)$/.exec(header);
  need(match?.[1] !== undefined && match[2] !== undefined && match[3] !== undefined, 'release asset range invalid');
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = Number(match[3]);
  need(
    Number.isSafeInteger(start) &&
      Number.isSafeInteger(end) &&
      Number.isSafeInteger(total) &&
      total > 0 &&
      total <= 256 * 1024 * 1024 &&
      start <= end &&
      end < total,
    'release asset range bounds invalid',
  );
  return { start, end, total };
}

async function readStorageAssetRange(res: Response, start: number, requestedEnd: number, total?: number) {
  need(res.status === 206, 'release asset range status rejected');
  const encoding = res.headers.get('content-encoding');
  need(encoding === null || encoding.toLowerCase() === 'identity', 'release asset range encoding rejected');
  const range = parseReleaseAssetByteRange(res.headers.get('content-range'));
  need(
    range.start === start && range.end === Math.min(requestedEnd, range.total - 1),
    'release asset range offset rejected',
  );
  need(total === undefined || total === range.total, 'release asset range total changed');
  const expectedBytes = range.end - range.start + 1;
  const contentLength = res.headers.get('content-length');
  if (contentLength !== null)
    need(
      /^(0|[1-9]\d*)$/.test(contentLength) && Number(contentLength) === expectedBytes,
      'release asset range length invalid',
    );
  const bytes = await bodyBytes(res, expectedBytes);
  need(bytes.length === expectedBytes, 'release asset range body length rejected');
  return { bytes, total: range.total };
}

async function readBoundedStorageAsset(fetcher: Fetch, location: string): Promise<Buffer> {
  const owner = new AbortController();
  const signal = AbortSignal.any([AbortSignal.timeout(300000), owner.signal]);
  const chunkSize = 2 * 1024 * 1024;
  const parallelRanges = 8;
  const request = (start: number, end: number) =>
    fetcher(location, {
      headers: { Accept: 'application/octet-stream', Range: `bytes=${start}-${end}` },
      redirect: 'error',
      signal,
    });
  try {
    const initial = await request(0, chunkSize - 1);
    if (initial.status === 200) return await bodyBytes(initial, 256 * 1024 * 1024);
    const first = await readStorageAssetRange(initial, 0, chunkSize - 1);
    if (first.bytes.length === first.total) return first.bytes;
    const asset = Buffer.alloc(first.total);
    first.bytes.copy(asset);
    for (let start = first.bytes.length; start < first.total; start += parallelRanges * chunkSize) {
      const count = Math.min(parallelRanges, Math.ceil((first.total - start) / chunkSize));
      const batch = Array.from({ length: count }, async (_, index) => {
        const offset = start + index * chunkSize;
        const end = Math.min(offset + chunkSize - 1, first.total - 1);
        const response = await request(offset, end);
        const { bytes } = await readStorageAssetRange(response, offset, end, first.total);
        bytes.copy(asset, offset);
      });
      try {
        await Promise.all(batch);
      } catch (error) {
        owner.abort();
        await Promise.allSettled(batch);
        throw error;
      }
    }
    return asset;
  } finally {
    owner.abort();
  }
}
function hasNextJsonPage(res: Response): boolean {
  return /rel="?next"?/i.test(res.headers.get('link') ?? '');
}

async function jsonResponse(res: Response, allowPage = false): Promise<unknown> {
  need(allowPage || !hasNextJsonPage(res), 'GitHub pagination incomplete');
  const bytes = await bodyBytes(res, 8 * 1024 * 1024);
  try {
    const parsed: unknown = JSON.parse(bytes.toString('utf8'));
    need(parsed !== null, 'GitHub JSON invalid');
    return parsed;
  } catch {
    throw new Error('GitHub JSON invalid');
  }
}
type Stage =
  | 'startup'
  | 'source'
  | 'publication'
  | 'producer-linux'
  | 'producer-windows'
  | 'members'
  | 'validation'
  | 'receipt';

export function diagnosticRoute(input: string): string {
  try {
    const url = new URL(input);
    if (url.hostname !== 'api.github.com' && url.hostname !== 'uploads.github.com') return 'storage';
    const p = url.pathname;
    if (/\/actions\/runs\/\d+\/attempts\/\d+\/jobs$/.test(p)) return 'producer-jobs';
    if (/\/actions\/runs\//.test(p)) return 'producer-run';
    if (/\/contents\//.test(p)) return 'producer-workflow';
    if (/\/actions\/artifacts\/\d+\/zip$/.test(p)) return 'producer-redirect';
    if (/\/actions\/artifacts\//.test(p)) return 'producer-artifact';
    if (/\/git\/commits\//.test(p)) return 'commit';
    if (/\/git\/refs?\//.test(p)) return 'tag-ref';
    if (/\/git\/tags/.test(p)) return 'tag';
    if (/\/assets(?:\/|$)/.test(p)) return 'asset';
    if (/\/releases(?:\/|$)/.test(p)) return 'release';
  } catch {
    /* Retain only a fixed route class. */
  }
  return 'other';
}

export class PublicationDiagnostic {
  private fd: number;
  private count = 0;
  private bytes = 0;
  private firstError = false;
  stage: Stage = 'startup';
  constructor(directory: string, run: string, attempt: string) {
    if (!/^[1-9]\d*$/.test(run) || !/^[1-9]\d*$/.test(attempt)) throw new Error('invalid diagnostic identity');
    mkdirSync(directory, { recursive: true });
    this.fd = openSync(path.join(directory, `diagnostic-${run}-${attempt}.ndjson`), 'wx', 0o600);
    this.event('start');
  }
  event(
    event: 'start' | 'stage' | 'request' | 'response' | 'error' | 'terminal',
    details: {
      route?: string;
      method?: 'GET' | 'POST' | 'PATCH' | 'OTHER';
      status?: number;
      error?: unknown;
      outcome?: 'success' | 'failure';
    } = {},
  ): void {
    if (event === 'error' && this.firstError) return;
    if (event === 'error') this.firstError = true;
    const reason = event === 'error' ? publicationFailureReason(details.error) : undefined;
    const errorCode =
      details.error instanceof Error &&
      'code' in details.error &&
      typeof details.error.code === 'string' &&
      ['EACCES', 'EEXIST', 'ENOENT', 'ENOSPC', 'ETIMEDOUT', 'ECONNRESET'].includes(details.error.code)
        ? details.error.code
        : undefined;
    const row = {
      event,
      stage: this.stage,
      ...(details.route &&
      [
        'commit',
        'tag-ref',
        'tag',
        'release',
        'asset',
        'producer-run',
        'producer-workflow',
        'producer-jobs',
        'producer-artifact',
        'producer-redirect',
        'storage',
        'other',
      ].includes(details.route)
        ? { route: details.route }
        : {}),
      ...(event === 'request' && details.method ? { method: details.method } : {}),
      ...(Number.isInteger(details.status) && details.status! >= 100 && details.status! <= 599
        ? { status: details.status }
        : {}),
      ...(event === 'error'
        ? {
            type: details.error instanceof Error ? 'Error' : 'unknown',
            kind: details.error instanceof Error && guardErrors.has(details.error) ? 'guard' : 'exception',
            ...(errorCode ? { code: errorCode } : {}),
            ...(reason ? { reason } : {}),
            sites: [],
          }
        : {}),
      ...(details.outcome ? { outcome: details.outcome } : {}),
    };
    const data = Buffer.from(JSON.stringify(row) + '\n');
    const reserved = event === 'error' || event === 'terminal';
    if (
      (!reserved && (this.count >= 254 || this.bytes + data.length > 64000)) ||
      this.count >= 256 ||
      this.bytes + data.length > 65536
    )
      return;
    for (let offset = 0; offset < data.length;) {
      const written = writeSync(this.fd, data, offset, data.length - offset);
      if (written <= 0) throw new Error('diagnostic write failed');
      offset += written;
    }
    this.count++;
    this.bytes += data.length;
  }
  close(outcome: 'success' | 'failure'): void {
    try {
      this.event('terminal', { outcome });
      fsyncSync(this.fd);
    } finally {
      closeSync(this.fd);
    }
  }
}

export async function observedPublicationFetch(
  diagnostic: PublicationDiagnostic,
  fetcher: Fetch,
  input: Parameters<typeof fetch>[0],
  init?: RequestInit,
): Promise<Response> {
  const route = diagnosticRoute(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  diagnostic.event('request', {
    route,
    method: method === 'GET' || method === 'POST' || method === 'PATCH' ? method : 'OTHER',
  });
  const res = await fetcher(input, init);
  diagnostic.event('response', { route, status: res.status });
  return res;
}

function publisherInvocation(env: NodeJS.ProcessEnv) {
  const dispatch = readAuthorizedNativeCIDispatch(env);
  need(dispatch.mode === 'publish' && dispatch.linux && env.GITHUB_JOB === 'publish', 'publisher ingress rejected');
  need(process.platform === 'win32' && process.arch === 'x64', 'publisher runner identity rejected');
  const pin = readPin(path.join(root, 'packages/agent'));
  checkManifest(path.join(root, 'packages/agent'), pin);
  need(process.versions.bun === pin, 'publisher Bun pin differs');
  need(env.CI_WINDOWS_RESULT === 'success' && env.CI_LINUX_RESULT === 'success', 'producer workflow result rejected');
  const runId = String(positive(env.GITHUB_RUN_ID));
  const runAttempt = String(positive(env.GITHUB_RUN_ATTEMPT));
  const winProducer: PublicationProducer = {
    request: dispatch.primary,
    run_id: runId,
    run_attempt: positive(env.CI_WINDOWS_PRODUCER_ATTEMPT),
    artifact_id: String(positive(env.CI_WINDOWS_ARTIFACT_ID)),
  };
  const linProducer: PublicationProducer = {
    request: dispatch.linux,
    run_id: runId,
    run_attempt: positive(env.CI_LINUX_PRODUCER_ATTEMPT),
    artifact_id: String(positive(env.CI_LINUX_ARTIFACT_ID)),
  };
  need(winProducer.run_attempt === linProducer.run_attempt, 'producer attempts differ');
  const { GITHUB_TOKEN: token, GITHUB_OUTPUT: output } = env;
  need(controlled(token), 'publisher token missing');
  need(controlled(output), 'publisher output context unavailable');
  const packageValue: unknown = JSON.parse(readFileSync(path.join(root, 'packages/agent/package.json'), 'utf8'));
  need(good(packageValue) && typeof packageValue.version === 'string', 'package manifest invalid');
  const version = packageValue.version;
  need(winProducer.request.version === version, 'CI request identity differs');
  const binding = releaseSourceBinding(root).source_binding;
  need(winProducer.request.source_binding === binding, 'CI request identity differs');
  return { source: dispatch.commit, pin, runId, runAttempt, winProducer, linProducer, token, output, binding, version };
}

export async function main(env: NodeJS.ProcessEnv = process.env): Promise<unknown> {
  const invocation = publisherInvocation(env);
  const diagnostic = new PublicationDiagnostic(
    path.join(root, '.tmp/ci-publication'),
    invocation.runId,
    invocation.runAttempt,
  );
  const originalFetch = globalThis.fetch;
  const tracedFetch: Fetch = (input, init) => observedPublicationFetch(diagnostic, originalFetch, input, init);
  let outcome: 'success' | 'failure' = 'failure';
  try {
    const result = await publisherMain(invocation, diagnostic, tracedFetch);
    outcome = 'success';
    return result;
  } catch (error) {
    diagnostic.event('error', { error });
    throw error;
  } finally {
    diagnostic.close(outcome);
  }
}

function gitHubJsonResponse(
  fetcher: Fetch,
  token: string,
  method: 'GET' | 'POST' | 'PATCH',
  suffix: string,
  data?: unknown,
): Promise<Response> {
  const headers = new Headers({
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    Authorization: `Bearer ${token}`,
  });
  if (data !== undefined) headers.set('Content-Type', 'application/json');
  return fetcher(apiBase + suffix, {
    method,
    headers,
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    redirect: 'error',
    signal: AbortSignal.timeout(300000),
  });
}

function createNativeGitHubReleaseClient(
  token: string,
  fetcher: Fetch = fetch,
  boundedStorageRanges = false,
): PublicationAPI {
  need(controlled(token), 'publisher token missing');
  return {
    async json(method, suffix, data, allow404 = false) {
      const res = await gitHubJsonResponse(fetcher, token, method, suffix, data);
      if (allow404 && res.status === 404) return null;
      if (!res.ok) throw new Error(`GitHub HTTP ${res.status}`);
      return jsonResponse(res);
    },
    async upload(id, file, data) {
      const url = `https://uploads.github.com/repos/${repo}/releases/${id}/assets?name=${encodeURIComponent(file)}`;
      const res = await response(fetcher, url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(data.length),
        },
        body: data,
      });
      return jsonResponse(res);
    },
    async download(id) {
      const url = `${apiBase}/releases/assets/${id}`;
      const res = await fetcher(url, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/octet-stream',
          'X-GitHub-Api-Version': '2022-11-28',
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(300000),
      });
      if (res.status === 200) return bodyBytes(res, 256 * 1024 * 1024);
      need(res.status === 302, 'release asset redirect status rejected');
      const location = validateCIDownloadLocation(res.headers.get('location'), [
        'release-assets.githubusercontent.com',
      ]);
      const storage = new URL(location);
      need(storage.hostname === 'release-assets.githubusercontent.com', 'release asset host rejected');
      if (boundedStorageRanges) return readBoundedStorageAsset(fetcher, location);
      return bodyBytes(
        await response(fetcher, location, {
          headers: { Accept: 'application/octet-stream' },
        }),
        256 * 1024 * 1024,
      );
    },
  };
}

export function createPublishedReleaseReadClient(
  token: string,
  fetcher: Fetch = fetch,
): PublicationReadAPI & NativePairFenceReadAPI {
  const api = createNativeGitHubReleaseClient(token, fetcher, true);
  return {
    async json(method, suffix, body, allow404) {
      need(method === 'GET' && body === undefined, 'read-only transport rejected');
      return api.json('GET', suffix, undefined, allow404);
    },
    async page(suffix) {
      const res = await gitHubJsonResponse(fetcher, token, 'GET', suffix);
      if (!res.ok) throw new Error(`GitHub HTTP ${res.status}`);
      return { value: await jsonResponse(res, true), hasNext: hasNextJsonPage(res) };
    },
    async download(id) {
      need(Number.isSafeInteger(id) && id > 0, 'asset id invalid');
      return api.download(id);
    },
  };
}

async function publisherMain(
  {
    source,
    pin,
    winProducer,
    linProducer,
    token,
    output: githubOutput,
    binding,
    version,
  }: ReturnType<typeof publisherInvocation>,
  diagnostic: PublicationDiagnostic,
  fetcher: Fetch,
): Promise<unknown> {
  diagnostic.stage = 'source';
  diagnostic.event('stage');
  const { request: win } = winProducer;
  const { request: lin } = linProducer;
  const api = createNativeGitHubReleaseClient(token, fetcher);
  const commitResponse = await api.json('GET', `/git/commits/${source}`);
  need(
    good(commitResponse) &&
      commitResponse.sha === source &&
      good(commitResponse.committer) &&
      typeof commitResponse.committer.date === 'string' &&
      commitResponse.committer.date.endsWith('Z'),
    'source commit date invalid',
  );
  const workflow = readFileSync(path.join(root, '.github/workflows/agent-native-delivery.yml'));
  const bashInstallerHash = sha(readFileSync(releasePath(root, 'install/install.sh')));
  diagnostic.stage = 'publication';
  diagnostic.event('stage');
  const receipt = await publishGitHubRelease({
    api,
    identity: {
      operation_id: win.operation_id,
      version,
      source_commit: source,
      source_binding: binding,
    },
    tagger_date: commitResponse.committer.date,
    async formAssets(existing) {
      const producers = [...(existing?.producers ?? [linProducer, winProducer])].sort((left, right) =>
        left.request.target.localeCompare(right.request.target),
      );
      need(producers.length === 2, 'producer pair invalid');
      const assets: Array<{ file: string; data: Buffer }> = [];
      const candidates: Array<Record<string, unknown>> = [];
      // Establish the publication-wide Source quality proof before either target is downloaded.
      const targets: string[] = ['bun-linux-x64', 'bun-windows-x64'];
      for (const target of targets) {
        diagnostic.stage = target === 'bun-windows-x64' ? 'producer-windows' : 'producer-linux';
        diagnostic.event('stage');
        const selectedRequest = target === 'bun-windows-x64' ? win : lin;
        const producer = producers.find((item) => item.request.target === target);
        need(
          producer && releaseJSON(producer.request) === releaseJSON(selectedRequest),
          'recovered producer request differs',
        );
        const profile = {
          issuer: 'github-actions',
          repository_id: 'vida-agent',
          project_ids: ['agent'],
          target,
          required_checks: ['native-build'],
          github: {
            repository: repo,
            repository_id: 1340911900,
            workflow_id: 374583166,
            source_commit: source,
            workflow_path: '.github/workflows/agent-native-delivery.yml',
            workflow_sha256: sha(workflow),
            job: target === 'bun-windows-x64' ? 'native-windows-x64' : 'native-linux-x64',
            steps: [{ id: 'native-build', name: 'native-build' }],
          },
        };
        const downloaded = await downloadGitHubCIProducerArtifact({
          root,
          token,
          signal: AbortSignal.timeout(300000),
          request: selectedRequest,
          profile,
          run_id: producer.run_id,
          run_attempt: producer.run_attempt,
          artifact_id: producer.artifact_id,
          observer: (event) => diagnostic.event(event.phase, event),
        });
        const windows = target === 'bun-windows-x64';
        const installer = readFileSync(
          path.join(root, windows ? 'packages/agent/tooling/install-windows.ps1' : 'install/install.sh'),
        );
        diagnostic.stage = 'members';
        diagnostic.event('stage');
        const members = await readCIProducerFormationMembers({
          root,
          request: selectedRequest,
          transport_path: downloaded.transport_path,
          installer_bytes: installer,
          ...(windows
            ? {}
            : {
                sdk: {
                  source_commit: source,
                  run_id: producer.run_id,
                  run_attempt: producer.run_attempt,
                },
              }),
        });
        diagnostic.stage = 'validation';
        diagnostic.event('stage');
        const checked = validateCIProducerFormationMembers({
          request: selectedRequest,
          members,
          providerObservation: {
            issuer: 'github-actions',
            run_id: producer.run_id,
            run_attempt: producer.run_attempt,
            artifact_id: producer.artifact_id,
          },
          profile,
        });
        need(checked.candidate.manifest.pin === pin, 'candidate Bun pin differs');
        const suffix = windows ? 'windows-x64' : 'linux-x64';
        const executableName = `vida-agent-${target}${windows ? '.exe' : ''}`;
        need(checked.candidate.manifest.asset.file === executableName, 'native asset name differs');
        const exec = members.asset_bytes;
        const manifest = Buffer.from(members.manifest_bytes);
        assets.push(
          { file: executableName, data: exec },
          { file: `vida-agent-${target}.manifest.json`, data: manifest },
        );
        assets.push({
          file: `SHA256SUMS-${suffix}`,
          data: Buffer.from(`${sha(manifest)}  vida-agent-${target}.manifest.json\n${sha(exec)}  ${executableName}\n`),
        });
        assets.push({
          file: windows ? 'install-windows.ps1' : 'install.sh',
          data: members.installer_bytes,
        });
        if (!windows) need(sha(members.installer_bytes) === bashInstallerHash, 'Linux installer Source changed');
        candidates.push({
          target,
          request_id: selectedRequest.request_id,
          archive_sha256: checked.candidate.archive_sha256,
          manifest_sha256: checked.candidate.manifest_sha256,
          payload_id: checked.candidate.manifest.payloadId,
          payload_bytes: checked.candidate.manifest.asset.bytes,
          payload_sha256: checked.candidate.manifest.asset.sha256,
          executable: {
            file: executableName,
            bytes: exec.length,
            sha256: sha(exec),
          },
        });
      }
      const proof = {
        schema: 'VidaGitHubProducerProof/v1',
        source_commit: source,
        version,
        source_binding: binding,
        producers: producers.map(({ request: producerRequest, run_id, run_attempt, artifact_id }) => ({
          request: producerRequest,
          run_id,
          run_attempt,
          artifact_id,
        })),
        candidates,
      };
      assets.push({
        file: 'publication-provenance.json',
        data: Buffer.from(releaseJSON(proof) + '\n'),
      });
      diagnostic.stage = 'publication';
      diagnostic.event('stage');
      return { producers, assets };
    },
  });
  diagnostic.stage = 'receipt';
  diagnostic.event('stage');
  const receiptDir = path.join(root, '.tmp/ci-publication');
  mkdirSync(receiptDir, { recursive: true });
  const output = path.join(receiptDir, 'receipt.json');
  writeFileSync(output, JSON.stringify(receipt) + '\n', { flag: 'wx' });
  writeFileSync(githubOutput, `tag=${receipt.tag}\nversion=${version}\nbash_installer_sha256=${bashInstallerHash}\n`, {
    flag: 'a',
  });
  process.stdout.write(JSON.stringify(receipt) + '\n');
  return receipt;
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    const reason = publicationFailureReason(error);
    const detail = reason
      ? `${reason}. Retain remote state and inspect before retry.`
      : error instanceof Error && /^GitHub HTTP \d{3}$/.test(error.message)
        ? error.message.slice(0, 512)
        : 'publisher check or transport failed; retain remote state and inspect before retry';
    process.stderr.write(`publication failed: ${detail}\n`);
    process.exitCode = 1;
  });
}
