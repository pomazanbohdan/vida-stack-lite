import { expect } from 'bun:test';
import { expectAsyncReturned, expectReturned } from './expect-rejection.ts';
import {
  createTaskSourceHostFixture,
  requireHostState,
  trustedTaskSourcePolicyDecision,
} from './task-source-host-fixture.ts';
import { canonicalJsonDigest, isPlainRecord } from '../../src/contracts/public-ingress.ts';
import {
  parseTaskSourceResourceTransitionReceipt,
  type JoinedPreparedOperationRow,
} from '../../src/orchestration/task-source-resource-transition.ts';
import { withFixtureCleanup } from './host-state-test-shared.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';

export type Host = ReturnType<typeof createTaskSourceHostFixture>;

type Options = {
  retainedResources?: readonly string[];
  queued?: boolean;
  rotate?: boolean;
  operation?: 'propose-create' | 'propose-adopt';
};

export async function withHost<T>(body: (f: Host) => Promise<T>, options: Options = {}): Promise<T> {
  const deadline = performance.now() + 5_000;

  const f = createTaskSourceHostFixture({
    retainedResources: options.retainedResources ?? [],
    policyVerifier: async ({ request }) => trustedTaskSourcePolicyDecision(request),
  });

  let completed = false;

  return withFixtureCleanup(async () => {
    const result = await body(f);
    expect(performance.now()).toBeLessThan(deadline);
    completed = true;

    return result;
  }, [
    () => {
      const state = options.queued ? 'reserved' : 'issued';
      f.close(false, completed ? state + ' proposal without observation; no replay' : 'failed');

      if (performance.now() >= deadline) throw new Error('Resource fixture cleanup exhausted its deadline');
    },
  ]);
}

export function transitionRows(f: Host) {
  return f.database
    .query<{ payload: string; digest: string }, [string, string]>(
      'SELECT payload,digest FROM agent_host_task_source_resource_transition WHERE workspace_id=? AND operation_id=?',
    )
    .all(f.store.workspaceId, f.request.operation_id);
}

export function readReceipt(rows: ReturnType<typeof transitionRows>) {
  expect(rows).toHaveLength(1);
  const candidate: unknown = JSON.parse(rows[0]!.payload);
  const receipt = expectReturned(() => parseTaskSourceResourceTransitionReceipt(candidate));
  expect(rows[0]!.digest).toBe(canonicalJsonDigest(receipt));

  return receipt;
}

export function preparedRow(f: Host) {
  return f.database
    .query<JoinedPreparedOperationRow, [string, string]>(
      'SELECT workspace_id,operation_id,request_id,request_digest,revision,payload,digest FROM agent_host_task_source_binding_operation WHERE workspace_id=? AND operation_id=?',
    )
    .get(f.store.workspaceId, f.request.operation_id);
}

async function prepareTransition(f: Host, options: Options) {
  if (options.rotate) f.rotateOwnerReservation();

  if (options.queued) f.seedPeerReservation();
  const request = { ...f.request, operation: options.operation ?? f.request.operation };
  expectReturned(() =>
    f.store.prepareTaskSourceBindingOperation({
      request,
      identity: f.identity,
      verifyCurrent: f.trustedVerifyCurrent,
    }),
  );
  const before = expectReturned(() => f.store.readHostStateSnapshot(f.identity));
  requireHostState(before);

  const issued = await expectAsyncReturned(() =>
    f.store.issueTaskSourceBindingOperation({ request, identity: f.identity }),
  );

  expect(issued.status).toBe(options.queued ? 'queued' : 'issued');
  const after = expectReturned(() => f.store.readHostStateSnapshot(f.identity));
  requireHostState(after);

  const receipt = readReceipt(transitionRows(f));
  const row = preparedRow(f);

  if (!row || !isStringValue(row.payload)) throw new Error('Native prepared row is missing');
  const operation: unknown = JSON.parse(row.payload);

  if (!isPlainRecord(operation)) throw new Error('Native prepared operation is not a record');

  return {
    f,
    row,
    receipt,
    operation,
    input: {
      request,
      prepared_state_version: receipt.prepared_state_version,
      authority: operation.authority,
      before,
      nextWork: after.work,
      nextLedger: after.ledger,
      additions: receipt.added_resources,
    },
  };
}

export type Transition = Awaited<ReturnType<typeof prepareTransition>>;

export async function withResourceTransitionFixture(body: (context: Transition) => void, options: Options = {}) {
  await withHost(async (f) => body(await prepareTransition(f, options)), options);
}

// Only data leaves the closed native fixture. Each pure check gets its own copy.
let baseline: Promise<Pick<Transition, 'receipt' | 'input'>> | undefined;

export async function snapshot() {
  baseline ??= withHost(async (f) => {
    const { receipt, input } = await prepareTransition(f, {});

    return { receipt, input };
  });

  return structuredClone(await baseline);
}
