import { releaseDigest as sha, releaseJSON as json } from '../../src/config/local-release-artifacts-boundary.ts';
import * as ciEvidence from '../../../../tooling/agent/release-ci-evidence.ts';
import { type CIDeliveryRequest } from './release-retarget-core.ts';

const ciContext = { schema: 'ProjectContext/v1', repository_id: 'vida-agent', project_ids: ['agent'] };

function nativeBuildEnvironment(request: CIDeliveryRequest, commit: string) {
  const { request_id: _requestId, ...body } = request;
  const windowsBody = { ...body, target: 'bun-windows-x64' };

  const primary =
    request.target === 'bun-windows-x64' ? request : { ...windowsBody, request_id: sha(json(windowsBody)) };

  const linux = request.target === 'bun-linux-x64' ? request : null;
  const primaryInput = json(primary);
  const linuxInput = linux ? json(linux) : '';

  return {
    CI: 'true',
    GITHUB_ACTIONS: 'true',
    VIDA_NATIVE_CI_ENABLED: 'false',
    VIDA_NATIVE_CI_ADMISSION: ciEvidence.nativeCIDispatchAdmission('build', commit, primaryInput, linuxInput),
    GITHUB_REPOSITORY: 'pomazanbohdan/vida-stack-lite',
    GITHUB_REPOSITORY_ID: '1340911900',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_WORKFLOW_REF: 'pomazanbohdan/vida-stack-lite/.github/workflows/agent-native-delivery.yml@refs/heads/main',
    CI_SOURCE_COMMIT: commit,
    GITHUB_SHA: commit,
    CI_REQUEST: primaryInput,
    CI_REQUEST_LINUX: linuxInput,
    CI_PUBLICATION: 'false',
    CI_DIAGNOSE_RUNTIME: 'false',
  };
}

export { ciContext, nativeBuildEnvironment };
