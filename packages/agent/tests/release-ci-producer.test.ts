import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'bun:test';
import {
  downloadGitHubCIDelivery,
  downloadGitHubCIProducerArtifact,
  type CIDeliveryRequest,
  type ProducerDownloadEvent,
} from '../../../tooling/agent/release-ci-evidence.ts';
import {
  profileFixture,
  requestFixture,
  transportBytes,
  linuxSteps,
  withStubbedFetch,
  type ProviderChanges,
  type StubbedFetchState,
} from './helpers/release-ci-producer-provider.ts';

const formationHosts = ['productionresults1.blob.core.windows.net'];
const jobIdentity = /quality\/native job identity differs/;
const nativeStep = /required native step failed\/skipped or missing\/malformed/;
const qualityStep = /source-quality step failed\/skipped/;
const artifactInterval = /artifact differs from selected Source\/run attempt interval/;
const malformedJob = /selected provider job malformed/;

type DownloadOptions = Parameters<typeof downloadGitHubCIProducerArtifact>[0];

interface ProfileChanges {
  artifactHosts?: string[];
  workflowDigest?: string;
}

type Denial = [
  name: string,
  changes: ProviderChanges,
  error: RegExp,
  options?: ProfileChanges & { retained?: boolean },
];

function downloadOptions(root: string, request: CIDeliveryRequest, changes: ProfileChanges = {}): DownloadOptions {
  const profile = profileFixture(request, changes.artifactHosts);

  if (changes.workflowDigest) profile.github.workflow_sha256 = changes.workflowDigest;

  return { root, request, profile, token: 'explicit-api-token', run_id: 123, run_attempt: 1, artifact_id: 456 };
}

function archive(root: string, request: CIDeliveryRequest) {
  return path.join(root, '.tmp/ci-delivery', request.request_id, '123-1-456.zip');
}

async function withRoot(prefix: string, run: (root: string) => Promise<void>) {
  const root = mkdtempSync(path.join(tmpdir(), prefix));

  try {
    await run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function expectDownload(
  options: DownloadOptions,
  state: StubbedFetchState,
  download = downloadGitHubCIProducerArtifact,
) {
  const result = await download(options);
  assert.equal(result.run_id, '123');
  assert.equal(result.run_attempt, 1);
  assert.equal(result.artifact_id, '456');
  assert.deepEqual(readFileSync(path.join(options.root, result.transport_path)), transportBytes);
  assert.equal(state.zipCalls, 1);
  assert.equal(state.storageCalls, 1);
  assert.equal(state.storageAuthorization, null);
}

async function expectSuccess(request: CIDeliveryRequest, prefix: string, changes: ProviderChanges = {}) {
  await withRoot(prefix, (root) =>
    withStubbedFetch(request, changes, (state) => expectDownload(downloadOptions(root, request), state)),
  );
}

async function expectDenials(request: CIDeliveryRequest, denials: Denial[]) {
  const linux = request.target === 'bun-linux-x64';

  for (const [name, changes, error, options] of denials) {
    await withRoot(linux ? 'vida-ci-linux-quality-denial-' : 'vida-ci-producer-negative-', (root) =>
      withStubbedFetch(request, changes, async (state) => {
        const input = downloadOptions(root, request, options);
        await assert.rejects(downloadGitHubCIProducerArtifact(input), error, name);
        const retained = archive(root, request);

        if (options?.retained) assert.deepEqual(readFileSync(retained), transportBytes, name);
        else assert.equal(existsSync(retained), false, name);
        assert.equal(state.storageCalls, options?.retained ? 1 : 0, name);
        assert.equal(state.zipCalls, options?.retained || changes.redirect ? 1 : 0, name);
        assert.equal(state.storageAuthorization, null, name);
      }),
    );
  }
}

test('producer observer records 403 without URL or credentials before rejection', async () => {
  const request = requestFixture();
  const events: ProducerDownloadEvent[] = [];
  await withRoot('vida-observer-403-', async (root) => {
    const previous = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = Object.assign(
      async () => {
        calls++;

        return new Response('private body', { status: 403, headers: { 'x-private': 'secret-header' } });
      },
      { preconnect: previous.preconnect },
    );

    try {
      await assert.rejects(
        downloadGitHubCIProducerArtifact({
          ...downloadOptions(root, request),
          token: 'secret-token',
          observer: (event) => {
            events.push(event);
          },
        }),
        /provider response unavailable/,
      );
      assert.equal(calls, 1);
      assert.deepEqual(events, [
        { phase: 'request', route: 'producer-run', method: 'GET' },
        { phase: 'response', route: 'producer-run', method: 'GET', status: 403 },
      ]);
      assert.doesNotMatch(JSON.stringify(events), /secret|https|private/);
    } finally {
      globalThis.fetch = previous;
    }
  });
});

test('throwing and mutating observer cannot change download or validation', async () => {
  const request = requestFixture();

  const observer = (event: ProducerDownloadEvent): void => {
    if (event.phase === 'response') event.status = 200;
    globalThis.fetch = Object.assign(
      async () => {
        throw new Error('observer replaced fetch');
      },
      {
        preconnect: globalThis.fetch.preconnect,
      },
    );
    throw new Error('observer failure');
  };

  await withRoot('vida-observer-isolation-', async (root) => {
    await withStubbedFetch(request, { run: { head_sha: 'f'.repeat(40) } }, async (state) => {
      await assert.rejects(
        downloadGitHubCIProducerArtifact({ ...downloadOptions(root, request), observer }),
        /selected download run differs/,
      );
      assert.equal(state.calls.length, 1);
      assert.equal(state.storageCalls, 0);
      assert.equal(existsSync(archive(root, request)), false);
    });
    await withStubbedFetch(request, {}, (state) =>
      expectDownload({ ...downloadOptions(root, request), observer }, state),
    );
  });
});

test('producer downloader accepts the completed native producer during an in-progress workflow', async () => {
  const request = requestFixture();
  await expectSuccess(request, 'vida-ci-producer-success-');
  await expectSuccess(request, 'vida-ci-windows-empty-steps-', { job: { steps: [] } });
  await withRoot('vida-ci-producer-old-api-', (root) =>
    withStubbedFetch(request, {}, async (state) => {
      await assert.rejects(
        downloadGitHubCIDelivery(downloadOptions(root, request, { artifactHosts: formationHosts })),
        /selected download run differs/,
      );
      assert.equal(state.calls.length, 1);
      assert.equal(state.storageCalls, 0);
      assert.equal(existsSync(archive(root, request)), false);
    }),
  );

  await expectDenials(request, [
    [
      'formation artifact cannot substitute for a native build',
      { artifact: { name: `${request.request_id}-1` } },
      artifactInterval,
    ],
    ['wrong source SHA', { run: { head_sha: 'c'.repeat(40) } }, /selected download run differs/],
    ['failed job', { job: { conclusion: 'failure' } }, /selected download job differs/],
    [
      'skipped required step',
      { job: { steps: [{ name: 'native-build', status: 'completed', conclusion: 'skipped' }] } },
      /required native step failed\/skipped/,
    ],
    ['wrong artifact attempt name', { artifact: { name: `build-${request.request_id}-123-2` } }, artifactInterval],
    ['expired artifact', { artifact: { expired: true } }, artifactInterval],
    [
      'wrong redirect origin',
      { redirect: 'https://unapproved.invalid/selected.zip' },
      /producer artifact host rejected/,
    ],
    [
      'artifact digest mismatch',
      { artifact: { digest: `sha256:${'0'.repeat(64)}` } },
      /download digest differs; retain custody/,
      { retained: true },
    ],
  ]);
});

function linuxDenials(request: CIDeliveryRequest): Denial[] {
  const { quality, native } = linuxSteps();

  return [
    ['missing quality job', { qualityJobs: [] }, /unique release-assurance provider job/],
    ['failed quality job', { qualityJob: { conclusion: 'failure' } }, jobIdentity],
    ['skipped quality job', { qualityJob: { conclusion: 'skipped' } }, jobIdentity],
    ['unfinished quality job', { qualityJob: { status: 'in_progress' } }, jobIdentity],
    [
      'duplicate quality jobs',
      { qualityJobs: [linuxSteps().qualityJob, linuxSteps().qualityJob] },
      /unique release-assurance provider job/,
    ],
    [
      'quality job id duplicates native job',
      { qualityJob: { id: 1234 } },
      /native provider job ID is invalid or not unique/,
    ],
    ['missing quality job ID', { qualityJob: { id: undefined } }, jobIdentity],
    ['invalid quality job ID', { qualityJob: { id: 0 } }, jobIdentity],
    ['missing native job ID', { job: { id: undefined } }, /native provider job ID is invalid/],
    ['unsafe native job ID', { job: { id: Number.MAX_SAFE_INTEGER + 1 } }, /native provider job ID is invalid/],
    ['skipped quality', { qualityJob: { steps: [{ ...quality, conclusion: 'skipped' }] } }, qualityStep],
    ['failed quality', { qualityJob: { steps: [{ ...quality, conclusion: 'failure' }] } }, qualityStep],
    [
      'duplicate source-quality steps',
      { qualityJob: { steps: [quality, quality] } },
      /exactly one release-assurance step required/,
    ],
    ['unfinished quality', { qualityJob: { steps: [{ ...quality, status: 'in_progress' }] } }, qualityStep],
    [
      'missing source-quality step in nonempty quality job',
      { qualityJob: { steps: [{ name: 'upload', status: 'completed', conclusion: 'success' }] } },
      /exactly one release-assurance step required/,
    ],
    ['malformed quality steps', { qualityJob: { steps: null } }, malformedJob],
    ['undefined quality steps', { qualityJob: { steps: undefined } }, malformedJob],
    [
      'quality after build',
      { qualityJob: { completed_at: '2026-10-30T09:00:26Z' } },
      /quality job must precede native job/,
    ],
    [
      'quality timestamp malformed',
      { qualityJob: { steps: [{ ...quality, started_at: 'invalid' }] } },
      /step interval differs/,
    ],
    ['quality job interval malformed', { qualityJob: { started_at: 'invalid' } }, /provider job interval malformed/],
    [
      'quality job interval reversed',
      { qualityJob: { started_at: '2026-10-30T09:00:11Z' } },
      /provider job interval malformed/,
    ],
    ['artifact predates build and quality', { artifact: { created_at: '2026-10-30T09:00:05Z' } }, artifactInterval],
    [
      'artifact predates native build step completion',
      { artifact: { created_at: '2026-10-30T09:00:20Z' } },
      nativeStep,
    ],
    ['foreign quality attempt', { qualityJob: { run_attempt: 2 } }, jobIdentity],
    ['foreign quality run', { qualityJob: { run_id: 124 } }, jobIdentity],
    ['foreign Source', { run: { head_sha: 'c'.repeat(40) } }, /selected download run differs/],
    ['foreign workflow', { run: { workflow_id: 1 } }, /selected download run differs/],
    ['old artifact attempt', { artifact: { name: `build-${request.request_id}-123-2` } }, artifactInterval],
    ['changed workflow definition', {}, /workflow definition differs/, { workflowDigest: 'c'.repeat(64) }],
    [
      'missing native step in nonempty list',
      { job: { steps: [{ name: 'upload', status: 'completed', conclusion: 'success' }] } },
      nativeStep,
    ],
    ['failed native step', { job: { steps: [{ ...native, conclusion: 'failure' }] } }, nativeStep],
    [
      'malformed required native step',
      { job: { steps: [{ name: 'native-build', status: 'completed', conclusion: 'success' }] } },
      nativeStep,
    ],
    ['malformed native steps', { job: { steps: null } }, malformedJob],
    ['undefined native steps', { job: { steps: undefined } }, malformedJob],
    [
      'producer profile cannot override artifact host policy',
      {},
      /approved native producer profile required/,
      { artifactHosts: ['unapproved.invalid'] },
    ],
  ];
}

test('Linux publication requires its exact successful Source quality job before native formation', async () => {
  const request = requestFixture('bun-linux-x64');
  await expectSuccess(request, 'vida-ci-linux-quality-success-');
  await expectSuccess(request, 'vida-ci-linux-empty-steps-', { job: { steps: [] } });
  await expectSuccess(request, 'vida-ci-linux-empty-quality-steps-', { qualityJob: { steps: [] } });
  await expectDenials(request, linuxDenials(request));
});

test('completed-workflow downloader retains its formation artifact contract', async () => {
  const request = requestFixture();

  const completed = {
    run: { status: 'completed', conclusion: 'success' },
    artifact: { name: request.request_id + '-1' },
  };

  await withRoot('vida-ci-completed-formation-', (root) =>
    withStubbedFetch(request, completed, (state) =>
      expectDownload(
        downloadOptions(root, request, { artifactHosts: formationHosts }),
        state,
        downloadGitHubCIDelivery,
      ),
    ),
  );
});
