import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { structuredJsonValue } from '../src/contracts/canonical-json-core.ts';
import { validateCoordinationLedgerV1 } from '../src/contracts/envelopes.ts';
import { lifecyclePreparationObservationSchema } from '../src/orchestration/final-assurance.ts';
import {
  copyWriterBundle,
  initializeWriter,
  type WriterFixture,
  type WriterVersion,
  type RunAction,
} from './helpers/coordination-writer-fixture.ts';

const lease = z.object({ ticket_id: z.string(), thread_id: z.string(), generation: z.number() });

const reference = z.object({
  kind: z.enum([
    'source_plan',
    'acceptance_manifest',
    'implementation_scope',
    'scope_snapshot',
    'execution_approval',
    'platform_knowledge',
    'implementation_policy',
    'change_impact_pre',
    'change_impact_post',
    'documentation_validation',
    'documentation_clear',
    'implementation_result',
    'validation_receipt',
    'test_receipt',
    'review_packet',
    'review_receipt',
    'reverse_validation',
    'dispatch_reservation',
    'dispatch_attestation',
    'architect_decision',
    'delivery_manifest',
    'delivery_receipt',
    'runtime_receipt',
    'user_testing_receipt',
    'feedback',
    'feedback_consumption',
    'correction_authorization',
    'decision',
    'recovery',
  ]),
  disposition: z.enum(['current', 'consumed', 'retired']),
  source_revision: z.string(),
  path: z.string(),
});

const attempt = z.object({ status: z.enum(['started', 'completed', 'uncertain', 'no_effect']), lease });

const workSchema = z.object({
  lifecycle: z.object({ phase: z.string(), references: z.array(reference) }),
  execution: z.object({ assignment_attempts: z.array(attempt) }),
  lease: lease.nullable(),
});

const rowSchema = z.array(z.object({ kind: z.string(), payload: z.string() }));

function snapshot(root: string) {
  const db = new Database(path.join(root, '.agent', 'work', 'session-handoff.v1.sqlite'), { readonly: true });

  try {
    const rows = rowSchema.parse(
      db.query("SELECT kind,payload FROM agent_host_state WHERE kind IN ('work','ledger') ORDER BY kind").all(),
    );

    expect(rows.map((row) => row.kind)).toEqual(['ledger', 'work']);
    const [ledger, work] = rows;

    if (!ledger || !work) throw new Error('Missing persisted writer state');

    return {
      ledger: structuredJsonValue(JSON.parse(ledger.payload)),
      work: structuredJsonValue(JSON.parse(work.payload)),
    };
  } finally {
    db.close();
  }
}

function checkClaim(state: ReturnType<typeof snapshot>, resources: string[]) {
  const result = validateCoordinationLedgerV1(state.ledger);

  if (!result.ok) throw new Error('Persisted coordination ledger is invalid');
  expect(result.ledger.claims.filter((claim) => claim.status === 'active').map((claim) => claim.resources)).toEqual([
    resources,
  ]);

  return result.ledger;
}

const observations = {
  source_plan: [
    ['scope_acceptance_trace', 'The current file scope and AC-WRITER-1 trace to the accepted contract.'],
    ['verification_rollback', 'The focused check and source restoration path are identified.'],
  ],
  implementation_policy: [
    ['root_cause_owner', 'The source owner and cause are identified.'],
    ['affected_callers', 'The affected writer entrypoint is identified.'],
    ['existing_primitives', 'The current Host and filesystem coordination primitives are retained.'],
    ['prewriter_security_gate', 'The exact scoped write and its pre-effect gates are preserved.'],
  ],
} as const;

function reportPreparation(
  writer: WriterFixture,
  item: RunAction,
  kind: keyof typeof observations,
  version: WriterVersion,
) {
  const evidence = kind === 'source_plan' ? 'source-plan.md' : 'security-review.md';

  const record = lifecyclePreparationObservationSchema.parse({
    schema: 'LifecyclePreparationObservation/v1',
    record_id: 'writer-' + kind + '-' + item.request.action_id,
    kind,
    work_id: 'writer-work',
    attempt: 1,
    source_revision: writer.sourceDigest,
    scope_id: 'writer-scope',
    config_digest: writer.configDigest,
    ac_ids: ['AC-WRITER-1'],
    observed_at: new Date().toISOString(),
    observer_id: 'fixture:' + item.request.role,
    status: 'pass',
    evidence_refs: [evidence],
    observations: observations[kind].map(([mechanic, actual]) => ({ mechanic, actual, evidence_ref: evidence })),
    gaps: [],
  });

  return writer.report(item, version, kind, record.observer_id, JSON.stringify(record), record.evidence_refs);
}

function prewriterWave(writer: WriterFixture) {
  const synthesis = writer.issue(writer.initialVersion);
  const action = synthesis.issued_actions?.[0];

  if (!action || !synthesis.state_version) throw new Error('Missing synthesis issue or version');
  expect(action.request.stage_id).toBe('synthesize_task');

  const version = writer.report(
    action,
    synthesis.state_version,
    'synthesis',
    'fixture:research-synthesizer',
    'The accepted task and scope are ready for current Source planning.',
    [],
  );

  const wave = writer.issue(version);
  const actions = wave.issued_actions ?? [];
  expect(actions.map((item) => item.request.role).sort()).toEqual(['security-prewriter', 'source-planner']);
  const plan = actions.find((item) => item.request.role === 'source-planner');
  const security = actions.find((item) => item.request.role === 'security-prewriter');

  if (!plan || !security || !wave.state_version) throw new Error('Missing preparation actions or version');

  return { plan, security, version: wave.state_version };
}

function checkPreparation(root: string, sourceDigest: string, policy: boolean) {
  const state = snapshot(root);
  checkClaim(state, ['execution:writer-work']);
  const work = workSchema.parse(state.work);
  expect(work.execution.assignment_attempts).toHaveLength(0);
  const references = work.lifecycle.references;
  expect(references.filter((ref) => ref.kind === 'implementation_policy')).toHaveLength(policy ? 1 : 0);

  if (!policy) {
    expect(work.lifecycle.phase).toBe('PLAN');
    const plan = references.find((ref) => ref.kind === 'source_plan');

    if (!plan) throw new Error('Current source plan reference is missing');
    expect(plan).toMatchObject({ kind: 'source_plan', disposition: 'current', source_revision: sourceDigest });
    expect(JSON.parse(readFileSync(path.join(root, plan.path), 'utf8'))).toMatchObject({
      kind: 'source_plan',
      status: 'pass',
      observer_id: 'fixture:source-planner',
    });
  }

  return state;
}

function checkWriterIssued(root: string, writer: WriterFixture, version: WriterVersion) {
  const issued = writer.issue(version);
  expect(issued.status).toBe('wave_issued');
  const development = issued.issued_actions?.[0];
  expect(development?.request.stage_id).toBe('develop_task');
  expect(development?.host_attempt_id).toBeDefined();
  const state = snapshot(root);
  const ledger = checkClaim(state, ['execution:writer-work', 'file:src/task.ts']);
  expect(ledger.tickets[0]?.status).toBe('released');
  const work = workSchema.parse(state.work);
  expect(work.execution.assignment_attempts).toHaveLength(1);
  const started = work.execution.assignment_attempts[0];
  expect(started?.status).toBe('started');

  if (!work.lease) throw new Error('Persisted work lease is missing');
  expect(started?.lease).toEqual(work.lease);
  expect(readFileSync(path.join(root, 'src', 'task.ts'), 'utf8')).toBe('export const task = true;\n');
}

test('public writer issue acquires file ownership after execution-only intake and before native reservation', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-writer-admission-'));
  let retain = false;

  try {
    const bundle = copyWriterBundle(root);
    retain = true;
    const writer = initializeWriter(root, bundle);
    checkClaim(snapshot(root), ['execution:writer-work']);
    const wave = prewriterWave(writer);
    const planVersion = reportPreparation(writer, wave.plan, 'source_plan', wave.version);
    checkPreparation(root, writer.sourceDigest, false);
    const policyVersion = reportPreparation(writer, wave.security, 'implementation_policy', planVersion);
    const before = checkPreparation(root, writer.sourceDigest, true);
    const stale = writer.issue(writer.initialVersion, 1);
    expect(stale.code).toBe('GAP-VIDA-RUN-CONTEXT-001');
    expect(snapshot(root)).toEqual(before);
    checkWriterIssued(root, writer, policyVersion);
    retain = false;
  } finally {
    if (retain) console.error('retained uncertain public-writer fixture: ' + root);
    else rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
