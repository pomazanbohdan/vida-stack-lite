import { expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.ts';
import { MAX_CANONICAL_DEPTH } from '../../src/contracts/canonical-json-core.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { HostStateStore } from '../../src/host-state.ts';
import {
  activeClaimFor,
  artifact,
  attemptRequest,
  clone,
  commitHostState,
  commitHostStateOn,
  databasePath,
  firstClaim,
  firstTicket,
  fixture,
  handles,
  identity,
  includeExistingLedger,
  next,
  presentSnapshot,
  readPresentSnapshot,
  requiredLease,
  requiredValue,
  setActiveLease,
  setFixtureField,
  workspace,
  type HostStateSqlRow,
} from './host-state-test-shared.ts';
import { database, store } from './host-state-current-v1-context.ts';

export const persistenceCases = {
  'generic paired CAS cannot rewrite attempts; malformed results or forged receipts cannot complete them'() {
    commitHostState(fixture());
    const receipt = store.claimWorkflowAttempt(attemptRequest());
    const before = readPresentSnapshot(store, identity);
    const edit = next(before);
    edit.nextWork.execution.assignment_attempts = [];
    expect(() => commitHostState(edit)).toThrow(/dedicated transaction/);
    expect(() => store.completeWorkflowAttempt(receipt, undefined)).toThrow();
    expect(() =>
      store.completeWorkflowAttempt(
        { ...receipt, attempt: { ...receipt.attempt, request_digest: '9'.repeat(64) } },
        {},
      ),
    ).toThrow(/completion binding/);
    expect(store.readHostStateSnapshot(identity)).toEqual(before);
  },
  'exclusive creation, immutable snapshot and close/reopen preserve authority and artifact references'() {
    expect(store.readHostStateSnapshot(identity)).toEqual({
      work: null,
      ledger: null,
      workVersion: null,
      ledgerVersion: null,
      maintenanceGeneration: 0,
    });
    const input = fixture();
    input.nextWork.artifacts.push(artifact());
    const saved = commitHostState(input);
    expect(Object.isFrozen(saved.work.binding)).toBe(true);
    expect(saved.work.binding.provider_work_item_id).not.toBe(saved.work.binding.lifecycle_work_id);
    expect(() => commitHostState(input)).toThrow(/compare-and-swap/);
    input.nextWork.binding.project_ids.push('late-project');
    firstTicket(input.nextLedger).claim_ids.push('late-claim');
    expect(saved.work.binding.project_ids).toEqual(['project']);
    expect(firstTicket(saved.ledger).claim_ids).toEqual(['claim-work']);
    expect(Object.isFrozen(saved.work.binding.project_ids)).toBe(true);
    expect(Object.isFrozen(firstTicket(saved.ledger).claim_ids)).toBe(true);
    expect(Reflect.set(firstTicket(saved.ledger).claim_ids, '0', 'changed')).toBe(false);
    expect(canonicalJsonDigest(saved.work)).toBe(saved.workVersion.digest);
    expect(canonicalJsonDigest(saved.ledger)).toBe(saved.ledgerVersion.digest);
    closeWorkspaceDatabaseWithAdmission(database);
    handles.pop();
    const reopened = new Database(databasePath, { strict: true });
    handles.push(reopened);
    expect(new HostStateStore(reopened, workspace).readHostStateSnapshot(identity)).toEqual(saved);
  },
  'commits work and ledger together and rejects competing stale CAS through another handle'() {
    const saved = commitHostState(fixture());
    const otherDb = new Database(databasePath, { strict: true });
    handles.push(otherDb);
    const other = new HostStateStore(otherDb, workspace);
    const competing = next(presentSnapshot(other.readHostStateSnapshot(identity)));
    const updated = commitHostState(next(saved));
    expect(updated.workVersion.revision).toBe(2);
    expect(updated.ledgerVersion.revision).toBe(2);
    expect(() => commitHostStateOn(other, competing)).toThrow(/compare-and-swap/);
    expect(other.readHostStateSnapshot(identity)).toEqual(updated);
  },
  'decision references survive progress and reject removal or replacement atomically'() {
    const created = commitHostState(fixture());
    const append = next(created);
    const decision = { schema: 'DecisionRecord/v1', path: '.agent/decision.json', sha256: '3'.repeat(64) };
    append.nextWork.contracts.decisions.push(decision);
    const saved = commitHostState(append);
    const progressed = commitHostState(next(saved));
    expect(progressed.work.contracts.decisions).toEqual([decision]);

    for (const decisions of [[], [{ ...decision, sha256: '4'.repeat(64) }]]) {
      const invalid = next(progressed);
      invalid.nextWork.contracts.decisions = decisions;
      expect(() => commitHostState(invalid)).toThrow(/decision references/);
      expect(store.readHostStateSnapshot(identity)).toEqual(progressed);
    }
  },
  'a new work cannot bypass a stale shared-ledger digest'() {
    const saved = commitHostState(fixture());
    const input = fixture('other', 'file:src/other.ts');
    input.expectedLedger = { ...saved.ledgerVersion, digest: '9'.repeat(64) };
    input.nextLedger.revision = 2;
    includeExistingLedger(input, saved.ledger);
    expect(() => commitHostState(input)).toThrow(/compare-and-swap/);
    expect(store.readHostStateSnapshot({ ...identity, work_id: 'other' }).work).toBeNull();
    expect(store.readHostStateSnapshot(identity)).toEqual(saved);
  },
  'the work row identity includes repository and project set, while resource ownership remains workspace-wide'() {
    const first = commitHostState(fixture());
    const other = fixture('work', 'file:src/other-project.ts');
    other.nextWork.binding.project_ids = ['another-project'];
    setFixtureField(requiredLease(other.nextWork), 'ticket_id', 'other-project-ticket');
    Object.assign(firstTicket(other.nextLedger), {
      project_ids: ['another-project'],
      ticket_id: 'other-project-ticket',
    });
    Object.assign(firstClaim(other.nextLedger), {
      claim_id: 'other-project-claim',
      ticket_id: 'other-project-ticket',
    });
    firstTicket(other.nextLedger).claim_ids = ['other-project-claim'];
    other.expectedLedger = first.ledgerVersion;
    other.nextLedger.revision = 2;
    includeExistingLedger(other, first.ledger);
    const saved = commitHostState(other);
    expect(saved.work.binding.lifecycle_work_id).toBe(first.work.binding.lifecycle_work_id);
    expect(readPresentSnapshot(store, identity).work).toEqual(first.work);
    expect(readPresentSnapshot(store, { ...identity, project_ids: ['another-project'] }).work).toEqual(saved.work);
  },
  'SQLite failure on second row rolls back first row and allows a later lawful commit'() {
    const saved = commitHostState(fixture());
    database.exec(
      "CREATE TRIGGER fail_ledger BEFORE UPDATE ON agent_host_state WHEN NEW.kind='ledger' BEGIN SELECT RAISE(ABORT, 'injected second row failure'); END",
    );
    expect(() => commitHostState(next(saved))).toThrow(/injected second row failure/);
    expect(store.readHostStateSnapshot(identity)).toEqual(saved);
    database.exec('DROP TRIGGER fail_ledger');
    expect(commitHostState(next(saved)).work.revision).toBe(2);
  },
  'first-create failure on ledger insert leaves no work row'() {
    database.exec(
      "CREATE TRIGGER fail_create BEFORE INSERT ON agent_host_state WHEN NEW.kind='ledger' BEGIN SELECT RAISE(ABORT, 'injected create failure'); END",
    );
    expect(() => commitHostState(fixture())).toThrow(/injected create failure/);
    expect(store.readHostStateSnapshot(identity).work).toBeNull();
  },
  'rejects a Work beyond the canonical depth budget without storing either row'() {
    type NestedHostFixtureValue = string | NestedHostFixtureValue[];

    const input = fixture();
    let nested: NestedHostFixtureValue = 'project';

    for (let depth = 0; depth < MAX_CANONICAL_DEPTH; depth += 1) nested = [nested];
    setFixtureField(input.nextWork.binding, 'project_ids', nested);
    expect(() => commitHostState(input)).toThrow(/depth budget exceeded/);
    expect(store.readHostStateSnapshot(identity).work).toBeNull();
    expect(store.readHostStateSnapshot(identity).ledger).toBeNull();
  },
  'rejects unsafe contour keys and schema-valid payloads above the host aggregate limit'() {
    const unsafe = fixture();
    firstTicket(unsafe.nextLedger).contour_keys.push('file:../escape.ts');
    expect(() => commitHostState(unsafe)).toThrow(/resource file path is unsafe/);
    const oversized = fixture();
    oversized.nextLedger.claims = Array.from({ length: 4096 }, (_, index) => ({
      ...clone(firstClaim(oversized.nextLedger)),
      claim_id: 'claim-oversized-' + index,
    }));
    expect(() => commitHostState(oversized)).toThrow(/node budget|aggregate record limit/);
  },
  'persists canonical bytes for the same canonical state digest'() {
    const saved = commitHostState(fixture());

    const rows = database
      .query<Pick<HostStateSqlRow, 'kind' | 'payload'>, []>('SELECT kind, payload FROM agent_host_state ORDER BY kind')
      .all();

    expect(rows).toEqual([
      { kind: 'ledger', payload: canonicalJson(saved.ledger) },
      { kind: 'work', payload: canonicalJson(saved.work) },
    ]);
  },
  'shared ledger rejects conflicting case-alias claims and permits disjoint work without touching foreign tickets'() {
    const first = commitHostState(fixture());
    const collision = fixture('other', 'file:SRC/task.ts');
    collision.expectedLedger = first.ledgerVersion;
    collision.nextLedger.revision = 2;
    includeExistingLedger(collision, first.ledger);
    expect(() => commitHostState(collision)).toThrow(/coordination FIFO|conflicting owners/);
    const second = fixture('other', 'file:src/other.ts');
    second.expectedLedger = first.ledgerVersion;
    second.nextLedger.revision = 2;
    includeExistingLedger(second, first.ledger);
    const saved = commitHostState(second);
    const changeForeign = next(saved);
    setActiveLease(changeForeign.nextLedger, new Date(Date.now() + 7200_000).toISOString());
    expect(() => commitHostState(changeForeign)).toThrow(/foreign (ticket|claim)/);
    expect(readPresentSnapshot(store, identity).work).toEqual(first.work);
  },
  'rejects coordination history appended through a different work identity'() {
    const first = commitHostState(fixture());
    const other = fixture('other', 'file:src/other.ts');
    other.expectedLedger = first.ledgerVersion;
    other.nextLedger.revision = 2;
    includeExistingLedger(other, first.ledger);
    const saved = commitHostState(other);
    const forged = next(saved);
    forged.nextLedger.operations.push({
      schema: 'CoordinationOperation/v1',
      operation_id: 'release-foreign-work',
      kind: 'release',
      ticket_id: 'ticket-work',
      work_id: identity.work_id,
      thread_id: 'thread',
      source_revision: 'source',
      resources: ['file:src/task.ts'],
      from_ledger_revision: saved.ledger.revision,
      to_ledger_revision: saved.ledger.revision + 1,
      decided_by: 'principal-other',
      decision_pointer: '.agent/decisions/foreign-release.json',
      created_at: '2026-09-18T00:00:00.000Z',
    });
    expect(() => commitHostState(forged)).toThrow(/history ownership invalid/);
  },
  'blocked requests grant no ownership'() {
    const first = commitHostState(fixture());
    const queued = fixture('other');
    queued.nextWork.lease = null;
    Object.assign(firstTicket(queued.nextLedger), {
      status: 'queued',
      active_resources: [],
      blocked_resources: ['file:src/task.ts'],
      expires_at: null,
    });
    firstClaim(queued.nextLedger).status = 'recovered';
    queued.expectedLedger = first.ledgerVersion;
    queued.nextLedger.revision = 2;
    includeExistingLedger(queued, first.ledger);
    expect(commitHostState(queued).work.lease).toBeNull();
  },
  'expired active resources stay occupied until explicit fenced revocation'() {
    const initial = fixture();
    initial.nextWork.lease = null;
    setActiveLease(initial.nextLedger, '2020-01-01T00:00:00Z');
    const saved = commitHostState(initial);
    const competing = fixture('other');
    competing.expectedLedger = saved.ledgerVersion;
    competing.nextLedger.revision = 2;
    includeExistingLedger(competing, saved.ledger);
    expect(() => commitHostState(competing)).toThrow(/coordination FIFO|conflicting owners/);
    expect(store.readHostStateSnapshot(identity)).toEqual(saved);
  },
  'an expired lease cannot be revived without a new fencing generation'() {
    const initial = fixture();
    initial.nextWork.lease = null;
    setActiveLease(initial.nextLedger, '2020-01-01T00:00:00Z');
    const saved = commitHostState(initial);
    const renewal = next(saved);
    setActiveLease(renewal.nextLedger, new Date(Date.now() + 3600_000).toISOString());
    renewal.nextWork.lease = { ticket_id: 'ticket-work', thread_id: 'thread', generation: 1 };
    expect(() => commitHostState(renewal)).toThrow(/fencing generation/);
    expect(store.readHostStateSnapshot(identity)).toEqual(saved);
    firstTicket(renewal.nextLedger).generation = 2;
    setFixtureField(requiredValue(activeClaimFor(renewal.nextLedger), 'renewed active claim'), 'generation', 2);
    setFixtureField(requiredLease(renewal.nextWork), 'generation', 2);
    expect(requiredLease(commitHostState(renewal).work).generation).toBe(2);
  },
  'existing ticket order cannot be changed by a writer for another work'() {
    const first = commitHostState(fixture());
    const input = fixture('other', 'file:src/other.ts');
    input.expectedLedger = first.ledgerVersion;
    input.nextLedger.revision = 2;
    includeExistingLedger(input, first.ledger);
    const saved = commitHostState(input);
    const reorder = next(saved);
    reorder.nextLedger.tickets.reverse();
    expect(() => commitHostState(reorder)).toThrow(/ticket order/);
    expect(store.readHostStateSnapshot({ ...identity, work_id: 'other' })).toEqual(saved);
  },
};
