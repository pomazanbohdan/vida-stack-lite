import { expect } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import { run } from '../../bin/run.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import {
  hasFreshCorrectiveGeneration,
  historicalCorrectiveAuthorizationConfigMatches,
  historicalCorrectivePreparationConfigMatches,
  historicalCorrectiveSuccessorBinding,
  type HistoricalCorrectiveSuccessorReceipt,
} from '../../src/orchestration/historical-corrective-rebind.ts';
import { readLocalSourceWriteAuthorization } from '../../src/orchestration/local-source-authorization.ts';
import { sourcePreparationJournalEvidence } from '../../src/orchestration/observed-receipt-evidence.ts';
import { buildAdmittedDevelopmentPacket } from '../../src/orchestration/admitted-development-packet.ts';
import { HostStateStore, type WorkState } from '../../src/host-state.ts';
import { MastraSessionLedger } from '../../src/orchestration/persistent-session-handoff.ts';
import { prepareFinalAssurance, readCorrectivePacketJournals } from '../../src/orchestration/final-assurance.ts';
import { writeFailedFinalPreparationInputs } from './failed-final-correction-fixture.ts';
import { assertAdmittedRuntimeCodeCurrent } from '../../src/orchestration/admitted-session-execution.ts';
import { type MutableFixture } from './runtime-config-rebind-fixture.ts';
import { historicalTransitionProof } from './historical-corrective-rebind-transition-fixture.ts';
import {
  json,
  record,
  mutableFixtureCopy,
  requiredPacketWorkItem,
  requiredSelectionKind,
  requiredSelectionIntent,
  withProfileModel,
  livePlanes,
  mutateIntakeToStaleInventory,
  setHostFence,
} from './historical-corrective-rebind-support.ts';
import { withFailedTester } from './historical-corrective-rebind-release.ts';

/**
 * Packet-guard + approval-artifact successor joins (Phase E2 blockers):
 * after a genuine `--correct` successor+authorize under B, the A-configured
 * planning items of the verified recovery-1 prefix must pass the admitted
 * development packet predicate — through the CLI `--issue-wave` path — with
 * a stale (differing) intake inventory as well as an equal one, and the
 * retained A-bound scoped Source authorization must join through the same
 * Host successor receipt so the writer item issues. Absent, foreign
 * (attempt/base-run/endpoint) and ambiguous successor receipts deny the
 * same items at packet level, and absent/foreign receipts do not join the
 * authorization artifact.
 */
export async function packetJoinScenario(staleInventory: boolean): Promise<void> {
  const label = staleInventory ? 'differing-inventory' : 'equal-inventory';
  await withFailedTester(async (f, release) => {
    const live = livePlanes(f.config);

    if (staleInventory) {
      const staleCount = mutateIntakeToStaleInventory({ root: f.root, database: f.database, identity: f.identity });
      expect(staleCount).toBe(live.codePaths.length - 1);
      expect(() => assertAdmittedRuntimeCodeCurrent(f.root, f.store, f.identity)).toThrow(
        /admitted runtime inventory differs/,
      );
    }

    const initial = f.store.readWorkSessionSnapshot(f.identity, 1);
    const work0 = initial.host.work!;
    const ticket = initial.host.ledger!.tickets.find((entry) => entry.ticket_id === work0.lease!.ticket_id);

    if (!ticket?.expires_at) throw new Error('Packet-join fixture ticket expiry missing');
    const { baselineYaml, released } = await release(ticket.expires_at, `fixture:a2-packet-join-${label}`);
    const releasedWork = released.host.work!;
    let configB = withProfileModel(f.config, 'fixture-model-b');
    const targetConfigDigest = runtimeConfigDigest(configB);
    writeFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), stringifyYaml(configB));
    configB = loadRuntimeConfig(f.root);
    expect(runtimeConfigDigest(configB)).toBe(targetConfigDigest);
    const initializationPath = path.join(f.root, '.agent/runtime-initialization.v1.json');
    const initialization = record(JSON.parse(readFileSync(initializationPath, 'utf8')));
    initialization.config_digest = targetConfigDigest;
    writeFileSync(initializationPath, json(initialization));

    const proof = historicalTransitionProof({
      root: f.root,
      workId: f.identity.work_id,
      workspaceId: f.store.workspaceId,
      projectIds: f.identity.project_ids,
      repositoryId: work0.binding.repository_id,
      bundle: configB.runtime.bundle,
      integrationsDigest: canonicalJsonDigest(configB.integrations),
      baselineConfigDigest: releasedWork.binding.config_digest,
      targetConfigDigest,
      baselineYaml,
    });

    if (proof.status !== 'closed_config_transition_proven') throw new Error('Fixture proof shape missing');
    setHostFence(f.database, f.store.workspaceId, proof.transition.fence);

    const predictedWork: WorkState = {
      ...releasedWork,
      binding: historicalCorrectiveSuccessorBinding(releasedWork.binding, {
        targetConfigDigest,
        targetRuntimeCodeDigest: live.codeDigest,
        targetSchemaDigest: live.schemaDigest,
      }),
      lifecycle: {
        ...releasedWork.lifecycle,
        config_binding: {
          config_digest: targetConfigDigest,
          schema_digest: live.schemaDigest,
          runtime_code_digest: live.codeDigest,
        },
      },
    };

    const { preparationPath } = await writeFailedFinalPreparationInputs({
      root: f.root,
      work: predictedWork,
      attempt: 1,
    });

    const planPath = path.join(f.root, '.agent/work', f.identity.work_id, 'correction-plan.json');
    writeFileSync(
      planPath,
      json({
        schema: 'CorrectiveExecutionPlan/v1',
        work_id: f.identity.work_id,
        attempt: 1,
        stage_ids: ['develop_task', 'validate_focused', 'test_task'],
        user_instruction_ref: `fixture:a2-packet-join-${label}`,
        preparation_path: preparationPath,
        historical_successor: {
          native_session_handle: 'session',
          target_runtime_code_digest: live.codeDigest,
          target_schema_digest: live.schemaDigest,
          source_transition: proof,
        },
      }),
    );

    const baseArgs = [
      '--project-root',
      f.root,
      '--repository',
      f.identity.repository_id,
      '--project',
      f.identity.project_ids[0]!,
      '--work-path',
      'AGENT.sidecar.md',
      '--work-id',
      f.identity.work_id,
      '--attempt',
      '1',
      '--scope-digest',
      releasedWork.binding.work_source_revision,
      '--team',
      'default-development',
      '--kind',
      'task',
      '--intent',
      'task_execution',
      '--workflow',
      'task_execution',
    ];

    const correctResult = record(
      await run([
        ...baseArgs,
        '--correct',
        planPath,
        '--expected-revision',
        String(released.journal!.version.revision),
        '--expected-digest',
        released.journal!.version.digest,
      ]),
    );

    expect(correctResult.status).toBe('correction_authorized');
    const successorWork = f.store.readHostStateSnapshot(f.identity).work!;
    expect(successorWork.binding.config_digest).toBe(targetConfigDigest);
    const receipt = f.store.readHistoricalCorrectiveSuccessor(f.identity, 1);

    if (!receipt) throw new Error('Packet-join successor receipt missing after authorize');
    // The recovery-1 planning prerequisite carries configuration A.
    const planningJournal = f.store.readWorkSessionJournal(f.identity)!;
    expect(planningJournal.state.corrective_execution?.correction_generation).toBe(1);

    if (staleInventory) {
      const configPath = path.join(f.root, 'agent-runtime.config.v1.yaml');
      const accepted = readFileSync(configPath);

      try {
        writeFileSync(configPath, stringifyYaml(withProfileModel(configB, 'fixture-model-c')));
        expect(runtimeConfigDigest(loadRuntimeConfig(f.root))).not.toBe(targetConfigDigest);
        expect(() => assertAdmittedRuntimeCodeCurrent(f.root, f.store, f.identity)).toThrow(
          'historical corrective successor does not bind the protected intake and successor endpoint',
        );
      } finally {
        writeFileSync(configPath, accepted);
      }
    }

    // Packet-level predicate: the genuine Host receipt joins the A items.
    const workItem = requiredPacketWorkItem(assertAdmittedRuntimeCodeCurrent(f.root, f.store, f.identity).work_item);

    const selection: Parameters<typeof buildAdmittedDevelopmentPacket>[0]['selection'] = {
      team: successorWork.binding.team_id,
      kind: requiredSelectionKind(workItem.canonical_kind),
      intent: requiredSelectionIntent(workItem.intent),
      project: workItem.project_id,
      risk_flags: workItem.risk_flags,
      labels: workItem.labels,
    };

    const packetStore = (
      successor: HistoricalCorrectiveSuccessorReceipt | null,
      configured: ReturnType<HostStateStore['readDeliveredWorkContinuationReceipt']> = null,
    ): NonNullable<Parameters<typeof buildAdmittedDevelopmentPacket>[0]['sourceStore']> => ({
      snapshotCurrentTaskSourceSources: (identity, threadId, paths, attempt) =>
        f.store.snapshotCurrentTaskSourceSources(identity, threadId, paths, attempt),
      readHistoricalCorrectiveSuccessor: () => successor,
      readDeliveredWorkContinuationReceipt: () => configured,
      readInitialSourceContinuationLineageView: () => null,
      readInitialSourceContinuationReceipt: () => null,
      readInitialSourceFrontierCodeRebindReceipt: () => null,
      readCompletedSourceReportRecoveryReceipt: () => null,
      readQualifiedRuntimeCodeContinuations: () => [],
    });

    const packetLedger = new MastraSessionLedger(
      f.database,
      f.store.workspaceId,
      loadRuntimeConfig(f.root),
      f.root,
      f.store,
    );

    const packetInput = (
      successor: HistoricalCorrectiveSuccessorReceipt | null,
      configured?: ReturnType<HostStateStore['readDeliveredWorkContinuationReceipt']>,
    ): Parameters<typeof buildAdmittedDevelopmentPacket>[0] => ({
      repositoryRoot: f.root,
      config: loadRuntimeConfig(f.root),
      host: f.store.readHostStateSnapshot(f.identity),
      sourceStore: packetStore(successor, configured),
      ledger: packetLedger.currentSnapshot(f.identity.work_id)!,
      workItem,
      selection,
      configuredContext: null,
    });

    const packet = buildAdmittedDevelopmentPacket(packetInput(receipt));
    expect(packet.implementation_constraints.some((entry) => entry.startsWith('Observed task synthesis '))).toBe(true);

    const cloneReceipt = (): MutableFixture<HistoricalCorrectiveSuccessorReceipt> => mutableFixtureCopy(receipt);
    // Absent receipt: no join, the same A items are denied by the predicate.

    expect(() => buildAdmittedDevelopmentPacket(packetInput(null))).toThrow(
      /prior research or synthesis has an unobserved, failed or mismatched action/,
    );
    // Foreign attempt: same A items denied by the packet predicate.
    const foreignAttempt = cloneReceipt();
    foreignAttempt.attempt = 99;
    expect(() => buildAdmittedDevelopmentPacket(packetInput(foreignAttempt))).toThrow(
      /prior research or synthesis has an unobserved, failed or mismatched action/,
    );
    // Foreign base run.
    const foreignRun = cloneReceipt();
    foreignRun.prior_work.execution = { ...foreignRun.prior_work.execution, run_id: 'foreign-base-run' };
    expect(() => buildAdmittedDevelopmentPacket(packetInput(foreignRun))).toThrow(
      /prior research or synthesis has an unobserved, failed or mismatched action/,
    );
    // Foreign B endpoint (successor binding no longer equals current binding).
    const foreignEndpoint = cloneReceipt();
    foreignEndpoint.target_config_digest = 'f'.repeat(64);
    foreignEndpoint.successor_binding = { ...foreignEndpoint.successor_binding, config_digest: 'f'.repeat(64) };
    expect(() => buildAdmittedDevelopmentPacket(packetInput(foreignEndpoint))).toThrow(
      /prior research or synthesis has an unobserved, failed or mismatched action/,
    );
    // Ambiguous: a configured-frontier receipt coexists with the successor.
    expect(() =>
      // @ts-expect-error Deliberately malformed configured-frontier receipt for the ambiguity denial.
      buildAdmittedDevelopmentPacket(packetInput(receipt, { request: { action: { kind: 'configured_frontier' } } })),
    ).toThrow(/multiple Host Source continuation records are ambiguous/);

    // Approval-artifact join (matcher level): the retained A-bound scoped
    // authorization joins the B request only through the genuine Host
    // successor receipt with a fresh corrective generation; absent or
    // foreign receipts, and no fresh generation, do not join it.
    const authorizationRef = successorWork.lifecycle.references.find(
      (ref) => ref.kind === 'execution_approval' && ref.disposition === 'current',
    );

    if (!authorizationRef) throw new Error('Packet-join execution_approval reference missing');
    const authorization = readLocalSourceWriteAuthorization(f.root, authorizationRef.path).authorization;
    expect(authorization.config_digest).toBe(receipt.prior_config_digest);
    expect(authorization.config_digest).not.toBe(successorWork.binding.config_digest);
    const correctionAuthorized = hasFreshCorrectiveGeneration(successorWork, planningJournal.state, receipt);
    expect(correctionAuthorized).toBe(true);

    const authorizationMatches = (
      successor: HistoricalCorrectiveSuccessorReceipt | null,
      authorized: boolean = correctionAuthorized,
      artifact = authorization,
    ): boolean =>
      historicalCorrectiveAuthorizationConfigMatches({
        receipt: successor,
        identity: f.identity,
        attempt: 1,
        work: successorWork,
        authorization: artifact,
        currentConfigDigest: successorWork.binding.config_digest,
        correctionAuthorized: authorized,
      });

    expect(authorizationMatches(receipt)).toBe(true);
    expect(authorizationMatches(null)).toBe(false);
    expect(authorizationMatches(receipt, false)).toBe(false);
    const foreignAuthAttempt = cloneReceipt();
    foreignAuthAttempt.attempt = 99;
    expect(authorizationMatches(foreignAuthAttempt)).toBe(false);
    const foreignAuthRun = cloneReceipt();
    foreignAuthRun.prior_work.execution = { ...foreignAuthRun.prior_work.execution, run_id: 'foreign-base-run' };
    expect(authorizationMatches(foreignAuthRun)).toBe(false);
    const foreignAuthEndpoint = cloneReceipt();
    foreignAuthEndpoint.target_config_digest = 'f'.repeat(64);
    foreignAuthEndpoint.successor_binding = { ...foreignAuthEndpoint.successor_binding, config_digest: 'f'.repeat(64) };
    expect(authorizationMatches(foreignAuthEndpoint)).toBe(false);
    // Ordinary current-config artifact: no receipt needed (unchanged path).
    expect(
      authorizationMatches(null, false, { ...authorization, config_digest: successorWork.binding.config_digest }),
    ).toBe(true);

    // Preparation matcher A-branch (direct): the joined prior configuration
    // matches only through the genuine fresh receipt.
    const preparationMatches = (
      successor: HistoricalCorrectiveSuccessorReceipt | null,
      authorized: boolean = correctionAuthorized,
    ): boolean =>
      historicalCorrectivePreparationConfigMatches({
        receipt: successor,
        identity: f.identity,
        attempt: 1,
        work: successorWork,
        configDigest: receipt.prior_config_digest,
        correctionAuthorized: authorized,
      });

    expect(preparationMatches(receipt)).toBe(true);
    expect(preparationMatches(null)).toBe(false);
    expect(preparationMatches(receipt, false)).toBe(false);

    // Settled prior-configuration generation replica (the Codex sd237
    // probe shape): the retained prior Work already carries correction
    // count 1 and the archived gen-1 journal names generation 1 with its
    // own gen-1 authorization record — the successor transaction
    // preserves the count, so equality alone reads "fresh". Against the
    // B-bound successor Work both the freshness predicate (with the
    // receipt) and the approval/preparation matchers must deny, even
    // when a caller passes a literal true, and the planning-evidence
    // index must not index the A planning items.
    const settledReceipt = cloneReceipt();
    settledReceipt.prior_work.lifecycle.assurance.correction_count = 1;
    // The unguarded equality shape really is the settled trap:
    expect(hasFreshCorrectiveGeneration(successorWork, planningJournal.state)).toBe(true);
    expect(hasFreshCorrectiveGeneration(successorWork, planningJournal.state, settledReceipt)).toBe(false);
    expect(authorizationMatches(settledReceipt, true)).toBe(false);
    expect(preparationMatches(settledReceipt, true)).toBe(false);
    const ledgerSnapshot = packetLedger.currentSnapshot(f.identity.work_id)!;

    const planningState = readCorrectivePacketJournals(
      f.root,
      successorWork,
      ledgerSnapshot,
      loadRuntimeConfig(f.root).workflows[successorWork.binding.workflow_id],
    ).planning;

    const genuineEvidence = sourcePreparationJournalEvidence(ledgerSnapshot, successorWork, planningState, receipt);
    expect([...genuineEvidence.keys()].some((key) => key.includes(`/${planningState.run_id}/`))).toBe(true);

    const settledEvidence = sourcePreparationJournalEvidence(
      ledgerSnapshot,
      successorWork,
      planningState,
      settledReceipt,
    );

    expect([...settledEvidence.keys()].some((key) => key.includes(`/${planningState.run_id}/`))).toBe(false);

    // EXECUTE-phase recovery fence (the sd237 gen-2 shape): the
    // post-authorize Work is in EXECUTE with an unissued corrective
    // journal. Final-assurance prepare — the owner that attaches
    // prerequisite references, and then only in TRACE/PLAN — denies
    // before any write because the journal has unfinished actions, so
    // a byte-mismatched retained preparation set at EXECUTE has no
    // owner-supported replacement-ref path (see a2-release Fixup-2).
    expect(successorWork.lifecycle.phase).toBe('EXECUTE');
    expect(() =>
      prepareFinalAssurance({
        root: f.root,
        config: loadRuntimeConfig(f.root),
        store: f.store,
        identity: f.identity,
        journal: ledgerSnapshot,
        preparationPath,
      }),
    ).toThrow('focused workflow has failed or unknown outcomes');
    expect(f.store.readHostStateSnapshot(f.identity).work?.lifecycle.phase).toBe('EXECUTE');

    // CLI path: resume, then --issue-wave. The packet check passes inside
    // the CLI (the A-configured planning items join via the successor
    // receipt, in both inventory shapes), the source-write approval
    // verifier joins the retained A-bound authorization through the same
    // receipt, and the writer item is issued.
    const resumed = record(await run(baseArgs));
    const resumedVersion = record(resumed.state_version);

    const issued = record(
      await run([
        ...baseArgs,
        '--issue-wave',
        'true',
        '--expected-revision',
        String(resumedVersion.revision),
        '--expected-digest',
        String(resumedVersion.digest),
      ]),
    );

    expect(issued.status).toBeTypeOf('string');
    const issuedJournal = f.store.readWorkSessionJournal(f.identity)!;
    const writerItem = issuedJournal.state.items.find((item) => item.request.stage_id === 'develop_task');
    expect(writerItem).toBeDefined();
    expect(writerItem!.issue_id).not.toBeNull();
    expect(writerItem!.observation).toBeNull();
  });
}
