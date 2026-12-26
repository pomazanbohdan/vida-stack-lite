import { Database } from 'bun:sqlite';
import { expect } from 'bun:test';
import path from 'node:path';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { HostStateStore } from '../../src/host-state.ts';
import { historicalFixture, querySqliteRow } from './runtime-config-rebind-fixture.ts';
import { agentHostRowSnapshot } from './agent-host-row-snapshot.ts';
import { historicalTransitionProof } from './historical-corrective-rebind-transition-fixture.ts';
import { mutableSessionJournal, withProfileModel, successorStore } from './historical-corrective-rebind-support.ts';
import { correctiveSettledFixture } from './historical-corrective-rebind-settled.ts';

export function verifyDeniedEntries() {
  const cases = [
    {
      name: 'S-E-empty (nothing issued)',
      build: () => correctiveSettledFixture('inert'),
      pattern: /generation authorized under A/,
      handle: 'fixture-thread',
    },
    {
      name: 'S-D2-readonly settled gen-1',
      build: () => correctiveSettledFixture('readonly'),
      pattern: /no supported release route/,
      handle: 'fixture-thread',
    },
  ] as const;

  for (const entry of cases) {
    const subject = entry.build(),
      { f } = subject,
      database = new Database(path.join(f.root, '.agent/work/session-handoff.v1.sqlite'), { strict: true });

    try {
      const store = successorStore(database, f.workspace, f.root),
        snap = store.readHostStateSnapshot(subject.identity),
        journal = store.readWorkSessionJournal(subject.identity)!,
        configB = withProfileModel(subject.config, 'fixture-model-b');

      const before = agentHostRowSnapshot(database);
      expect(() =>
        store.commitHistoricalCorrectiveSuccessor({
          identity: subject.identity,
          attempt: 1,
          expectedWork: snap.workVersion!,
          expectedLedger: snap.ledgerVersion!,
          expectedJournal: journal.version,
          expectedMaintenanceGeneration: snap.maintenanceGeneration!,
          nativeSessionHandle: entry.handle,
          config: configB,
          targetRuntimeCodeDigest: snap.work!.binding.runtime_code_digest,
          targetSchemaDigest: snap.work!.binding.schema_digest,
          sourceTransition: historicalTransitionProof({
            root: f.root,
            workId: subject.identity.work_id,
            workspaceId: store.workspaceId,
            projectIds: subject.identity.project_ids,
            repositoryId: subject.identity.repository_id,
            bundle: configB.runtime.bundle,
            integrationsDigest: canonicalJsonDigest(configB.integrations),
            baselineConfigDigest: snap.work!.binding.config_digest,
            targetConfigDigest: runtimeConfigDigest(configB),
            baselineYaml: f.oldYaml,
          }),
        }),
      ).toThrow(entry.pattern);
      expect(agentHostRowSnapshot(database)).toEqual(before);
    } finally {
      database.close();
    }
  }
  // Validator-FAIL generation-0 (seeded base journal, no failed tester frontier).

  const subject = historicalFixture('settled_writer_failed_validators');
  subject.f.put('agent-runtime.config.v1.yaml', subject.f.oldYaml);

  const configA = loadRuntimeConfig(subject.f.root),
    database = new Database(path.join(subject.f.root, '.agent/work/session-handoff.v1.sqlite'), { strict: true });

  try {
    const store = successorStore(database, subject.f.workspace, subject.f.root),
      snap = store.readHostStateSnapshot(subject.request.identity),
      journal = store.readWorkSessionJournal(subject.request.identity)!,
      configB = withProfileModel(configA, 'fixture-model-b');

    const before = agentHostRowSnapshot(database);
    expect(() =>
      store.commitHistoricalCorrectiveSuccessor({
        identity: subject.request.identity,
        attempt: 1,
        expectedWork: snap.workVersion!,
        expectedLedger: snap.ledgerVersion!,
        expectedJournal: journal.version,
        expectedMaintenanceGeneration: snap.maintenanceGeneration!,
        nativeSessionHandle: 'fixture-thread',
        config: configB,
        targetRuntimeCodeDigest: snap.work!.binding.runtime_code_digest,
        targetSchemaDigest: snap.work!.binding.schema_digest,
        sourceTransition: historicalTransitionProof({
          root: subject.f.root,
          workId: subject.request.identity.work_id,
          workspaceId: store.workspaceId,
          projectIds: subject.request.identity.project_ids,
          repositoryId: subject.request.identity.repository_id,
          bundle: configB.runtime.bundle,
          integrationsDigest: canonicalJsonDigest(configB.integrations),
          baselineConfigDigest: snap.work!.binding.config_digest,
          targetConfigDigest: runtimeConfigDigest(configB),
          baselineYaml: subject.f.oldYaml,
        }),
      }),
    ).toThrow(/no supported release route/);
    expect(agentHostRowSnapshot(database)).toEqual(before);
  } finally {
    database.close();
  }
  // S-F partly issued: a settled write generation whose current journal item
  // was issued but never observed remains fenced at the successor transaction.

  const partly = correctiveSettledFixture('write'),
    partlyDb = new Database(path.join(partly.f.root, '.agent/work/session-handoff.v1.sqlite'), { strict: true });

  try {
    const partlyJournalRow = querySqliteRow<{ payload: string; digest: string }>(
      partlyDb,
      'SELECT payload,digest FROM agent_host_mastra_session_ledger WHERE work_id=? AND attempt=1',
      'session ledger journal row',
      partly.identity.work_id,
    );

    const partlyJournal = mutableSessionJournal(partlyJournalRow.payload);
    partlyJournal.items = partlyJournal.items.map((item, index) =>
      index === 0 ? { ...item, observation: null } : item,
    );
    partlyDb
      .query('UPDATE agent_host_mastra_session_ledger SET payload=?,digest=? WHERE work_id=? AND attempt=1')
      .run(canonicalJson(partlyJournal), canonicalJsonDigest(partlyJournal), partly.identity.work_id);

    const partlyStore = successorStore(partlyDb, partly.f.workspace, partly.f.root),
      partlySnap = partlyStore.readHostStateSnapshot(partly.identity),
      partlyJournalSnap = partlyStore.readWorkSessionJournal(partly.identity)!,
      partlyConfigB = withProfileModel(partly.config, 'fixture-model-b');

    const partlyBefore = agentHostRowSnapshot(partlyDb);
    expect(() =>
      partlyStore.commitHistoricalCorrectiveSuccessor({
        identity: partly.identity,
        attempt: 1,
        expectedWork: partlySnap.workVersion!,
        expectedLedger: partlySnap.ledgerVersion!,
        expectedJournal: partlyJournalSnap.version,
        expectedMaintenanceGeneration: partlySnap.maintenanceGeneration!,
        nativeSessionHandle: 'fixture-thread',
        config: partlyConfigB,
        targetRuntimeCodeDigest: partlySnap.work!.binding.runtime_code_digest,
        targetSchemaDigest: partlySnap.work!.binding.schema_digest,
        sourceTransition: historicalTransitionProof({
          root: partly.f.root,
          workId: partly.identity.work_id,
          workspaceId: partlyStore.workspaceId,
          projectIds: partly.identity.project_ids,
          repositoryId: partly.identity.repository_id,
          bundle: partlyConfigB.runtime.bundle,
          integrationsDigest: canonicalJsonDigest(partlyConfigB.integrations),
          baselineConfigDigest: partlySnap.work!.binding.config_digest,
          targetConfigDigest: runtimeConfigDigest(partlyConfigB),
          baselineYaml: partly.f.oldYaml,
        }),
      }),
    ).toThrow(/unfinished issued effects/);
    expect(agentHostRowSnapshot(partlyDb)).toEqual(partlyBefore);
    // A store constructed without the trusted verifier cannot commit at all.

    const bareStore = new HostStateStore(
      partlyDb,
      partly.f.workspace,
      undefined,
      undefined,
      undefined,
      undefined,
      partly.f.root,
    );

    expect(() =>
      bareStore.commitHistoricalCorrectiveSuccessor({
        identity: partly.identity,
        attempt: 1,
        expectedWork: partlySnap.workVersion!,
        expectedLedger: partlySnap.ledgerVersion!,
        expectedJournal: partlyJournalSnap.version,
        expectedMaintenanceGeneration: partlySnap.maintenanceGeneration!,
        nativeSessionHandle: 'fixture-thread',
        config: partlyConfigB,
        targetRuntimeCodeDigest: partlySnap.work!.binding.runtime_code_digest,
        targetSchemaDigest: partlySnap.work!.binding.schema_digest,
        sourceTransition: historicalTransitionProof({
          root: partly.f.root,
          workId: partly.identity.work_id,
          workspaceId: partlyStore.workspaceId,
          projectIds: partly.identity.project_ids,
          repositoryId: partly.identity.repository_id,
          bundle: partlyConfigB.runtime.bundle,
          integrationsDigest: canonicalJsonDigest(partlyConfigB.integrations),
          baselineConfigDigest: partlySnap.work!.binding.config_digest,
          targetConfigDigest: runtimeConfigDigest(partlyConfigB),
          baselineYaml: partly.f.oldYaml,
        }),
      }),
    ).toThrow(/trusted historical corrective successor verifier required/);
    expect(agentHostRowSnapshot(partlyDb)).toEqual(partlyBefore);
  } finally {
    partlyDb.close();
  }
}
