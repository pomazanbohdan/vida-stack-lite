import assert from 'node:assert/strict';
import { spyOn } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runBoundedSubprocess } from './bounded-subprocess.ts';
import {
  main as publisherMain,
  observedPublicationFetch,
  PublicationDiagnostic,
} from '../../../../tooling/agent/release-ci-publisher.ts';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { isNumberValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';

function transportScript(repoRoot: string, fixture: string, runId: string) {
  const moduleURL = (relative: string) => pathToFileURL(path.join(repoRoot, relative)).href;

  return `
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
`;
}

export async function fullMode() {
  const fixture = mkdtempSync(path.join(os.tmpdir(), 'vida-publisher-full-mode-'));
  const repoRoot = path.resolve(import.meta.dir, '../../../..');
  const runId = String(randomInt(1_000_000_000_000, 9_000_000_000_000));
  const diagnostic = path.join(repoRoot, '.tmp/ci-publication', `diagnostic-${runId}-1.ndjson`);
  const script = path.join(fixture, 'publisher-full-mode.mjs');
  let completed = false;

  try {
    assert.equal(existsSync(diagnostic), false);
    // Isolate the transport from repository scanning and publication effects.
    writeFileSync(script, transportScript(repoRoot, fixture, runId), { flag: 'wx' });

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
}

export async function diagnostics() {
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
      .map((line) => {
        const value: unknown = JSON.parse(line);

        if (!isRecord(value)) throw new Error('diagnostic log row is not an object');
        const row = value;
        assert.ok(isStringValue(row.event));
        assert.ok(row.kind === undefined || isStringValue(row.kind));
        assert.ok(row.sites === undefined || Array.isArray(row.sites));
        assert.ok(row.method === undefined || isStringValue(row.method));
        assert.ok(row.route === undefined || isStringValue(row.route));
        assert.ok(row.status === undefined || isNumberValue(row.status));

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
    assert.ok(rows.some((row) => row.event === 'response' && row.route === 'producer-artifact' && row.status === 403));
    assert.deepEqual(rows.at(-1), { event: 'terminal', stage: 'startup', outcome: 'failure' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function overlap() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'publication-overlap-'));

  try {
    const first = new PublicationDiagnostic(dir, '123', '1');
    const second = new PublicationDiagnostic(dir, '123', '2');
    const { promise: gate, resolve: release } = Promise.withResolvers<void>();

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
}

export async function unapproved() {
  const runId = String(randomInt(1_000_000_000_000, 9_000_000_000_000));
  const diagnostic = path.resolve(import.meta.dir, '../../../../.tmp/ci-publication', `diagnostic-${runId}-1.ndjson`);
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
}
