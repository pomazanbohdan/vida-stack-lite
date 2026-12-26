import type { addObservedSynthesis } from './admitted-development-packet-research.ts';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import type { MastraSessionLedgerState } from '../../src/orchestration/persistent-session-handoff.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { configuredFrontierRepairFixture } from './configured-frontier-fixture.ts';
import {
  runtimeCodeContinuationProtectedWorkDigest,
  validateQualifiedRuntimeCodeContinuationRequest,
  validateQualifiedRuntimeCodeContinuationReceipt,
} from '../../src/orchestration/qualified-runtime-code-continuation.ts';
import { controlledPacketSnapshot, requiredValue, root, config } from './admitted-development-packet-snapshot.ts';

type FrontierRepairPacketSeed = NonNullable<Parameters<typeof configuredFrontierRepairFixture>[4]>;

function frontierRepairPacketSeed(
  input: Omit<FrontierRepairPacketSeed, 'ledger'> & {
    readonly ledger: { readonly state: Pick<MastraSessionLedgerState, 'source_scope' | 'completed'> };
  },
): FrontierRepairPacketSeed {
  return {
    workItem: input.workItem,
    selection: input.selection,
    host: { work: input.host.work },
    ledger: {
      state: {
        source_scope: requiredValue(input.ledger.state.source_scope, 'frontier repair source scope'),
        completed: input.ledger.state.completed,
      },
    },
  };
}

export function continuePacket(
  originalInput: ReturnType<typeof controlledPacketSnapshot | typeof addObservedSynthesis>,
  contents: string,
) {
  writeFileSync(path.join(root, originalInput.target), contents);
  const source = snapshotDeclaredSources(requireSafeRepositoryAccess(root), originalInput.allowedPaths);

  const { receipt } = configuredFrontierRepairFixture(
    true,
    false,
    { config, root, workspaceId: originalInput.host.work.workspace_id },
    'implementation',
    frontierRepairPacketSeed(originalInput),
    source,
  );

  const work = receipt.successor_work,
    state = receipt.successor_journal;

  const current = {
    ...originalInput,
    host: { ...originalInput.host, work, ledger: receipt.successor_ledger },
    ledger: { ...originalInput.ledger, state, version: receipt.journal_version },
  };

  const sourceStore = {
    snapshotCurrentTaskSourceSources: () => source,
    readDeliveredWorkContinuationReceipt: () => receipt,
  };

  return { current, work, state, sourceStore, receipt, source };
}

export function qualifiedContinuation({ work, state, receipt }: ReturnType<typeof continuePacket>) {
  const nextCode = canonicalJsonDigest('fixture-qualified-next-code');

  const codeRequest = validateQualifiedRuntimeCodeContinuationRequest({
    schema: 'QualifiedRuntimeCodeContinuationRequest/v1',
    identity: receipt.request.identity,
    attempt: receipt.attempt,
    nativeSessionHandle: receipt.request.nativeSessionHandle,
    leaseGeneration: 1,
    expectedWork: receipt.work_version,
    expectedLedger: receipt.ledger_version,
    expectedJournal: receipt.journal_version,
    expectedMaintenanceGeneration: 0,
    originalSourceScopeDigest: work.binding.work_source_revision,
    journalSourceScopeDigest: requiredValue(state.source_scope, 'continued journal source scope').digest,
    oldRuntimeCodeDigest: work.binding.runtime_code_digest,
    currentRuntimeCodeDigest: nextCode,
    oldRuntimeCodePaths: ['packages/agent/bin/run.mjs'],
    currentRuntimeCodePaths: ['packages/agent/bin/run.mjs'],
    oldManifestRef: '.tmp/fixture/old.json',
    oldManifestDigest: canonicalJsonDigest('fixture-old-manifest'),
    oldInstallRef: '.tmp/fixture/old-install.json',
    currentManifestRef: '.tmp/fixture/next.json',
    currentManifestDigest: canonicalJsonDigest('fixture-next-manifest'),
    currentInstallRef: '.tmp/fixture/next-install.json',
    systemUpdateRef: '.tmp/fixture/next-install.json',
    systemUpdateOperationId: 'fixture-next-operation',
    nativeSelfAttestationDigest: canonicalJsonDigest('fixture-self'),
  });

  const nextWork = {
    ...work,
    revision: work.revision + 1,
    binding: { ...work.binding, runtime_code_digest: nextCode, runtime_source_revision: nextCode },
    lifecycle: {
      ...work.lifecycle,
      revision: work.lifecycle.revision + 1,
      config_binding: { ...work.lifecycle.config_binding, runtime_code_digest: nextCode },
    },
  };

  const codeReceipt = validateQualifiedRuntimeCodeContinuationReceipt({
    schema: 'QualifiedRuntimeCodeContinuationReceipt/v1',
    request: codeRequest,
    request_digest: canonicalJsonDigest(codeRequest),
    protected_work_digest: runtimeCodeContinuationProtectedWorkDigest(work),
    work_version: { revision: nextWork.revision, digest: canonicalJsonDigest(nextWork) },
    endpoint_proof: {
      oldRuntime: {
        codeDigest: codeRequest.oldRuntimeCodeDigest,
        codePaths: codeRequest.oldRuntimeCodePaths,
        manifestRef: codeRequest.oldManifestRef,
        manifestDigest: codeRequest.oldManifestDigest,
        installRef: codeRequest.oldInstallRef,
      },
      currentRuntime: {
        codeDigest: codeRequest.currentRuntimeCodeDigest,
        codePaths: codeRequest.currentRuntimeCodePaths,
        manifestRef: codeRequest.currentManifestRef,
        manifestDigest: codeRequest.currentManifestDigest,
        installRef: codeRequest.currentInstallRef,
      },
      systemUpdate: { ref: codeRequest.systemUpdateRef, operationId: codeRequest.systemUpdateOperationId },
      nativeSelfAttestationDigest: codeRequest.nativeSelfAttestationDigest,
    },
    status: 'adopted',
    rights_granted: false,
    accepted_result: false,
    runtime_acceptance: false,
  });

  return { nextWork, codeReceipt };
}
