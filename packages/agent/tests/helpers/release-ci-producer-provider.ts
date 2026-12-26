import type { CIDeliveryRequest } from '../../../../tooling/agent/release-ci-evidence.ts';
import { releaseDigest, releaseJSON } from '../../src/config/local-release-artifacts-boundary.ts';

const sourceCommit = 'a'.repeat(40);
const workflowBytes = Buffer.from('workflow definition fixture');
export const transportBytes = Buffer.from('opaque selected artifact ZIP bytes');
const storageURL = 'https://productionresults1.blob.core.windows.net/selected.zip';

export function requestFixture(target: 'bun-windows-x64' | 'bun-linux-x64' = 'bun-windows-x64'): CIDeliveryRequest {
  const body: Omit<CIDeliveryRequest, 'request_id'> = {
    schema: 'VidaCIDeliveryRequest/v1',
    operation_id: 'ci-producer-download-test',
    version: '1.2.3',
    repository_id: 'vida-agent',
    project_ids: ['agent'],
    target,
    source_binding: 'b'.repeat(64),
  };

  return { ...body, request_id: releaseDigest(releaseJSON(body)) };
}

export function profileFixture(request: CIDeliveryRequest, artifactHosts?: string[]) {
  const github = {
    repository: 'pomazanbohdan/vida-stack-lite',
    repository_id: 1340911900,
    workflow_id: 374583166,
    source_commit: sourceCommit,
    workflow_path: '.github/workflows/agent-native-delivery.yml',
    workflow_sha256: releaseDigest(workflowBytes),
    job: request.target === 'bun-linux-x64' ? 'native-linux-x64' : 'native-windows-x64',
    steps: [{ id: 'native-build', name: 'native-build' }],
  };

  if (artifactHosts !== undefined) Object.assign(github, { artifact_hosts: artifactHosts });

  return {
    issuer: 'github-actions',
    repository_id: request.repository_id,
    project_ids: request.project_ids,
    target: request.target,
    required_checks: ['native-build'],
    github,
  };
}

type QualityJob = ReturnType<typeof linuxSteps>['qualityJob'];

type JobChanges = Partial<Omit<QualityJob, 'id' | 'steps'>> & {
  id?: number | undefined;
  steps?: Partial<QualityJob['steps'][number]>[] | null | undefined;
};

export interface ProviderChanges {
  run?: { head_sha?: string; workflow_id?: number; status?: string; conclusion?: string };
  job?: JobChanges;
  artifact?: { name?: string; expired?: boolean; digest?: string; created_at?: string };
  qualityJob?: JobChanges;
  qualityJobs?: QualityJob[];
  redirect?: string;
}

function providerFixture(request: CIDeliveryRequest, changes: ProviderChanges) {
  const linux = request.target === 'bun-linux-x64';
  const { native, qualityJob } = linuxSteps();

  const run = {
    id: 123,
    run_attempt: 1,
    head_sha: sourceCommit,
    workflow_id: 374583166,
    path: '.github/workflows/agent-native-delivery.yml',
    event: 'workflow_dispatch',
    status: 'in_progress',
    conclusion: null,
    repository: { id: 1340911900, full_name: 'pomazanbohdan/vida-stack-lite' },
    head_repository: { id: 1340911900 },
    ...changes.run,
  };

  const job = {
    id: 1234,
    name: linux ? 'native-linux-x64' : 'native-windows-x64',
    run_id: 123,
    run_attempt: 1,
    status: 'completed',
    conclusion: 'success',
    started_at: linux ? '2026-10-30T09:00:11Z' : '2026-10-30T09:00:00Z',
    completed_at: '2026-10-30T09:01:00Z',
    steps: [native],
    ...changes.job,
  };

  const qualityJobs = changes.qualityJobs ?? [{ ...qualityJob, ...changes.qualityJob }];

  const artifact = {
    id: 456,
    name: `build-${request.request_id}-123-1`,
    expired: false,
    digest: `sha256:${releaseDigest(transportBytes)}`,
    created_at: '2026-10-30T09:00:30Z',
    workflow_run: {
      id: 123,
      repository_id: 1340911900,
      head_repository_id: 1340911900,
      head_sha: sourceCommit,
    },
    ...changes.artifact,
  };

  return {
    run,
    jobs: [job, ...(linux ? qualityJobs : [])],
    artifact,
    redirect: changes.redirect ?? storageURL,
  };
}

export type StubbedFetchState = {
  calls: string[];
  zipCalls: number;
  storageCalls: number;
  storageAuthorization: string | null;
};

export async function withStubbedFetch(
  request: CIDeliveryRequest,
  changes: ProviderChanges,
  action: (state: StubbedFetchState) => Promise<void>,
): Promise<void> {
  const fixture = providerFixture(request, changes);
  const previousFetch = globalThis.fetch;

  const state: StubbedFetchState = {
    calls: [],
    zipCalls: 0,
    storageCalls: 0,
    storageAuthorization: null,
  };

  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = new URL(input instanceof Request ? input.url : input instanceof URL ? input.href : input);
      state.calls.push(url.href);

      if (url.hostname === 'api.github.com') {
        if (url.pathname.endsWith('/actions/runs/123/attempts/1')) return Response.json(fixture.run);

        if (
          url.pathname === '/repos/pomazanbohdan/vida-stack-lite/contents/.github/workflows/agent-native-delivery.yml'
        )
          return Response.json({ encoding: 'base64', content: workflowBytes.toString('base64') });

        if (url.pathname.endsWith('/actions/runs/123/attempts/1/jobs'))
          return Response.json({ jobs: fixture.jobs, total_count: fixture.jobs.length });

        if (url.pathname === '/repos/pomazanbohdan/vida-stack-lite/actions/artifacts/456')
          return Response.json(fixture.artifact);

        if (url.pathname === '/repos/pomazanbohdan/vida-stack-lite/actions/artifacts/456/zip') {
          state.zipCalls += 1;

          return new Response(null, { status: 302, headers: { location: fixture.redirect } });
        }

        throw new Error(`unexpected API request: ${url.href}`);
      }

      state.storageCalls += 1;
      state.storageAuthorization = new Headers(init?.headers).get('authorization');

      return new Response(transportBytes, { status: 200 });
    },
    {
      preconnect: () => {
        throw new Error('unexpected preconnect');
      },
    },
  );

  try {
    return await action(state);
  } finally {
    globalThis.fetch = previousFetch;
  }
}

export function linuxSteps() {
  const quality = {
    name: 'release-assurance',
    status: 'completed',
    conclusion: 'success',
    number: 8,
    started_at: '2026-10-30T09:00:01Z',
    completed_at: '2026-10-30T09:00:10Z',
  };

  return {
    qualityJob: {
      id: 789,
      name: 'release-assurance',
      run_id: 123,
      run_attempt: 1,
      status: 'completed',
      conclusion: 'success',
      started_at: '2026-10-30T09:00:00Z',
      completed_at: '2026-10-30T09:00:10Z',
      steps: [quality],
    },
    native: {
      name: 'native-build',
      status: 'completed',
      conclusion: 'success',
      number: 9,
      started_at: '2026-10-30T09:00:11Z',
      completed_at: '2026-10-30T09:00:25Z',
    },
    quality,
  };
}
