import assert from 'node:assert/strict';
import { pinnedZIPReaderFixture } from './release-retarget-fixtures.ts';
import { releaseDigest as sha } from '../../src/config/local-release-artifacts-boundary.ts';
import {
  recordCIDeliveryRequest,
  nativeDeliveryChecks,
  validateCIArtifactAttempt,
  validateCIDownloadLocation,
  validateCIZIPReaderVersions,
} from '../../../../tooling/agent/release-ci-evidence.ts';
import { type RetargetCase, type GitHubArtifactMutation, type ZIPPinMutation } from './release-retarget-core.ts';
import { fixture } from './release-retarget-fixture.ts';
import { requestForCI } from './release-retarget-candidate.ts';
import { ciContext } from './release-retarget-ci.ts';

function githubTransportFixture(request: ReturnType<typeof recordCIDeliveryRequest>, bytes: Buffer) {
  const commit = sha('inert selected published commit').slice(0, 40),
    started = '2026-10-04T09:00:00Z',
    completed = '2026-10-04T09:01:00Z';

  const profile = {
    issuer: 'github-actions',
    repository_id: request.repository_id,
    project_ids: request.project_ids,
    target: request.target,
    required_checks: [...nativeDeliveryChecks],
    github: {
      repository: 'pomazanbohdan/vida-stack-lite',
      repository_id: 1340911900,
      source_commit: commit,
      workflow_id: 7,
      workflow_path: '.github/workflows/agent-native-delivery.yml',
      job: 'native-windows-x64',
      artifact_hosts: ['artifacts.example.com'],
      workflow_sha256: sha('inert workflow definition'),
      steps: nativeDeliveryChecks.map((id) => ({ id, name: id })),
    },
  };

  const run = {
    id: 17,
    run_attempt: 2,
    head_sha: commit,
    workflow_id: 7,
    path: profile.github.workflow_path,
    event: 'workflow_dispatch',
    status: 'completed',
    conclusion: 'success',
    repository: { id: 1340911900, full_name: profile.github.repository },
    head_repository: { id: 1340911900 },
  };

  const job = {
    name: 'native-windows-x64',
    run_id: 17,
    run_attempt: 2,
    status: 'completed',
    conclusion: 'success',
    started_at: started,
    completed_at: completed,
    steps: nativeDeliveryChecks.map((name) => ({ name, status: 'completed', conclusion: 'success' })),
  };

  const artifact = {
    id: 19,
    name: request.request_id + '-2',
    expired: false,
    created_at: '2026-10-04T09:00:30Z',
    digest: 'sha256:' + sha(bytes),
    workflow_run: { id: 17, repository_id: 1340911900, head_repository_id: 1340911900, head_sha: commit },
  };

  return { profile, run, job, artifact };
}

const transportCases: RetargetCase[] = [
  [
    'CI artifact provenance binds attempt job time and rejects redirect origin escapes',
    async () => {
      const value = await fixture(),
        request = requestForCI({ ...value.input, context: ciContext, target: 'bun-windows-x64' });

      const data = githubTransportFixture(request, Buffer.from('inert transport'));

      const input = {
        artifact: data.artifact,
        request,
        run_id: '17',
        run_attempt: 2,
        repository_id: 1340911900,
        source_commit: data.profile.github.source_commit,
        job: data.job,
      };

      validateCIArtifactAttempt(input);

      for (const change of [
        (artifact) => {
          artifact.created_at = '2026-10-04T08:59:59Z';
        },
        (artifact) => {
          artifact.created_at = 'invalid';
        },
        (artifact) => {
          artifact.name = request.request_id + '-1';
        },
        (artifact) => {
          artifact.workflow_run.head_sha = sha('other').slice(0, 40);
        },
        (artifact) => {
          artifact.expired = true;
        },
      ] satisfies GitHubArtifactMutation[]) {
        const artifact = structuredClone(data.artifact);
        change(artifact);
        assert.throws(() => validateCIArtifactAttempt({ ...input, artifact }), /run attempt interval/);
      }

      assert.equal(
        validateCIDownloadLocation('https://artifacts.example.com/body?signed=opaque', ['artifacts.example.com']),
        'https://artifacts.example.com/body?signed=opaque',
      );

      for (const url of [
        'http://artifacts.example.com/body',
        'https://user:secret@artifacts.example.com/body',
        'https://artifacts.example.com:444/body',
        'https://artifacts.example.com.evil.test/body',
        'https://artifacts.example.com/body#secret',
      ])
        assert.throws(() => validateCIDownloadLocation(url, ['artifacts.example.com']), /origin differs/);
      assert.throws(
        () => validateCIDownloadLocation('https://artifacts.example.com/body', ['*.example.com']),
        /exact artifact hosts/,
      );
    },
  ],
  [
    'CI archive capability rejects installed or transitive lock drift before reading bytes',
    () => {
      const input = pinnedZIPReaderFixture();
      validateCIZIPReaderVersions(input);

      for (const change of [
        (value) => {
          value.zip.version = '3.10.3';
        },
        (value) => {
          value.fsSafe.version = '0.23.0';
        },
        (value) => {
          value.zip.name = 'foreign';
        },
        (value) => {
          value.lock = '{}';
        },
      ] satisfies ZIPPinMutation[]) {
        const value = structuredClone(input);
        change(value);
        assert.throws(() => validateCIZIPReaderVersions(value), /qualified Source dependency pins/);
      }
    },
  ],
];

export { transportCases, githubTransportFixture };
