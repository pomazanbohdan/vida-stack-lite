import assert from 'node:assert/strict';
import { expect } from 'bun:test';
import { type StateVersion } from '../../src/host-state.ts';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { run } from '../../bin/run.ts';
import {
  createFailedFinalCorrectionFixture,
  type FailedFinalCorrectionFixture,
} from './failed-final-correction-fixture.ts';
import {
  parseJsonUnknown,
  parseTestRunPayload,
  requireRecord,
  requireStateVersion,
} from './run-entrypoint-test-support.ts';
import type { CanonicalJsonObject, CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';

const checkDeliveryProposal = async () => {
  let fixture: FailedFinalCorrectionFixture | undefined;
  let completed = false;

  try {
    fixture = await createFailedFinalCorrectionFixture('passing', { noEffectRetry: 'next-writer' });

    const delivery = fixture.journal.state.completed
      .flatMap((wave) => wave.items)
      .find((item) => item.request.stage_id === 'prepare_delivery');

    assert.ok(delivery?.issue_id && delivery.observation);
    expect(delivery.observation).toMatchObject({
      action_id: delivery.request.action_id,
      issue_id: delivery.issue_id,
      status: 'reported_complete',
    });

    const deliveryProposal = requireRecord(
      parseJsonUnknown(delivery.observation.summary),
      'accepted delivery proposal summary',
    );

    expect(deliveryProposal).toMatchObject({
      schema: 'VidaDeliveryProposal/v1',
      destination: 'isolated-fixture',
    });

    const work = fixture.store.readHostStateSnapshot(fixture.identity).work;
    assert.ok(work);
    const noEffectAttempt = work.execution.assignment_attempts.find((attempt) => attempt.status === 'no_effect');
    const writerAttempt = work.execution.assignment_attempts.find((attempt) => attempt.stage_id === 'develop_task');
    assert.ok(noEffectAttempt?.reconciliation && writerAttempt);
    expect(noEffectAttempt.stage_id).not.toBe(writerAttempt.stage_id);
    expect(writerAttempt.status).toBe('completed');
    expect(writerAttempt.previous_attempt_id).toBeNull();
    const sourceScope = fixture.journal.state.source_scope;
    assert.ok(sourceScope);

    const preparation = requireRecord(
      parseJsonUnknown(readFileSync(path.join(fixture.root, fixture.preparationPath), 'utf8')),
      'fixture final assurance preparation',
    );

    if (!isStringValue(preparation.delivery_manifest_path))
      throw new Error('Fixture preparation has no declared delivery manifest path.');
    const deliveryManifestPath = preparation.delivery_manifest_path;
    expect(deliveryManifestPath).toBe(`.agent/work/${fixture.identity.work_id}/delivery.json`);
    expect(sourceScope.entries.some((entry) => entry.path === deliveryManifestPath)).toBe(false);
    writeFileSync(
      path.join(fixture.root, ...deliveryManifestPath.split('/')),
      JSON.stringify({
        schema: 'FinalAssuranceDelivery/v1',
        work_id: fixture.identity.work_id,
        implementation_fingerprint: sourceScope.digest,
        destination: deliveryProposal.destination,
        order: deliveryProposal.order,
        post_deployment_checks: deliveryProposal.post_deployment_checks,
        created_files: deliveryProposal.created,
        modified_files: deliveryProposal.modified,
        repository_only_files: deliveryProposal.do_not_deploy,
      }),
    );
    const projectId = fixture.identity.project_ids[0];
    assert.ok(projectId);

    const runArgs = [
        '--project-root',
        fixture.root,
        '--repository',
        fixture.config.repository.repository_id,
        '--project',
        projectId,
        '--work-path',
        'AGENT.sidecar.md',
        '--work-id',
        fixture.identity.work_id,
        '--attempt',
        '1',
        '--scope-digest',
        work.binding.work_source_revision,
        '--team',
        fixture.producerInput.selection.team,
        '--kind',
        fixture.producerInput.selection.kind,
        '--intent',
        fixture.producerInput.selection.intent,
        '--workflow',
        fixture.producerInput.workflowId,
      ],
      // Producer: the run payload is the CLI's VidaAgentRunResult/v1 JSON contract (parseTestRunPayload below
      // validates its identity members); every member is emitted as a structural JSON value.
      publicRun = async (
        args: string[],
      ): Promise<Record<string, CanonicalJsonValue> & { state_version: StateVersion }> => {
        // SAFETY: the run result is the emitted JSON payload contract, so its members are structural canonical
        // values; the shared requireRecord gate cannot narrow to canonical, so assert at this single producer
        // gate for the spread return below.
        const result = requireRecord(
          await run([...runArgs, ...args]),
          'public final assurance operation result',
        ) as Record<string, CanonicalJsonValue>;

        const typedResult = parseTestRunPayload({
          schema: result.schema,
          status: result.status,
          state_version: result.state_version,
        });

        // SAFETY: state_version is the payload's validated JSON member (requireStateVersion checks its shape);
        // the object it returns is a structural JSON record, so satisfy the canonical index contract of the
        // narrowed return annotation.
        return {
          ...result,
          state_version: requireStateVersion(typedResult.state_version) as StateVersion & CanonicalJsonObject,
        };
      };

    const terminalHost = fixture.store.readHostStateSnapshot(fixture.identity);
    const terminalJournal = fixture.ledger.resume(fixture.identity.work_id, 1);
    assert.ok(terminalJournal);
    expect(terminalJournal.resume_status).toBe('blocked');
    const terminal = await publicRun([]);
    expect(terminal.resume_status).toBe('complete');
    expect(terminal.state_version).toEqual(terminalJournal.version);
    expect(terminal.next_actions).toEqual([]);
    expect(terminal.issued_actions).toEqual([]);

    const validatorRoles = terminalJournal.state.completed
      .flatMap((wave) => wave.items)
      .filter((item) => item.request.stage_id === 'validate_focused')
      .map((item) => item.request.role)
      .sort();

    expect(validatorRoles).toHaveLength(2);
    assert.ok(Array.isArray(terminal.validation_receipt_statuses));

    const validationStatuses = terminal.validation_receipt_statuses.map((receipt) =>
      requireRecord(receipt, 'terminal validation receipt'),
    );

    const observedRoles = validationStatuses.map(({ validator_role }) => {
      assert.ok(isStringValue(validator_role));

      return validator_role;
    });

    expect(observedRoles.sort()).toEqual(validatorRoles);

    for (const receipt of validationStatuses) {
      expect(receipt).toMatchObject({ verdict: 'pass', implementation_fingerprint: sourceScope.digest });
      expect(receipt.receipt_id).toBeTypeOf('string');
    }

    expect(terminal.test_receipt_status).toMatchObject({
      status: 'pass',
      implementation_fingerprint: sourceScope.digest,
      classification: 'caller_report_consistency',
      test_execution_verified: false,
    });
    expect(requireRecord(terminal.test_receipt_status, 'terminal test receipt').receipt_id).toBeTypeOf('string');
    // SAFETY: terminal.delivery_instruction is a member of the emitted JSON payload contract (narrowed above),
    // so its members are structural canonical values; the shared requireRecord gate cannot narrow to canonical,
    // so assert at this single producer gate for the toEqual comparisons below.

    const instruction = requireRecord(terminal.delivery_instruction, 'terminal delivery instruction') as Record<
      string,
      CanonicalJsonValue
    >;

    expect(instruction).toMatchObject({
      implementation_fingerprint: sourceScope.digest,
      destination: deliveryProposal.destination,
      order: deliveryProposal.order,
    });
    expect(fixture.store.readHostStateSnapshot(fixture.identity)).toEqual(terminalHost);
    expect(fixture.ledger.resume(fixture.identity.work_id, 1)).toEqual(terminalJournal);
    const currentSourcePath = path.join(fixture.root, 'AGENT.sidecar.md');
    const currentSourceBytes = readFileSync(currentSourcePath);

    try {
      writeFileSync(currentSourcePath, Buffer.concat([currentSourceBytes, Buffer.from('\nchanged terminal Source\n')]));
      await assert.rejects(run(runArgs), { code: 'GAP-VIDA-RUN-CONTEXT-001' });
      expect(fixture.store.readHostStateSnapshot(fixture.identity)).toEqual(terminalHost);
      expect(fixture.ledger.resume(fixture.identity.work_id, 1)).toEqual(terminalJournal);
    } finally {
      writeFileSync(currentSourcePath, currentSourceBytes);
    }

    expect(readFileSync(currentSourcePath)).toEqual(currentSourceBytes);
    const terminalRetry = await publicRun([]);
    expect(terminalRetry.delivery_instruction).toEqual(instruction);
    expect(terminalRetry.validation_receipt_statuses).toEqual(terminal.validation_receipt_statuses);
    expect(terminalRetry.test_receipt_status).toEqual(terminal.test_receipt_status);
    expect(terminalRetry.state_version).toEqual(terminalJournal.version);
    expect(fixture.store.readHostStateSnapshot(fixture.identity)).toEqual(terminalHost);
    expect(fixture.ledger.resume(fixture.identity.work_id, 1)).toEqual(terminalJournal);
    completed = true;
  } finally {
    fixture?.close(() => completed);
  }
};

export { checkDeliveryProposal };
