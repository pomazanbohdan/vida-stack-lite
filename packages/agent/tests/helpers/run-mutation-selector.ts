import { expect } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { run } from '../../bin/run.ts';
import { acquireStorageReadAdmission } from '../../src/config/storage-read-admission.ts';
import type { CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import { deriveWorkspaceId } from '../../src/index.ts';
import { inspectHostWorkspaceDatabase } from '../../src/host-state.ts';
import { openConfiguredMastraSessionLedger } from '../../src/orchestration/persistent-session-handoff.ts';
import { markInitialSourceTimingPhase } from './initial-source-run-timing-diagnostic.ts';
import { parseJsonUnknown, requireRecord } from './run-entrypoint-test-support.ts';
import {
  createFixture,
  ownedMutationFixture,
  record,
  packageRoot,
  snapshotAuthorityFixture,
} from './run-entrypoint-shared.ts';
import { repositoryRelative, prepareMutationIntake } from './run-entrypoint-mutation-support.ts';

const checkSelector = async (selectorPhase: 'released' | 'staged') => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-run-selected-'));
  const dependenciesLink = path.join(root, 'vida-agent', 'node_modules');
  const fixture = ownedMutationFixture(root, 90_000, path.join(root, 'vida-agent'));
  let completed = false;

  try {
    markInitialSourceTimingPhase('selected.fixture.started');
    const { args, config } = createFixture(root, 'vida-agent');
    markInitialSourceTimingPhase('selected.fixture.ready');
    const admitted = prepareMutationIntake(args, config);
    const generation = `selected-${randomUUID()}`;
    const generationRoot = path.join(root, '.agent', 'cutover', generation);
    mkdirSync(generationRoot, { recursive: true });

    const selectorIntent = {
      schema: 'ActiveRuntimeSelector/v1',
      generation,
      runtime: 'vida-agent',
      bundle_root: 'vida-agent',
      config_path: 'agent-runtime.config.v1.yaml',
      archive_manifest_sha256: 'a'.repeat(64),
      plan_sha256: 'b'.repeat(64),
      payload_manifest_sha256: 'c'.repeat(64),
      state_policy: 'clean_start_no_ticket_transfer',
    };

    const evidence = Object.fromEntries(
      ['parity', 'security', 'assurance', 'rollback', 'dev', 'staged_runtime'].map((kind) => {
        const relativePath = `.agent/cutover/${generation}/${kind}-evidence.json`;
        const bytes = Buffer.from(record({ schema: 'FixtureCutoverEvidence/v1', kind }));
        writeFileSync(path.join(root, ...relativePath.split('/')), bytes);

        return [
          kind,
          {
            actor: 'fixture',
            path: relativePath,
            pointer: `fixture:${kind}`,
            sha256: createHash('sha256').update(bytes).digest('hex'),
            status: 'passed',
          },
        ];
      }),
    );

    const activationDecision = {
      schema: 'VidaCutoverActivationDecision/v1',
      actor: 'fixture',
      cutover_id: generation,
      evidence,
      outcome: 'approved',
      payload_manifest_sha256: selectorIntent.payload_manifest_sha256,
      plan_sha256: selectorIntent.plan_sha256,
      pointer: 'fixture:activation',
      selector_intent_sha256: createHash('sha256').update(record(selectorIntent)).digest('hex'),
    };

    const activationDecisionSha256 = createHash('sha256').update(record(activationDecision)).digest('hex');
    const selector = { ...selectorIntent, activation_decision_sha256: activationDecisionSha256 };
    const selectorSha256 = createHash('sha256').update(record(selector)).digest('hex');

    const selectorCommit = {
      schema: 'VidaPreparedSelectorCommit/v1',
      cutover_id: generation,
      plan_sha256: selector.plan_sha256,
      activation_decision_sha256: selector.activation_decision_sha256,
      selector_sha256: selectorSha256,
    };

    const journal = {
      schema: 'VidaPreparedInstallJournal/v1',
      cutover_id: generation,
      plan_sha256: selector.plan_sha256,
      archive_manifest_sha256: selector.archive_manifest_sha256,
      payload_manifest_sha256: selector.payload_manifest_sha256,
      state_policy: selector.state_policy,
      status: 'installing',
    };

    const ready = {
      schema: 'VidaPreparedInstallReady/v1',
      cutover_id: generation,
      plan_sha256: selector.plan_sha256,
      state_policy: selector.state_policy,
      status: 'ready_for_selector',
    };

    const releasedLock = {
      schema: 'VidaCutoverMaintenanceLock/v1',
      cutover_id: generation,
      operator: 'test',
      attestation: 'old_runtime_quiesced',
      plan_sha256: selector.plan_sha256,
      archive_manifest_sha256: selector.archive_manifest_sha256,
      payload_manifest_sha256: selector.payload_manifest_sha256,
      expected_file_count: 0,
      archive_manifest: { manifest_sha256: selector.archive_manifest_sha256 },
      plan: { schema: 'VidaPreparedInstallPlan/v1', plan_sha256: selector.plan_sha256 },
      state_policy: selector.state_policy,
      activation_decision_path: `.agent/cutover/${generation}/activation-decision.v1.json`,
      activation_decision_sha256: selector.activation_decision_sha256,
    };

    const release = {
      schema: 'VidaCutoverMaintenanceRelease/v1',
      cutover_id: generation,
      operator: 'test',
      lock_sha256: createHash('sha256').update(record(releasedLock)).digest('hex'),
      status: 'released_by_explicit_operator_action',
    };

    // Producer: the journal/ready/releasedLock/release literals and the per-record override literals are
    // JSON-representable values serialized into the generation directory via record() below.
    const records: readonly (readonly [
      string,
      Record<string, CanonicalJsonValue>,
      Record<string, CanonicalJsonValue>,
    ])[] = [
      ['prepared-install.json', journal, { plan_sha256: 'd'.repeat(64) }],
      ['install-ready.json', ready, { status: 'not-ready' }],
      ['maintenance-lock.released.v1.json', releasedLock, { cutover_id: 'other-generation' }],
      ['maintenance-release.v1.json', release, { lock_sha256: 'd'.repeat(64) }],
    ];

    writeFileSync(path.join(root, '.agent', 'active-runtime-selector.v1.json'), record(selector));

    for (const [name, value] of records) writeFileSync(path.join(generationRoot, name), record(value));
    writeFileSync(path.join(generationRoot, 'activation-decision.v1.json'), record(activationDecision));
    writeFileSync(path.join(generationRoot, 'selector-commit.json'), record(selectorCommit));
    writeFileSync(
      path.join(generationRoot, 'cutoff-witness.json'),
      record({
        schema: 'VidaNewWorkCutoffWitness/v1',
        generation,
        selector_sha256: selectorSha256,
        first_admitted_work_attempt: null,
      }),
    );
    const databasePath = path.join(root, config.control.work_root, 'session-handoff.v1.sqlite');
    const bundlePath = path.join(root, 'vida-agent');
    const retainedBundlePath = path.join(root, '.vida-agent-fixture-original');

    const withPackageIdentity = async <T>(action: () => T | Promise<T>): Promise<T> => {
      renameSync(bundlePath, retainedBundlePath);
      let bundleRestored = false;

      try {
        symlinkSync(packageRoot, bundlePath, process.platform === 'win32' ? 'junction' : 'dir');

        return await action();
      } finally {
        const currentBundle = lstatSync(bundlePath, { throwIfNoEntry: false });

        if (currentBundle?.isSymbolicLink()) unlinkSync(bundlePath);

        if (!existsSync(bundlePath)) renameSync(retainedBundlePath, bundlePath);
        bundleRestored =
          existsSync(bundlePath) && !lstatSync(bundlePath).isSymbolicLink() && !existsSync(retainedBundlePath);
        expect(bundleRestored).toBe(true);
      }
    };

    const runWithPackageIdentity = async (expected: { code: string; message: string }, runArgs = admitted.args) =>
      withPackageIdentity(async () => {
        await Promise.resolve(expect(run(runArgs)).rejects.toMatchObject(expected));
      });

    const initializeHostDatabase = () => {
      markInitialSourceTimingPhase('selected.database.started');
      openConfiguredMastraSessionLedger(root).close();
      markInitialSourceTimingPhase('selected.database.ready');
    };

    markInitialSourceTimingPhase('selected.authority.ready');

    if (selectorPhase === 'released') {
      const invalidDecision = {
        ...activationDecision,
        evidence: { ...evidence, parity: { ...evidence.parity, unexpected: 'reject-extra-field' } },
      };

      const invalidDecisionSha256 = createHash('sha256').update(record(invalidDecision)).digest('hex');
      const invalidSelector = { ...selector, activation_decision_sha256: invalidDecisionSha256 };
      const invalidSelectorSha256 = createHash('sha256').update(record(invalidSelector)).digest('hex');

      const invalidCommit = {
        ...selectorCommit,
        activation_decision_sha256: invalidDecisionSha256,
        selector_sha256: invalidSelectorSha256,
      };

      const invalidEvidenceSelectorPath = path.join(root, '.agent', 'active-runtime-selector.v1.json');
      const invalidEvidenceDecisionPath = path.join(generationRoot, 'activation-decision.v1.json');
      const invalidEvidenceCommitPath = path.join(generationRoot, 'selector-commit.json');
      writeFileSync(invalidEvidenceSelectorPath, record(invalidSelector));
      writeFileSync(invalidEvidenceDecisionPath, record(invalidDecision));
      writeFileSync(invalidEvidenceCommitPath, record(invalidCommit));
      const beforeInvalidEvidenceRun = snapshotAuthorityFixture(path.join(root, '.agent'));
      expect(existsSync(databasePath)).toBe(false);
      await runWithPackageIdentity({
        code: 'GAP-VIDA-RUN-SELECTOR-001',
        message: 'Prepared cutover decision or selector commit is invalid.',
      });
      expect(snapshotAuthorityFixture(path.join(root, '.agent'))).toEqual(beforeInvalidEvidenceRun);
      expect(existsSync(databasePath)).toBe(false);

      writeFileSync(invalidEvidenceSelectorPath, record(selector));
      writeFileSync(invalidEvidenceDecisionPath, record(activationDecision));
      writeFileSync(invalidEvidenceCommitPath, record(selectorCommit));
      const maintenanceLockPath = path.join(generationRoot, 'maintenance-lock.v1.json');
      writeFileSync(maintenanceLockPath, record({ schema: 'VidaCutoverMaintenanceLock/v1' }));
      const beforeValidEvidenceRun = snapshotAuthorityFixture(path.join(root, '.agent'));
      await runWithPackageIdentity({
        code: 'GAP-VIDA-RUN-SELECTOR-001',
        message: 'Cutover maintenance is still active.',
      });
      expect(snapshotAuthorityFixture(path.join(root, '.agent'))).toEqual(beforeValidEvidenceRun);
      expect(existsSync(databasePath)).toBe(false);
      unlinkSync(maintenanceLockPath);

      initializeHostDatabase();

      const inspectWorkId = `inspect-absent-${randomUUID()}`;

      const inspectArgs = admitted.args.map((value, index) =>
        admitted.args[index - 1] === '--work-id' ? inspectWorkId : value,
      );

      const selectorPath = path.join(root, '.agent', 'active-runtime-selector.v1.json');
      const cutoffPath = path.join(generationRoot, 'cutoff-witness.json');
      const selectorBytes = readFileSync(selectorPath);
      const cutoffBytes = readFileSync(cutoffPath);
      markInitialSourceTimingPhase('selected.child.started');
      const inspected = fixture.invokeInspection([...inspectArgs, '--inspect', 'true']);
      markInitialSourceTimingPhase('selected.child.complete');
      expect(inspected).toMatchObject({ schema: 'VidaLocalSessionInspection/v1', status: 'inspected' });
      expect(inspected.diagnosis).toMatchObject({ reason: 'session_absent' });
      expect(readFileSync(selectorPath).equals(selectorBytes)).toBe(true);
      expect(readFileSync(cutoffPath).equals(cutoffBytes)).toBe(true);
      expect(
        inspectHostWorkspaceDatabase(
          root,
          repositoryRelative(root, databasePath),
          deriveWorkspaceId(config.repository.repository_id, root),
        ).admission_attempts,
      ).toEqual([]);
      const databaseRelativePath = repositoryRelative(root, databasePath);
      const workspaceId = deriveWorkspaceId(config.repository.repository_id, root);

      const expectReadOnlyRefusal = async (expected: { code: string; message: string }) => {
        const beforeAuthority = snapshotAuthorityFixture(path.join(root, '.agent'));
        const beforeDatabase = inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId);
        expect(beforeDatabase.admission_attempts).toEqual([]);
        await Promise.resolve(expect(run([...inspectArgs, '--inspect', 'true'])).rejects.toMatchObject(expected));
        expect(snapshotAuthorityFixture(path.join(root, '.agent'))).toEqual(beforeAuthority);
        expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId)).toEqual(beforeDatabase);
      };

      await withPackageIdentity(async () => {
        const preparedInstallPath = path.join(generationRoot, 'prepared-install.json');
        const preparedInstallBytes = readFileSync(preparedInstallPath);
        const activationDecisionPath = path.join(generationRoot, 'activation-decision.v1.json');
        const activationDecisionBytes = readFileSync(activationDecisionPath);
        const selectorCommitPath = path.join(generationRoot, 'selector-commit.json');
        const selectorCommitBytes = readFileSync(selectorCommitPath);
        const releasedLockPath = path.join(generationRoot, 'maintenance-lock.released.v1.json');
        const releasedLockBytes = readFileSync(releasedLockPath);
        const maintenanceReleasePath = path.join(generationRoot, 'maintenance-release.v1.json');
        const maintenanceReleaseBytes = readFileSync(maintenanceReleasePath);

        try {
          writeFileSync(selectorPath, record({ ...selector, state_policy: 'forward_only_preserve_work' }));
          await expectReadOnlyRefusal({
            code: 'GAP-VIDA-RUN-SELECTOR-001',
            message: 'Prepared selector is incomplete.',
          });
          writeFileSync(selectorPath, selectorBytes);

          const incompleteJournal = { ...journal, status: 'not-installing' };
          writeFileSync(preparedInstallPath, record(incompleteJournal));
          await expectReadOnlyRefusal({
            code: 'GAP-VIDA-RUN-SELECTOR-001',
            message: 'Prepared cutover journal is incomplete.',
          });
          writeFileSync(preparedInstallPath, preparedInstallBytes);

          writeFileSync(selectorPath, record(invalidSelector));
          writeFileSync(activationDecisionPath, record(invalidDecision));
          writeFileSync(selectorCommitPath, record(invalidCommit));
          await expectReadOnlyRefusal({
            code: 'GAP-VIDA-RUN-SELECTOR-001',
            message: 'Prepared cutover decision or selector commit is invalid.',
          });

          const invalidDecisionWithExtraField = { ...activationDecision, unexpected: 'reject-extra-field' };

          const invalidDecisionWithExtraFieldSha256 = createHash('sha256')
            .update(record(invalidDecisionWithExtraField))
            .digest('hex');

          const selectorForInvalidDecision = {
            ...selector,
            activation_decision_sha256: invalidDecisionWithExtraFieldSha256,
          };

          const selectorForInvalidDecisionSha256 = createHash('sha256')
            .update(record(selectorForInvalidDecision))
            .digest('hex');

          const commitForInvalidDecision = {
            ...selectorCommit,
            activation_decision_sha256: invalidDecisionWithExtraFieldSha256,
            selector_sha256: selectorForInvalidDecisionSha256,
          };

          const releasedLockForInvalidDecision = {
            ...releasedLock,
            activation_decision_sha256: invalidDecisionWithExtraFieldSha256,
          };

          const maintenanceReleaseForInvalidDecisionLock = {
            ...release,
            lock_sha256: createHash('sha256').update(record(releasedLockForInvalidDecision)).digest('hex'),
          };

          writeFileSync(selectorPath, record(selectorForInvalidDecision));
          writeFileSync(activationDecisionPath, record(invalidDecisionWithExtraField));
          writeFileSync(selectorCommitPath, record(commitForInvalidDecision));
          writeFileSync(releasedLockPath, record(releasedLockForInvalidDecision));
          writeFileSync(maintenanceReleasePath, record(maintenanceReleaseForInvalidDecisionLock));
          await expectReadOnlyRefusal({
            code: 'GAP-VIDA-RUN-SELECTOR-001',
            message: 'Prepared cutover decision or selector commit is invalid.',
          });
        } finally {
          writeFileSync(selectorPath, selectorBytes);
          writeFileSync(preparedInstallPath, preparedInstallBytes);
          writeFileSync(activationDecisionPath, activationDecisionBytes);
          writeFileSync(selectorCommitPath, selectorCommitBytes);
          writeFileSync(releasedLockPath, releasedLockBytes);
          writeFileSync(maintenanceReleasePath, maintenanceReleaseBytes);
        }

        expect(readFileSync(selectorPath).equals(selectorBytes)).toBe(true);
        expect(readFileSync(preparedInstallPath).equals(preparedInstallBytes)).toBe(true);
        expect(readFileSync(activationDecisionPath).equals(activationDecisionBytes)).toBe(true);
        expect(readFileSync(selectorCommitPath).equals(selectorCommitBytes)).toBe(true);
        expect(readFileSync(releasedLockPath).equals(releasedLockBytes)).toBe(true);
        expect(readFileSync(maintenanceReleasePath).equals(maintenanceReleaseBytes)).toBe(true);

        const forwardIntentPath = path.join(generationRoot, 'forward-intent.v1.json');
        expect(existsSync(forwardIntentPath)).toBe(false);
        const beforeForwardAuthority = snapshotAuthorityFixture(path.join(root, '.agent'));

        try {
          writeFileSync(forwardIntentPath, record({ schema: 'WrongForwardUpdateIntent/v1' }));
          writeFileSync(selectorPath, record({ ...selector, state_policy: 'clean_start_no_ticket_transfer' }));
          await expectReadOnlyRefusal({
            code: 'GAP-VIDA-RUN-SELECTOR-001',
            message: 'Forward selector is incomplete.',
          });
          writeFileSync(selectorPath, record({ ...selector, state_policy: 'forward_only_preserve_work' }));
          await expectReadOnlyRefusal({
            code: 'GAP-VIDA-RUN-SELECTOR-001',
            message: 'Cutover authority has an invalid shape or encoding.',
          });
        } finally {
          writeFileSync(selectorPath, selectorBytes);
          rmSync(forwardIntentPath, { force: true });
        }

        expect(existsSync(forwardIntentPath)).toBe(false);
        expect(snapshotAuthorityFixture(path.join(root, '.agent'))).toEqual(beforeForwardAuthority);

        const repairRecords = [
          ['repair-plan.v1.json', 'VidaActiveLauncherRepairPlan/v1'],
          ['repair-authorization.v1.json', 'VidaActiveLauncherRepairAuthorization/v1'],
          ['repair-decision.v1.json', 'VidaActiveLauncherRepairDecision/v1'],
          ['repair-selector-commit.v1.json', 'VidaActiveLauncherRepairSelectorCommit/v1'],
        ] as const;

        const repairPaths = repairRecords.map(([name]) => path.join(generationRoot, name));
        expect(repairPaths.every((file) => !existsSync(file))).toBe(true);
        const beforeRepairAuthority = snapshotAuthorityFixture(path.join(root, '.agent'));

        try {
          for (const [name, schema] of repairRecords)
            writeFileSync(path.join(generationRoot, name), record({ schema }));

          const incompleteRepairSelector = Object.fromEntries(
            Object.entries(selector).filter(
              ([key]) =>
                key !== 'payload_manifest_sha256' && key !== 'state_policy' && key !== 'activation_decision_sha256',
            ),
          );

          writeFileSync(selectorPath, record(incompleteRepairSelector));
          await expectReadOnlyRefusal({
            code: 'GAP-VIDA-RUN-SELECTOR-001',
            message: 'Repair selector is incomplete.',
          });
          writeFileSync(selectorPath, selectorBytes);
          await expectReadOnlyRefusal({
            code: 'GAP-VIDA-RUN-SELECTOR-001',
            message: 'Repair authority is invalid.',
          });
        } finally {
          writeFileSync(selectorPath, selectorBytes);

          for (const file of repairPaths) rmSync(file, { force: true });
        }

        expect(repairPaths.every((file) => !existsSync(file))).toBe(true);
        expect(snapshotAuthorityFixture(path.join(root, '.agent'))).toEqual(beforeRepairAuthority);
      });
      expect(fixture.invoke(admitted.admissionArgs, 0).runtime_selector_observed).toBe(true);
    }

    if (selectorPhase === 'released') {
      for (const [name, value, changed] of records) {
        const file = path.join(generationRoot, name);
        writeFileSync(file, record({ ...value, ...changed }));
        expect(fixture.invoke(admitted.args, 1)).toMatchObject({
          code: 'GAP-VIDA-RUN-SELECTOR-001',
          message:
            'The active runtime selector or cutover journal is invalid. Next action: inspect the exact work and check its issued contract before retrying.',
        });
        writeFileSync(file, record(value));
      }

      const retainedPath = path.join(generationRoot, 'maintenance-lock.released.v1.json');
      const releasePath = path.join(generationRoot, 'maintenance-release.v1.json');

      const lockFieldChanges: readonly (readonly [string, string])[] = [
        ['cutover_id', 'other-generation'],
        ['plan_sha256', 'd'.repeat(64)],
        ['archive_manifest_sha256', 'd'.repeat(64)],
        ['payload_manifest_sha256', 'd'.repeat(64)],
      ];

      for (const [field, value] of lockFieldChanges) {
        const changedLock = { ...releasedLock, [field]: value };
        writeFileSync(retainedPath, record(changedLock));
        writeFileSync(
          releasePath,
          record({ ...release, lock_sha256: createHash('sha256').update(record(changedLock)).digest('hex') }),
        );
        expect(fixture.invoke(admitted.args, 1)).toMatchObject({
          code: 'GAP-VIDA-RUN-SELECTOR-001',
          message:
            'The active runtime selector or cutover journal is invalid. Next action: inspect the exact work and check its issued contract before retrying.',
        });
        writeFileSync(retainedPath, record(releasedLock));
        writeFileSync(releasePath, record(release));
      }

      for (const changed of [{ cutover_id: 'other-generation' }, { status: 'not-released' }]) {
        writeFileSync(releasePath, record({ ...release, ...changed }));
        expect(fixture.invoke(admitted.args, 1)).toMatchObject({
          code: 'GAP-VIDA-RUN-SELECTOR-001',
          message:
            'The active runtime selector or cutover journal is invalid. Next action: inspect the exact work and check its issued contract before retrying.',
        });
        writeFileSync(releasePath, record(release));
      }

      const cutoffPath = path.join(generationRoot, 'cutoff-witness.json');
      const witness = requireRecord(parseJsonUnknown(readFileSync(cutoffPath, 'utf8')), 'cutoff witness');
      unlinkSync(cutoffPath);
      expect(fixture.invoke(admitted.args, 1)).toMatchObject({
        code: 'GAP-VIDA-RUN-CUTOFF-001',
        message:
          'The new-work cutoff witness could not be recorded. Next action: inspect the exact work and check its issued contract before retrying.',
      });

      for (const changed of [
        { generation: 'other-generation' },
        { selector_sha256: 'd'.repeat(64) },
        { first_admitted_work_attempt: '' },
        { first_admitted_work_attempt: 0 },
      ]) {
        writeFileSync(cutoffPath, record({ ...witness, ...changed }));
        expect(fixture.invoke(admitted.args, 1)).toMatchObject({
          code: 'GAP-VIDA-RUN-CUTOFF-001',
          message:
            'The new-work cutoff witness could not be recorded. Next action: inspect the exact work and check its issued contract before retrying.',
        });
      }

      writeFileSync(cutoffPath, record(witness));
      const cutoffLock = path.join(generationRoot, 'cutoff-witness.lock');
      writeFileSync(cutoffLock, 'held');
      expect(fixture.invoke(admitted.args, 1)).toMatchObject({
        code: 'GAP-VIDA-RUN-CUTOFF-001',
        message:
          'The new-work cutoff witness could not be recorded. Next action: inspect the exact work and check its issued contract before retrying.',
      });
      unlinkSync(cutoffLock);
    }

    writeFileSync(
      path.join(root, '.agent', 'active-runtime-selector.v1.json'),
      record({
        ...selector,
        plan_sha256: 'd'.repeat(64),
      }),
    );
    expect(fixture.invoke(admitted.args, 1)).toMatchObject({
      code: 'GAP-VIDA-RUN-SELECTOR-001',
      message:
        'The active runtime selector or cutover journal is invalid. Next action: inspect the exact work and check its issued contract before retrying.',
    });

    if (selectorPhase === 'staged') {
      const stagedGeneration = `staged-${randomUUID()}`;
      const stagedRoot = path.join(root, '.agent', 'cutover', stagedGeneration);
      mkdirSync(stagedRoot);

      const stagedSelector = Object.fromEntries(
        Object.entries({ ...selector, generation: stagedGeneration }).filter(
          ([key]) =>
            key !== 'payload_manifest_sha256' && key !== 'state_policy' && key !== 'activation_decision_sha256',
        ),
      );

      const stagedJournal = {
        schema: 'VidaCutoverStageJournal/v1',
        cutover_id: stagedGeneration,
        plan_sha256: stagedSelector.plan_sha256,
        archive_manifest_sha256: stagedSelector.archive_manifest_sha256,
        selector_sha256: createHash('sha256').update(record(stagedSelector)).digest('hex'),
        status: 'staged',
      };

      const stagedLock = Object.fromEntries(
        Object.entries({ ...releasedLock, cutover_id: stagedGeneration }).filter(
          ([key]) => key !== 'payload_manifest_sha256',
        ),
      );

      const stagedReceipt = {
        ...release,
        cutover_id: stagedGeneration,
        lock_sha256: createHash('sha256').update(record(stagedLock)).digest('hex'),
      };

      const stagedJournalPath = path.join(stagedRoot, 'journal.json');
      const stagedLockPath = path.join(stagedRoot, 'maintenance-lock.released.v1.json');
      const stagedReleasePath = path.join(stagedRoot, 'maintenance-release.v1.json');
      writeFileSync(path.join(root, '.agent', 'active-runtime-selector.v1.json'), record(stagedSelector));
      writeFileSync(stagedJournalPath, record(stagedJournal));
      writeFileSync(stagedLockPath, record(stagedLock));
      writeFileSync(stagedReleasePath, record(stagedReceipt));
      writeFileSync(
        path.join(stagedRoot, 'cutoff-witness.json'),
        record({
          schema: 'VidaNewWorkCutoffWitness/v1',
          generation: stagedGeneration,
          selector_sha256: stagedJournal.selector_sha256,
          first_admitted_work_attempt: null,
        }),
      );

      const stagedArgs = args.map((value, index) =>
        args[index - 1] === '--work-id' ? `mutation-run-${randomUUID()}` : value,
      );

      const stagedAdmitted = prepareMutationIntake(stagedArgs, config);
      initializeHostDatabase();
      const inspectWorkId = `inspect-staged-${randomUUID()}`;

      const inspectArgs = stagedAdmitted.args.map((value, index) =>
        stagedAdmitted.args[index - 1] === '--work-id' ? inspectWorkId : value,
      );

      const selectorPath = path.join(root, '.agent', 'active-runtime-selector.v1.json');
      const cutoffPath = path.join(stagedRoot, 'cutoff-witness.json');
      const selectorBytes = readFileSync(selectorPath);
      const cutoffBytes = readFileSync(cutoffPath);
      const databaseRelativePath = repositoryRelative(root, databasePath);
      const workspaceId = deriveWorkspaceId(config.repository.repository_id, root);
      acquireStorageReadAdmission(root, workspaceId, databaseRelativePath).close();
      const beforeDatabaseInspection = inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId);
      expect(beforeDatabaseInspection.admission_attempts).toEqual([]);

      const inspected = requireRecord(
        await withPackageIdentity(() => run([...inspectArgs, '--inspect', 'true'])),
        'staged selector public inspection',
      );

      expect(inspected).toMatchObject({ schema: 'VidaLocalSessionInspection/v1', status: 'inspected' });
      expect(inspected.diagnosis).toMatchObject({ reason: 'session_absent' });
      expect(readFileSync(selectorPath).equals(selectorBytes)).toBe(true);
      expect(readFileSync(cutoffPath).equals(cutoffBytes)).toBe(true);
      const afterDatabaseInspection = inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId);
      expect(afterDatabaseInspection).toEqual(beforeDatabaseInspection);
      expect(afterDatabaseInspection.admission_attempts).toEqual([]);
      const stagedJournalBytes = readFileSync(stagedJournalPath);
      const stagedLockBytes = readFileSync(stagedLockPath);
      const stagedReleaseBytes = readFileSync(stagedReleasePath);
      const beforeIncompleteStagedJournal = snapshotAuthorityFixture(path.join(root, '.agent'));

      try {
        writeFileSync(stagedJournalPath, record({ ...stagedJournal, status: 'not-staged' }));
        await runWithPackageIdentity(
          {
            code: 'GAP-VIDA-RUN-SELECTOR-001',
            message: 'Cutover journal is incomplete.',
          },
          [...inspectArgs, '--inspect', 'true'],
        );
      } finally {
        writeFileSync(stagedJournalPath, stagedJournalBytes);
      }

      expect(snapshotAuthorityFixture(path.join(root, '.agent'))).toEqual(beforeIncompleteStagedJournal);
      expect(readFileSync(stagedJournalPath).equals(stagedJournalBytes)).toBe(true);
      expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId)).toEqual(afterDatabaseInspection);
      const inconsistentLock = { ...stagedLock, payload_manifest_sha256: 'd'.repeat(64) };

      const inconsistentReceipt = {
        ...stagedReceipt,
        lock_sha256: createHash('sha256').update(record(inconsistentLock)).digest('hex'),
      };

      try {
        writeFileSync(stagedLockPath, record(inconsistentLock));
        writeFileSync(stagedReleasePath, record(inconsistentReceipt));
        await runWithPackageIdentity(
          {
            code: 'GAP-VIDA-RUN-SELECTOR-001',
            message: 'Cutover maintenance release proof is invalid.',
          },
          [...inspectArgs, '--inspect', 'true'],
        );
      } finally {
        writeFileSync(stagedLockPath, stagedLockBytes);
        writeFileSync(stagedReleasePath, stagedReleaseBytes);
      }

      expect(readFileSync(selectorPath).equals(selectorBytes)).toBe(true);
      expect(readFileSync(stagedJournalPath).equals(stagedJournalBytes)).toBe(true);
      expect(readFileSync(stagedLockPath).equals(stagedLockBytes)).toBe(true);
      expect(readFileSync(stagedReleasePath).equals(stagedReleaseBytes)).toBe(true);
      expect(readFileSync(cutoffPath).equals(cutoffBytes)).toBe(true);
      expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId)).toEqual(afterDatabaseInspection);
      const cutoverRoot = path.join(root, '.agent', 'cutover');
      const retainedCutoverRoot = path.join(root, `.fixture-cutover-retained-${randomUUID()}`);
      const retainedSelectorPath = path.join(root, `.fixture-selector-retained-${randomUUID()}`);
      const cutoverBeforeInspection = snapshotAuthorityFixture(cutoverRoot);
      let cutoverMoved = false;
      let selectorMoved = false;
      let emptyCutoverCreated = false;

      try {
        renameSync(cutoverRoot, retainedCutoverRoot);
        cutoverMoved = true;
        renameSync(selectorPath, retainedSelectorPath);
        selectorMoved = true;
        mkdirSync(cutoverRoot);
        emptyCutoverCreated = true;
        expect(readdirSync(cutoverRoot)).toEqual([]);
        expect(existsSync(selectorPath)).toBe(false);

        const inspectedWithoutSelector = requireRecord(
          await withPackageIdentity(() => run([...inspectArgs, '--inspect', 'true'])),
          'empty cutover public inspection',
        );

        expect(inspectedWithoutSelector).toMatchObject({
          schema: 'VidaLocalSessionInspection/v1',
          status: 'inspected',
        });
        expect(inspectedWithoutSelector.diagnosis).toMatchObject({ reason: 'session_absent' });
        expect(readdirSync(cutoverRoot)).toEqual([]);
        expect(existsSync(selectorPath)).toBe(false);
        expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId)).toEqual(afterDatabaseInspection);
      } finally {
        if (emptyCutoverCreated) rmSync(cutoverRoot, { recursive: true, force: true });

        if (cutoverMoved) renameSync(retainedCutoverRoot, cutoverRoot);

        if (selectorMoved) renameSync(retainedSelectorPath, selectorPath);
      }

      expect(snapshotAuthorityFixture(cutoverRoot)).toEqual(cutoverBeforeInspection);
      expect(readFileSync(selectorPath).equals(selectorBytes)).toBe(true);
      const invalidBindingBytes = Buffer.from(record({ ...stagedSelector, runtime: 'foreign-runtime' }));
      writeFileSync(selectorPath, invalidBindingBytes);

      try {
        const beforeInvalidBindingInspection = snapshotAuthorityFixture(path.join(root, '.agent'));
        await runWithPackageIdentity(
          {
            code: 'GAP-VIDA-RUN-SELECTOR-001',
            message: 'Active selector does not bind this installed bundle.',
          },
          [...inspectArgs, '--inspect', 'true'],
        );
        expect(snapshotAuthorityFixture(path.join(root, '.agent'))).toEqual(beforeInvalidBindingInspection);
        expect(readFileSync(selectorPath).equals(invalidBindingBytes)).toBe(true);
        expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId)).toEqual(afterDatabaseInspection);
        expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId).admission_attempts).toEqual([]);
      } finally {
        writeFileSync(selectorPath, selectorBytes);
      }

      expect(readFileSync(selectorPath).equals(selectorBytes)).toBe(true);
      const forwardIntentPath = path.join(stagedRoot, 'forward-intent.v1.json');
      expect(existsSync(forwardIntentPath)).toBe(false);
      const beforeForwardMarker = snapshotAuthorityFixture(path.join(root, '.agent'));
      let forwardMarkerOwned = false;

      try {
        forwardMarkerOwned = true;
        writeFileSync(forwardIntentPath, record({ schema: 'VidaForwardUpdateMaintenance/v1' }));
        const beforeForwardInspection = snapshotAuthorityFixture(path.join(root, '.agent'));
        await runWithPackageIdentity(
          {
            code: 'GAP-VIDA-RUN-SELECTOR-001',
            message: 'Forward selector is incomplete.',
          },
          [...inspectArgs, '--inspect', 'true'],
        );
        expect(snapshotAuthorityFixture(path.join(root, '.agent'))).toEqual(beforeForwardInspection);
        expect(readFileSync(selectorPath).equals(selectorBytes)).toBe(true);
        expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId)).toEqual(afterDatabaseInspection);
        expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId).admission_attempts).toEqual([]);
      } finally {
        if (forwardMarkerOwned) rmSync(forwardIntentPath, { force: true });
      }

      expect(existsSync(forwardIntentPath)).toBe(false);
      expect(snapshotAuthorityFixture(path.join(root, '.agent'))).toEqual(beforeForwardMarker);
      expect(fixture.invoke(stagedAdmitted.admissionArgs, 0).runtime_selector_observed).toBe(true);

      for (const changed of [
        { cutover_id: 'other-generation' },
        { plan_sha256: 'd'.repeat(64) },
        { archive_manifest_sha256: 'd'.repeat(64) },
        { selector_sha256: 'd'.repeat(64) },
        { status: 'not-staged' },
      ]) {
        writeFileSync(stagedJournalPath, record({ ...stagedJournal, ...changed }));
        expect(fixture.invoke(stagedAdmitted.args, 1)).toMatchObject({
          code: 'GAP-VIDA-RUN-SELECTOR-001',
          message:
            'The active runtime selector or cutover journal is invalid. Next action: inspect the exact work and check its issued contract before retrying.',
        });
      }
    }

    completed = true;
  } finally {
    if (completed && !fixture.hasUnknown()) {
      if (existsSync(dependenciesLink)) unlinkSync(dependenciesLink);
      rmSync(root, { recursive: true, force: true });
    } else
      process.stderr.write(
        `Retained ${fixture.hasUnknown() ? 'uncertain' : 'failed'} public run fixture and dependency link: ${root}\n`,
      );
  }
};

export { checkSelector };
