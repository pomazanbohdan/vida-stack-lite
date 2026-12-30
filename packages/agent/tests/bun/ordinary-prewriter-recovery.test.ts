import fc from 'fast-check';
import { assertProperty } from '../helpers/assert-property.js';
import { validateFailedPrewriterRecoveryBasis } from '../../src/orchestration/failed-prewriter-recovery.ts';
import {
  validateFailedPrewriterTransitionRequest,
  validateFailedPrewriterRecoveryReceipt,
} from '../../src/orchestration/failed-prewriter-transition.ts';
import { expect, test } from 'bun:test';
import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { recoverFailedPrewriterOwner, verifyFailedPrewriterCurrent } from '../../bin/recover-failed-prewriter-owner.ts';
import { loadProjectSetContext } from '../../src/config/project-context.ts';
import { transitionFailedPrewriter } from '../../bin/transition-failed-prewriter.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import {
  createInitialSourceWorkFixture,
  hostStore,
  hostLedger,
  hostBridge,
  hostDatabase,
  currentJournal,
  admittedInput,
  withExpiredOwner,
  continuationState,
  advanceInitialSourcePrewriterFixture,
} from '../helpers/initial-source-work-fixture.ts';
import { bindControlledRuntimeInitialization } from '../helpers/controlled-runtime-initialization-fixture.ts';
import { runSynthesisFixtureInProcess } from '../helpers/public-prewriter-fixture.ts';

type Fixture = Awaited<ReturnType<typeof createInitialSourceWorkFixture>>;

async function failReview(f: Fixture) {
  const host = hostStore(f),
    ledger = hostLedger(f),
    db = hostDatabase(f),
    identity = f.identity,
    id = identity.work_id;

  await bindControlledRuntimeInitialization(f.root, f.config, host);
  const base = { identity, attempt: 1, nativeSessionHandle: admittedInput(f).nativeSessionHandle };
  const owner = { ...base, schema: 'FailedPrewriterOwnerRecoveryRequest/v1' };
  const transition = { ...base, schema: 'FailedPrewriterTransitionInput/v1', recovery_id: 'ordinary-review' };

  const args = <T>(mode: 'inspect' | 'apply' | 'status', input: T) => {
    const ref = '.agent/work/' + id + '/recovery-input.json';
    writeFileSync(path.join(f.root, ref), JSON.stringify(input));

    return ['--mode', mode, '--project-root', f.root, '--request', ref];
  };

  const prepare = await runSynthesisFixtureInProcess(
    {
      args: [],
      publicRun: () => {
        throw new Error('unexpected external run');
      },
      sync: () => currentJournal(f),
      repositoryRoot: f.root,
      workId: id,
      attempt: 1,
      work: continuationState(f).work,
    },
    { ledger, bridge: hostBridge(f), source: f.originalSource },
  );

  const issued = ledger.issueWave(id, 1, prepare.version);
  const item = issued.state.items[0];

  if (!item?.issue_id) throw new Error('prewriter was not issued');
  expect(item.request.stage_id).toBe('review_source_prewrite');
  const inspect = () => recoverFailedPrewriterOwner(args('inspect', owner));
  withExpiredOwner(f, () => expect(inspect).toThrow());

  const failed = {
    schema: 'VidaSessionObservation/v1' as const,
    action_id: item.request.action_id,
    issue_id: item.issue_id,
    agent_id: 'source-planner',
    tool_call_ref: 'fixture:failed-read',
    status: 'reported_failed' as const,
    summary: 'read failed',
    output_digest: canonicalJsonDigest('read failed'),
    evidence_refs: [],
  };

  const stopped = ledger.report(id, 1, issued.version, failed, f.originalSource);

  return { host, ledger, db, identity, id, owner, transition, args, item, inspect, failed, stopped };
}

function checkApprovalBinding(f: Fixture, review: Awaited<ReturnType<typeof failReview>>) {
  const { work, journal } = continuationState(f);
  const { repository_id, project_ids } = review.identity;
  const project = loadProjectSetContext(f.root, f.config, repository_id, project_ids);
  const { references } = work.lifecycle;
  const approval = references.find((item) => item.kind === 'execution_approval' && item.disposition === 'current');

  if (!approval) throw Error('missing fixture approval');

  const verify = (items: typeof references) =>
    verifyFailedPrewriterCurrent(
      f.root,
      review.owner,
      project.project_context_digest,
      { ...work, lifecycle: { ...work.lifecycle, references: items } },
      journal,
    );

  const other = { ...approval, record_id: 'other', path: 'other.json' };
  const mismatch = 'retained human Source authority differs from the protected intake';

  expect(() => verify([...references, other])).toThrow(mismatch);

  for (const change of [{ scope_id: 'foreign' }, { source_revision: 'foreign' }]) {
    expect(() => verify(references.map((item) => (item === approval ? { ...approval, ...change } : item)))).toThrow(
      mismatch,
    );
  }

  verify([{ ...other, disposition: 'retired' }, ...references]);
}

function renewOwner(f: Fixture, review: Awaited<ReturnType<typeof failReview>>) {
  const { inspect, transition, args, owner, db, id, stopped } = review;
  const before = continuationState(f);
  expect(inspect).toThrow();
  expect(() => transitionFailedPrewriter(args('inspect', transition))).toThrow();

  return () => {
    expect(() => recoverFailedPrewriterOwner(args('inspect', { ...owner, nativeSessionHandle: 'foreign' }))).toThrow();

    const replaceJournal = db.query(
      'UPDATE agent_host_mastra_session_ledger SET payload=?,digest=? WHERE work_id=? AND attempt=1',
    );

    const altered = structuredClone(stopped.state);
    const completed = altered.completed[0]?.items[0];

    if (!completed) throw new Error('no synthesis result');
    Object.assign(completed.request, { bindings_manifest_ref: '0'.repeat(64) });
    expect(replaceJournal.run(canonicalJson(altered), canonicalJsonDigest(altered), id).changes).toBe(1);

    try {
      expect(inspect).toThrow(/completed Mastra request/u);
    } finally {
      replaceJournal.run(canonicalJson(stopped.state), stopped.version.digest, id);
    }

    const ready = inspect();

    if (!ready.request) throw new Error('owner inspection failed');
    const frozen = ready.request;
    const recover = () => recoverFailedPrewriterOwner(args('apply', frozen));
    expect(() =>
      recoverFailedPrewriterOwner(
        args('apply', { ...frozen, expectedMaintenanceGeneration: frozen.expectedMaintenanceGeneration + 1 }),
      ),
    ).toThrow();
    expect(continuationState(f)).toEqual(before);
    expect(recover().status).toBe('failed_prewriter_owner_recovered');
    expect(recover).toThrow();
    const renewed = continuationState(f);
    expect(renewed.journal).toEqual(stopped.state);
    expect(renewed.work.binding).toEqual(before.work.binding);
    expect(renewed.ledger.claims.filter((c) => c.status === 'active').map((c) => c.resources)).toEqual([
      ['execution:' + id],
    ]);
  };
}

function rejectChangedOwner(
  renewed: ReturnType<typeof continuationState>,
  review: Awaited<ReturnType<typeof failReview>>,
) {
  const { identity } = review;
  const { ledger } = renewed;

  const basis: Parameters<typeof validateFailedPrewriterRecoveryBasis>[0] = {
    identity,
    attempt: 1,
    work: renewed.work,
    ledger,
    journal: renewed.journal,
    nativeSessionHandle: review.owner.nativeSessionHandle,
    now: Date.now(),
    leaseState: 'live',
  };

  const validate = (changes: Partial<typeof basis>) => () =>
    validateFailedPrewriterRecoveryBasis({ ...basis, ...changes });

  expect(validate({ now: Number.NaN })).toThrow(/observation time invalid/u);
  expect(validate({ attempt: 2 })).toThrow(/missing matching expired owner recovery/u);
  const { work } = basis;
  expect(validate({ work: { ...work, execution: { ...work.execution, run_id: 'different-run' } } })).toThrow(
    /same-attempt readonly frontier/u,
  );
  const active = ledger.tickets.find((ticket) => ticket.ticket_id === renewed.work.lease?.ticket_id);

  if (!active?.expires_at) throw new Error('missing live ticket expiry');
  expect(validate({ now: Date.parse(active.expires_at) })).toThrow(/execution-only ticket or claim differs/u);

  const reject = (candidate: typeof ledger) => {
    expect(validate({ ledger: candidate })).toThrow(/missing matching expired owner recovery/u);
  };

  const edge = ledger.rebinds.find((entry) => entry.ticket_id === renewed.work.lease?.ticket_id);

  if (!edge) throw new Error('missing recovery edge');
  reject({ ...ledger, rebinds: [...ledger.rebinds, edge] });
  reject({ ...ledger, tickets: ledger.tickets.filter((ticket) => ticket.ticket_id !== edge.previous_ticket_id) });
  reject({
    ...ledger,
    rebinds: ledger.rebinds.map((entry) => (entry === edge ? { ...entry, claimed_resources: [] } : entry)),
  });
  reject({
    ...ledger,
    claims: ledger.claims.map((claim) =>
      claim.ticket_id === edge.previous_ticket_id && claim.status === 'recovered'
        ? { ...claim, renewed_at: new Date(Date.parse(claim.renewed_at) + 1).toISOString() }
        : claim,
    ),
  });
}

function rejectExpiredClaim(
  host: Awaited<ReturnType<typeof failReview>>['host'],
  request: Parameters<typeof validateFailedPrewriterTransitionRequest>[0],
) {
  const clock = Date.now;

  try {
    expect(() =>
      host.transitionFailedPrewriter({
        request,
        verifyCurrent: () => {
          Date.now = () => clock() + 3600001;
        },
      }),
    ).toThrow(/ticket or claim differs/u);
  } finally {
    Date.now = clock;
  }
}

function rejectCoercedRequest(request: Parameters<typeof validateFailedPrewriterTransitionRequest>[0]) {
  const invalidId = Object.assign({ ...request }, { recovery_id: null });
  expect(() => validateFailedPrewriterTransitionRequest(invalidId)).toThrow(/request identity/u);
  const journal = request.expectedJournal;
  const invalidVersion = Object.assign({ ...journal }, { digest: [journal.digest] });
  expect(() => validateFailedPrewriterTransitionRequest({ ...request, expectedJournal: invalidVersion })).toThrow(
    /request identity/u,
  );
}

function rejectCoercedTime(receipt: Parameters<typeof validateFailedPrewriterRecoveryReceipt>[0] | null) {
  if (!receipt) throw new Error('missing applied recovery receipt');
  const invalidTime = Object.assign({ ...receipt }, { created_at: [receipt.created_at] });
  expect(() => validateFailedPrewriterRecoveryReceipt(invalidTime)).toThrow(/receipt keys or disposition/u);
}

test('ordinary failed prewriter renews execution only and archives one wave before fresh issuance', async () => {
  const f = await createInitialSourceWorkFixture();

  try {
    const review = await failReview(f);
    checkApprovalBinding(f, review);
    const renew = renewOwner(f, review);
    const { host, ledger, db, identity, id, transition, args, item, failed, stopped } = review;

    withExpiredOwner(f, () => {
      renew();
      const renewed = continuationState(f);
      rejectChangedOwner(renewed, review);
      expect(() => transitionFailedPrewriter(args('status', transition))).toThrow(/recovery has no recorded result/u);
      const plan = transitionFailedPrewriter(args('inspect', transition));

      if (plan.status !== 'failed_prewriter_transition_ready') throw new Error('transition inspection failed');
      rejectCoercedRequest(plan.request);
      rejectExpiredClaim(host, plan.request);
      expect(continuationState(f)).toEqual(renewed);
      const apply = () => transitionFailedPrewriter(args('apply', { ...transition, request: plan.request }));
      db.exec(
        "CREATE TRIGGER deny_wave BEFORE UPDATE ON agent_host_mastra_session_ledger BEGIN SELECT RAISE(ABORT,'fixture rollback'); END",
      );

      try {
        expect(apply).toThrow(/fixture rollback/u);
        expect(continuationState(f)).toEqual(renewed);
        expect(host.readFailedPrewriterRecoveryReceipt(identity, 1)).toBeNull();
      } finally {
        db.exec('DROP TRIGGER deny_wave');
      }

      expect(apply().status).toBe('failed_prewriter_transition_applied');
      rejectCoercedTime(host.readFailedPrewriterRecoveryReceipt(identity, 1));
      const reset = continuationState(f);
      expect(reset.journal.items).toEqual([{ request: item.request, issue_id: null, observation: null }]);
      expect(reset.journal.completed).toEqual(stopped.state.completed);
      expect(reset.work.lease).toEqual(renewed.work.lease);

      const changed = {
        ...plan.request,
        expectedMaintenanceGeneration: plan.request.expectedMaintenanceGeneration + 1,
      };

      expect(() => transitionFailedPrewriter(args('apply', { ...transition, request: changed }))).toThrow(
        /recorded recovery intent differs/u,
      );
      expect(continuationState(f)).toEqual(reset);

      const operations = ['apply', 'status', 'recovery_id', 'nativeSessionHandle'] as const;
      assertProperty(
        fc.property(fc.shuffledSubarray([...operations], { minLength: operations.length }), (order) => {
          const commands = order.map((operation): fc.Command<{ status: string }, typeof review> => ({
            check: () => true,
            toString: () => operation,
            run(model, real) {
              if (operation === 'apply')
                expect(apply()).toMatchObject({ status: model.status, effects_reissued: false });
              else if (operation === 'status')
                expect(transitionFailedPrewriter(real.args('status', transition))).toMatchObject({
                  status: model.status,
                  effects_reissued: false,
                });
              else
                expect(() =>
                  transitionFailedPrewriter(real.args('status', { ...transition, [operation]: 'foreign' })),
                ).toThrow(/recorded recovery intent differs/u);
              expect(continuationState(f)).toEqual(reset);
            },
          }));

          fc.modelRun(() => ({ model: { status: 'failed_prewriter_transition_recorded' }, real: review }), commands);
        }),
        { seed: 20261227, numRuns: 2 },
      );
      db.exec("UPDATE agent_host_failed_prewriter_recovery SET recovery_id='foreign'");

      try {
        expect(() => ledger.retrieveReportedObservation(id, 1, failed)).toThrow(/identity or checksum/u);
        expect(() => host.readHostStateSnapshot(identity)).toThrow(/identity or checksum/u);
      } finally {
        db.query('UPDATE agent_host_failed_prewriter_recovery SET recovery_id=?').run(transition.recovery_id);
      }

      expect(continuationState(f)).toEqual(reset);
      expect(ledger.retrieveReportedObservation(id, 1, failed)?.item.observation).toEqual(failed);
      expect(() => ledger.retrieveReportedObservation(id, 1, { ...failed, agent_id: 'foreign' })).toThrow();
    });
    const next = await advanceInitialSourcePrewriterFixture(f);
    expect(next.state.items[0]?.request.stage_id).toBe('develop_task');
    expect(next.state.completed.at(-1)?.items[0]?.issue_id).not.toBe(failed.issue_id);
    expect(ledger.retrieveReportedObservation(id, 1, failed)?.snapshot).toEqual(next);
    expect(currentJournal(f)).toEqual(next);
  } finally {
    await f.close();
    rmSync(f.root, { recursive: true, force: true });
  }
}, 60000);
