import { expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  HostStateStore,
  type HistoricalTerminalSynthesisCaptureRequest,
  type HistoricalTerminalSynthesisCaptureReceipt,
  type HistoricalTerminalSynthesisProvenance,
  type CoordinationClaim,
  type CoordinationLedger,
  type CoordinationTicket,
  type HostStateSnapshot,
  type StateVersion,
  type WorkIdentity,
  type WorkState,
} from '../../src/host-state.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { parseMastraSessionLedgerState } from '../../src/orchestration/mastra-session-ledger-codec.ts';
import type { MastraSessionLedgerState } from '../../src/orchestration/persistent-session-handoff.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';

interface JournalRow {
  readonly revision: number;
  readonly payload: string;
  readonly digest: string;
}

type RequiredHostSnapshot = Omit<HostStateSnapshot, 'work' | 'ledger' | 'workVersion' | 'ledgerVersion'> & {
  readonly work: WorkState;
  readonly ledger: NonNullable<HostStateSnapshot['ledger']>;
  readonly workVersion: StateVersion;
  readonly ledgerVersion: StateVersion;
};

export interface Fixture {
  readonly root: string;
  readonly db: Database;
  readonly store: HostStateStore;
  readonly initial: RequiredHostSnapshot;
}

type CaptureFixtureInput = HistoricalTerminalSynthesisCaptureRequest & {
  readonly nextWork: WorkState;
  readonly nextLedger: CoordinationLedger;
  readonly before: RequiredHostSnapshot;
  readonly journal: MastraSessionLedgerState;
};

export function requireHostSnapshot(snapshot: HostStateSnapshot): RequiredHostSnapshot {
  if (!snapshot.work || !snapshot.ledger || !snapshot.workVersion || !snapshot.ledgerVersion)
    throw new Error('Historical terminal capture fixture requires current Work and Ledger state.');

  return {
    ...snapshot,
    work: snapshot.work,
    ledger: snapshot.ledger,
    workVersion: snapshot.workVersion,
    ledgerVersion: snapshot.ledgerVersion,
  };
}

export function readJournalRow(db: Database): JournalRow {
  const row = db
    .query<JournalRow, [string, string, number]>(
      'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?',
    )
    .get(workspace, identity.work_id, 1);

  if (!row) throw new Error('Historical terminal capture fixture requires its persisted Journal row.');

  return row;
}

export function parseJournalPayload(payload: string): MastraSessionLedgerState {
  const value: unknown = JSON.parse(payload);

  return parseMastraSessionLedgerState(value);
}

export function required<T>(value: T | undefined | null, label: string): T {
  if (value === null || value === undefined) throw new Error('Missing historical capture fixture ' + label);

  return value;
}

function ownerTicket(ledger: CoordinationLedger) {
  return required(
    ledger.tickets.find((entry) => entry.status === 'active'),
    'active ticket',
  );
}

export const workspace = 'a'.repeat(64);

export const identity: WorkIdentity = {
  repository_id: 'fixture-repository',
  project_ids: ['agent'],
  integrations_digest: 'b'.repeat(64),
  work_id: 'fixture-work',
};

const roots: string[] = [];
const databases: Database[] = [];

export function terminalRoot(prefix: string) {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  roots.push(root);

  return root;
}

export function closeFixtures() {
  for (const db of databases.splice(0)) db.close();

  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
}

export function readOnlyStore(f: Fixture) {
  const db = new Database(path.join(f.root, 'host.db'), { readonly: true, strict: true });
  databases.push(db);

  return new HostStateStore(
    db,
    workspace,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    true,
  );
}

export function hostSnapshot(f: Fixture) {
  return requireHostSnapshot(f.store.readHostStateSnapshot(identity));
}

function lifecycle(binding: WorkState['binding']): WorkState['lifecycle'] {
  return {
    schema: 'LifecycleState/v1',
    revision: 1,
    phase: 'INTAKE',
    source_revision: binding.work_source_revision,
    next_action: 'Continue the original work after review.',
    route: 'R3',
    risk: 'high',
    change_kind: 'migration',
    config_binding: {
      config_digest: binding.config_digest,
      schema_digest: binding.schema_digest,
      runtime_code_digest: binding.runtime_code_digest,
    },
    scope: {
      scope_id: binding.scope_id,
      allowed_paths: ['src/task.ts'],
      fingerprint_paths: ['src/task.ts'],
      implementation_paths: ['src/task.ts'],
      documentation_paths: [],
    },
    seal: null,
    assurance: {
      epoch: 'epoch-1',
      review_generation: 0,
      correction_count: 0,
      review_failure_count: 0,
      delivery_cycle_id: null,
    },
    references: [],
  };
}

export function fixture(): Fixture {
  const root = terminalRoot('historical-terminal-capture-');
  const db = new Database(path.join(root, 'host.db'), { create: true, strict: true });
  databases.push(db);
  const store = new HostStateStore(db, workspace);
  const source = snapshotDeclaredSources(requireSafeRepositoryAccess(root), ['src/task.ts']);

  const binding: WorkState['binding'] = {
    repository_id: identity.repository_id,
    project_ids: [...identity.project_ids],
    integrations_digest: identity.integrations_digest,
    team_id: 'default-development',
    workflow_id: 'task_execution',
    provider_work_item_id: 'provider-work-item',
    lifecycle_work_id: identity.work_id,
    work_item_digest: 'c'.repeat(64),
    work_source_revision: source.digest,
    scope_id: 'scope-fixture',
    scope_contract_digest: 'e'.repeat(64),
    acceptance_manifest_digest: 'f'.repeat(64),
    ac_ids: ['AC-1'],
    implementation_paths: ['src/task.ts'],
    allowed_resources: ['file:src/task.ts'],
    config_digest: '1'.repeat(64),
    runtime_source_revision: '2'.repeat(64),
    schema_digest: '3'.repeat(64),
    runtime_code_digest: '4'.repeat(64),
  };

  const now = new Date().toISOString(),
    leaseExpiresAt = new Date(Date.now() + 3600_000).toISOString(),
    claim: CoordinationClaim = {
      schema: 'WorkstreamClaim/v1',
      claim_id: 'claim-fixture',
      ticket_id: 'ticket-fixture',
      work_id: identity.work_id,
      thread_id: 'fixture-thread',
      generation: 1,
      resources: ['file:src/task.ts'],
      lease_expires_at: leaseExpiresAt,
      status: 'active',
      created_at: now,
      renewed_at: now,
    },
    ticket: CoordinationTicket = {
      schema: 'CoordinationTicket/v1',
      ticket_id: 'ticket-fixture',
      ...identity,
      project_ids: [...identity.project_ids],
      thread_id: 'fixture-thread',
      source_revision: binding.work_source_revision,
      generation: 1,
      sequence: 1,
      contour_keys: ['tenant:tenant', 'project:tenant/agent', 'file:src/task.ts'],
      exclusive_resources: ['file:src/task.ts'],
      status: 'active',
      claim_ids: [claim.claim_id],
      expires_at: leaseExpiresAt,
      active_resources: ['file:src/task.ts'],
      blocked_resources: [],
      created_at: now,
    },
    initial = requireHostSnapshot(
      store.compareAndSwapHostState({
        expectedWork: null,
        expectedLedger: null,
        nextWork: {
          schema: 'WorkState/v1',
          workspace_id: workspace,
          revision: 1,
          binding,
          contracts: {
            scope: {
              schema: 'ImplementationScope/v1',
              path: '.agent/scope.json',
              sha256: binding.scope_contract_digest,
            },
            acceptance: {
              schema: 'AcceptanceManifest/v1',
              path: '.agent/acceptance.json',
              sha256: binding.acceptance_manifest_digest,
            },
            decisions: [],
          },
          lease: { ticket_id: ticket.ticket_id, thread_id: ticket.thread_id, generation: ticket.generation },
          execution: {
            run_id: 'run-fixture',
            input_digest: '5'.repeat(64),
            phase: 'implementation',
            status: 'active',
            assignment_attempts: [],
          },
          lifecycle: lifecycle(binding),
          artifacts: [],
        },
        nextLedger: {
          schema: 'CoordinationLedger/v1',
          workspace_id: workspace,
          revision: 1,
          open_generation: 1,
          next_sequence: 2,
          tickets: [ticket],
          claims: [claim],
          notices: [],
          dispositions: [],
          contours: [],
          batches: [],
          rebinds: [],
          operations: [],
          retirements: [],
        },
      }),
    );

  const journal: MastraSessionLedgerState = {
    schema: 'MastraSessionLedger/v1',
    workspace_id: workspace,
    work_id: identity.work_id,
    attempt: 1,
    run_id: 'run-fixture',
    step_id: 'wave-0',
    source_scope: source,
    items: [],
    completed: [],
  };

  db.exec(
    'CREATE TABLE agent_host_mastra_session_ledger (workspace_id TEXT,work_id TEXT,attempt INTEGER,revision INTEGER,payload TEXT,digest TEXT,PRIMARY KEY(workspace_id,work_id,attempt))',
  );
  db.query('INSERT INTO agent_host_mastra_session_ledger VALUES(?,?,?,?,?,?)').run(
    workspace,
    identity.work_id,
    1,
    1,
    canonicalJson(journal),
    canonicalJsonDigest(journal),
  );

  return { root, db, store, initial };
}

export function captureInput(f: Fixture): CaptureFixtureInput {
  const before = hostSnapshot(f),
    ticket = ownerTicket(before.ledger),
    claim = required(
      before.ledger.claims.find((entry) => entry.ticket_id === ticket.ticket_id && entry.status === 'active'),
      'active claim',
    ),
    row = readJournalRow(f.db),
    journal = parseJournalPayload(row.payload),
    now = new Date(Date.now() + 60_000).toISOString(),
    body = Buffer.from('{"schema":"VidaSessionObservation/v1","status":"reported_complete"}\n');

  const nextWork: WorkState = {
      ...before.work,
      revision: before.work.revision + 1,
      lease: null,
      execution: { ...before.work.execution, status: 'suspended', phase: 'awaiting_followup' },
      lifecycle: {
        ...before.work.lifecycle,
        revision: before.work.revision + 1,
        next_action:
          'The synthesis body is known terminal but unaccepted; the task remains unfinished and continuation needs normal admission.',
      },
    },
    nextLedger: CoordinationLedger = {
      ...before.ledger,
      revision: before.ledger.revision + 1,
      tickets: before.ledger.tickets.map((entry) =>
        entry.ticket_id === ticket.ticket_id
          ? { ...entry, status: 'released', active_resources: [], blocked_resources: [], expires_at: null }
          : entry,
      ),
      claims: before.ledger.claims.map((entry) =>
        entry.claim_id === claim.claim_id ? { ...entry, status: 'released', renewed_at: now } : entry,
      ),
      operations: [
        ...before.ledger.operations,
        {
          schema: 'CoordinationOperation/v1',
          operation_id: 'capture-release-fixture',
          kind: 'release',
          ticket_id: ticket.ticket_id,
          work_id: identity.work_id,
          thread_id: 'fixture-thread',
          source_revision: ticket.source_revision,
          resources: [...ticket.exclusive_resources],
          from_ledger_revision: before.ledger.revision,
          to_ledger_revision: before.ledger.revision + 1,
          decided_by: 'fixture-thread',
          decision_pointer: 'fixture:human-request',
          created_at: now,
        },
      ],
    };

  const provenance: HistoricalTerminalSynthesisProvenance = {
    schema: 'HistoricalTerminalSynthesisProvenance/v1',
    body_ref: '.tmp/body.json',
    input_ref: '.tmp/input.json',
    report_ref: '.tmp/report.json',
    followup_ref: 'fixture:followup',
    original_actor_id: 'fixture:agent',
    denial_status: 'blocked',
    denial_code: 'GAP-VIDA-RUN-EXECUTION-001',
    denial_message: 'The requested run was blocked by runtime validation.',
    denial_reason_gap: 'GAP-VIDA-RUN-EXECUTION-001',
    input_bytes_base64: Buffer.from('{}').toString('base64'),
    report_bytes_base64: Buffer.from('{}').toString('base64'),
    predecessor_refs: [
      { result_id: 'result-1', digest: '6'.repeat(64) },
      { result_id: 'result-2', digest: '7'.repeat(64) },
    ],
  };

  return {
    schema: 'HistoricalTerminalSynthesisCapture/v1',
    identity,
    attempt: 1,
    actionId: 'action-fixture',
    issueId: 'issue-fixture',
    nativeSessionHandle: 'fixture-thread',
    userRequestPointer: 'fixture:human-request',
    requestIntent: 'linked_correction',
    expectedWork: before.workVersion,
    expectedLedger: before.ledgerVersion,
    expectedJournal: { revision: row.revision, digest: row.digest },
    expectedMaintenanceGeneration: before.maintenanceGeneration,
    documentationContext: {
      repository_root: f.root,
      repository_id: identity.repository_id,
      project_id: required(identity.project_ids[0], 'project id'),
      work_id: identity.work_id,
    },
    nextWork,
    nextLedger,
    bodyBytes: body,
    provenance,
    before,
    journal,
  };
}

export function queueTicket(f: Fixture, ownerKind: 'same' | 'overlap') {
  const before = hostSnapshot(f),
    owner = ownerTicket(before.ledger),
    now = new Date().toISOString();

  const resources = ownerKind === 'same' ? [...owner.exclusive_resources] : ['file:SRC/TASK.TS'];

  const work: WorkState = {
      ...before.work,
      revision: before.work.revision + 1,
      lifecycle: { ...before.work.lifecycle, revision: before.work.revision + 1 },
    },
    queued: CoordinationTicket = {
      ...owner,
      ticket_id: ownerKind === 'same' ? 'ticket-queued-same-owner' : 'ticket-queued-fixture',
      work_id: identity.work_id,
      thread_id: ownerKind === 'same' ? owner.thread_id : 'queued-fixture-thread',
      sequence: before.ledger.next_sequence,
      project_ids: [...owner.project_ids],
      contour_keys: [...owner.contour_keys],
      exclusive_resources: resources,
      status: 'queued',
      claim_ids: [],
      expires_at: null,
      active_resources: [],
      blocked_resources: ownerKind === 'same' ? resources : [],
      created_at: now,
    },
    ledger: CoordinationLedger = {
      ...before.ledger,
      revision: before.ledger.revision + 1,
      next_sequence: before.ledger.next_sequence + 1,
      tickets: [...before.ledger.tickets, queued],
    };

  return f.store.compareAndSwapHostState({
    expectedWork: before.workVersion,
    expectedLedger: before.ledgerVersion,
    expectedMaintenanceGeneration: before.maintenanceGeneration,
    nextWork: work,
    nextLedger: ledger,
  });
}

export function expectForeignSynthesisDenied(
  reader: ReturnType<typeof readOnlyStore>,
  input: ReturnType<typeof captureInput>,
) {
  for (const foreign of [
    { repository_id: 'foreign-repository' },
    { project_ids: ['foreign-project'] },
    { integrations_digest: '0'.repeat(64) },
  ]) {
    expect(() =>
      reader.readHistoricalTerminalSynthesisCapture({ ...identity, ...foreign }, input.attempt, input.actionId),
    ).toThrow(/historical synthesis custody receipt/);
  }
}

export function expectAlteredReceiptsRefused(f: Fixture, receipt: HistoricalTerminalSynthesisCaptureReceipt) {
  const replace = f.db.query(
    'UPDATE agent_host_historical_terminal_synthesis_capture SET payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=? AND action_id=?',
  );

  for (const change of [
    { rights_granted: true },
    { accepted_result: true },
    { runtime_acceptance: true },
    { journal_version: { ...receipt.journal_version, revision: 0 } },
    { body_byte_length: '0' },
    { body_byte_length: receipt.body_byte_length + 1 },
    { body_sha256: '0'.repeat(64) },
    { body_base64: receipt.body_base64 + ' ' },
    { issue_id: 'foreign-issue' },
    { journal_version: { ...receipt.journal_version, revision: receipt.journal_version.revision + 1 } },
    { provenance: { ...receipt.provenance, original_actor_id: 'another-actor' } },
  ]) {
    const altered = { ...receipt, ...change };
    expect(
      replace.run(
        canonicalJson(altered),
        canonicalJsonDigest(altered),
        workspace,
        identity.work_id,
        1,
        receipt.action_id,
      ).changes,
    ).toBe(1);
    expect(() => f.store.readHistoricalTerminalSynthesisCapture(identity, 1, receipt.action_id)).toThrow(
      'historical synthesis custody receipt differs',
    );
  }
}
