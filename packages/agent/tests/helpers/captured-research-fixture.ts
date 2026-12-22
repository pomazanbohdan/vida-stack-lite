import { expect } from 'bun:test';
import type { Database } from 'bun:sqlite';
import type { HostStateStore } from '../../src/host-state.ts';
import type { MastraSessionLedgerState } from '../../src/orchestration/persistent-session-handoff.ts';
import { retainContinuationFixtureRoot } from './delivered-work-continuation-fixture.ts';
import { createHistoricalResearchActivationFixture } from './historical-research-fixture.ts';
import { sqliteMasterSchemaRows } from './host-state-sql-readers.ts';
import { presentSnapshot, readFixtureHostRows, requiredValue } from './host-state-test-shared.ts';

export function assertHistoricalCaptureRefusals(
  input: Parameters<HostStateStore['captureHistoricalTerminalSynthesisAndRelease']>[0],
  store: HostStateStore,
  database: Database,
): void {
  const active = presentSnapshot(store.readHostStateSnapshot(input.identity));
  const nextWork = requiredValue(input.nextWork, 'Historical owner release Work');
  const nextLedger = requiredValue(input.nextLedger, 'Historical owner release ledger');
  const terminal = requiredValue(nextLedger.operations.at(-1), 'Historical release operation');
  const firstPredecessor = requiredValue(input.provenance.predecessor_refs[0], 'Historical predecessor');
  const before = readFixtureHostRows(database);
  const schemaBefore = sqliteMasterSchemaRows(database);
  const requestError = 'historical synthesis custody request invalid';
  const provenanceError = 'historical synthesis provenance invalid';
  const ownerError = 'historical synthesis custody requires one exact active original owner release';
  const releaseError = 'historical synthesis custody release operation is incomplete';

  const variants: readonly [Partial<typeof input>, string][] = [
    [{ attempt: 0 }, requestError],
    [{ actionId: '' }, requestError],
    [{ issueId: '' }, requestError],
    [{ nativeSessionHandle: '' }, requestError],
    [{ userRequestPointer: '' }, requestError],
    [{ userRequestPointer: 'fixture:\ncontrol' }, requestError],
    [{ provenance: { ...input.provenance, followup_ref: '' } }, provenanceError],
    [{ provenance: { ...input.provenance, original_actor_id: '' } }, provenanceError],
    [{ provenance: { ...input.provenance, denial_message: '' } }, provenanceError],
    [{ provenance: { ...input.provenance, predecessor_refs: [] } }, provenanceError],
    [{ provenance: { ...input.provenance, predecessor_refs: [firstPredecessor, firstPredecessor] } }, provenanceError],
    [
      {
        provenance: {
          ...input.provenance,
          predecessor_refs: [firstPredecessor, { result_id: 'distinct-invalid-digest', digest: 'invalid' }],
        },
      },
      provenanceError,
    ],
    [
      { expectedWork: { ...input.expectedWork, revision: input.expectedWork.revision + 1 } },
      'state compare-and-swap conflict',
    ],
    [
      { expectedLedger: { ...input.expectedLedger, revision: input.expectedLedger.revision + 1 } },
      'state compare-and-swap conflict',
    ],
    [
      { expectedMaintenanceGeneration: input.expectedMaintenanceGeneration + 1 },
      'maintenance generation is stale or missing',
    ],
    [{ nativeSessionHandle: input.nativeSessionHandle + '-foreign' }, ownerError],
    [{ nextWork: { ...nextWork, lease: active.work.lease } }, ownerError],
    [{ nextWork: { ...nextWork, execution: { ...nextWork.execution, status: 'active' } } }, ownerError],
    [{ nextWork: { ...nextWork, revision: nextWork.revision + 1 } }, ownerError],
    [{ nextWork: { ...nextWork, binding: { ...nextWork.binding, config_digest: '0'.repeat(64) } } }, ownerError],
    [{ nextWork: { ...nextWork, execution: { ...nextWork.execution, assignment_attempts: [] } } }, ownerError],
    [{ nextLedger: { ...nextLedger, revision: nextLedger.revision + 1 } }, ownerError],
    [
      {
        nextLedger: {
          ...nextLedger,
          tickets: nextLedger.tickets.filter((entry) => entry.ticket_id !== terminal.ticket_id),
        },
      },
      releaseError,
    ],
    [
      {
        nextLedger: {
          ...nextLedger,
          claims: nextLedger.claims.filter((entry) => entry.ticket_id !== terminal.ticket_id),
        },
      },
      releaseError,
    ],
    [{ nextLedger: { ...nextLedger, operations: nextLedger.operations.slice(0, -1) } }, releaseError],
    [
      {
        nextLedger: {
          ...nextLedger,
          operations: [
            ...nextLedger.operations.slice(0, -1),
            { ...terminal, decision_pointer: 'fixture:foreign-release' },
          ],
        },
      },
      releaseError,
    ],
    [
      { nextWork: { ...nextWork, lifecycle: { ...nextWork.lifecycle, next_action: 'foreign lifecycle afterimage' } } },
      releaseError,
    ],
    [
      { expectedJournal: { ...input.expectedJournal, revision: input.expectedJournal.revision + 1 } },
      'historical synthesis custody Journal CAS differs',
    ],
  ];

  const { nextWork: _nextWork, ...withoutWork } = input;
  const { nextLedger: _nextLedger, ...withoutLedger } = input;

  const requests: readonly [typeof input, string][] = [
    [withoutWork, ownerError],
    [withoutLedger, ownerError],
    ...variants.map(([change, message]): [typeof input, string] => [{ ...input, ...change }, message]),
  ];

  for (const [request, message] of requests) {
    expect(() => store.captureHistoricalTerminalSynthesisAndRelease(request)).toThrow(message);
    expect(readFixtureHostRows(database)).toEqual(before);
    expect(sqliteMasterSchemaRows(database)).toEqual(schemaBefore);
  }

  expect(store.readHostStateSnapshot(input.identity)).toEqual(active);
}

export function capturedPendingActivation(item: MastraSessionLedgerState['items'][number]) {
  const activation = createHistoricalResearchActivationFixture({
    onRoot: retainContinuationFixtureRoot,
    request: item.request,
    issueId: requiredValue(item.issue_id, 'Captured pending activation issue'),
    binding: {
      work_id: 'work-1',
      attempt: 1,
      action_id: item.request.action_id,
      issue_id: requiredValue(item.issue_id, 'Captured pending activation binding issue'),
      run_id: item.request.run_id,
      scope_id: 'scope-fixture',
      scope_digest: item.request.scope_digest,
      source_revision: item.request.scope_digest,
      config_digest: item.request.config_digest,
    },
  });

  return { use: activation.activationUse, plan: activation.activationPlan };
}
