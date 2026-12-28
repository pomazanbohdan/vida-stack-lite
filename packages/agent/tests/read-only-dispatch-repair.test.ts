import { expect, test } from 'bun:test';
import path from 'node:path';
import {
  planReadOnlyDispatchRepair,
  applyReadOnlyDispatchRepair,
  isActivationEvidence,
} from '../bin/read-only-dispatch-repair.ts';
import { canonicalJson, canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { loadProjectSetContext } from '../src/config/project-context.ts';
import { buildReadOnlyDispatchRepairPlan } from '../src/orchestration/read-only-dispatch-repair.ts';
import { isObjectValue, isStringValue } from '../src/contracts/predicate-primitives.ts';
import { copyFileSync, writeFileSync } from 'node:fs';
import {
  withRepair,
  completedObservation,
  replaceHostRow,
  replaceJournalRow,
  readRepairRows,
  repairSnapshot,
  addPersistedActivation,
  hostRows,
  allRows,
} from './helpers/dispatch-repair-fixture.ts';
import { callWithUntrustedArguments } from './helpers/untrusted-call.ts';

function applyPlan(
  current: Parameters<typeof planReadOnlyDispatchRepair>[0],
  plan: ReturnType<typeof planReadOnlyDispatchRepair>,
) {
  return applyReadOnlyDispatchRepair({ database: current.database, current, plan });
}

const syntaxRequest = {
  repairId: 'syntax-fixture',
  workId: 'repair-fixture',
  attempt: 1,
  actionId: 'a'.repeat(64),
  issueId: 'issue',
  nativeHandle: 'native',
  actor: 'fixture-operator',
  timestamp: '2026-10-15T00:00:00.000Z',
  projectIds: [],
};

test('read-only repair rejects invalid opaque dispatch identities before the project-set guard', () => {
  const unexpectedCoercion = {
    toString() {
      throw new Error('unexpected ID coercion');
    },
  };

  for (const field of ['repairId', 'workId', 'actionId'] as const) {
    for (const value of [undefined, null, [syntaxRequest[field]], unexpectedCoercion]) {
      expect(() => {
        callWithUntrustedArguments(buildReadOnlyDispatchRepairPlan, [{ ...syntaxRequest, [field]: value }]);
      }).toThrow('vida read-only dispatch repair: repair request invalid');
    }
  }

  for (const field of ['issueId', 'nativeHandle']) {
    for (const value of [undefined, null, false, 1, {}, [], '', 'x'.repeat(257), '😀'.repeat(128) + 'x']) {
      expect(() => {
        callWithUntrustedArguments(buildReadOnlyDispatchRepairPlan, [{ ...syntaxRequest, [field]: value }]);
      }).toThrow('vida read-only dispatch repair: repair request invalid');
    }
  }
});

test('read-only repair accepts bounded opaque identity syntax before the project-set guard', () => {
  for (const field of ['issueId', 'nativeHandle']) {
    for (const value of ['x', 'x'.repeat(256), '😀'.repeat(128), ' ', '\u0000']) {
      expect(() => {
        callWithUntrustedArguments(buildReadOnlyDispatchRepairPlan, [{ ...syntaxRequest, [field]: value }]);
      }).toThrow('vida read-only dispatch repair: project set must be exact sorted unique IDs');
    }
  }
});

test('activation evidence type guard accepts an exact sealed image and rejects malformed evidence', () =>
  withRepair((value) => {
    const { use, plan } = addPersistedActivation(value);
    const evidence = { use, plan };
    expect(isActivationEvidence(evidence)).toBe(true);
    expect(isActivationEvidence({ ...evidence, extra: true })).toBe(false);
    expect(isActivationEvidence({ use: { ...use, digest: '0'.repeat(64) }, plan })).toBe(false);
    expect(isActivationEvidence({ use, plan: { ...plan, digest: '0'.repeat(64) } })).toBe(false);
  }));

test('read-only repair admits only persisted activation evidence bound to its released issue', () =>
  withRepair((value) => {
    const persisted = addPersistedActivation(value);
    const plan = planReadOnlyDispatchRepair(value.input);
    expect(plan.prior_activation).toEqual({ use: persisted.use, plan: persisted.plan });

    const foreignIssueId = '10000000-0000-4000-8000-000000000099';

    const foreignBinding = {
      ...persisted.state,
      items: persisted.state.items.map((item) => {
        if (item.request.action_id !== value.input.actionId) return item;
        const activation = item.research_activation!;
        const binding = { ...activation.plan.binding, issue_id: foreignIssueId };
        const { digest: _previousDigest, ...planBody } = activation.plan;
        const plan = { ...planBody, binding, digest: canonicalJsonDigest({ ...planBody, binding }) };

        return { ...item, research_activation: { ...activation, plan } };
      }),
    };

    replaceJournalRow(value, 9, foreignBinding);
    expect(() => planReadOnlyDispatchRepair(value.input)).toThrow(/one exact unobserved read-only issue is required/);

    replaceJournalRow(value, 9, persisted.state);

    const { digest: _previousDigest, ...alternateUseBody } = {
      ...persisted.use,
      use_id: 'fixture-other-research-use',
    };

    const alternateUse = { ...alternateUseBody, digest: canonicalJsonDigest(alternateUseBody) };
    writeFileSync(persisted.historyFile, `${canonicalJson(alternateUse)}\n`);
    expect(() => planReadOnlyDispatchRepair(value.input)).toThrow(/one exact unobserved read-only issue is required/);

    writeFileSync(persisted.historyFile, `${canonicalJson(persisted.use)}\n${canonicalJson(alternateUse)}\n`);
    expect(planReadOnlyDispatchRepair(value.input).prior_activation).toEqual({
      use: persisted.use,
      plan: persisted.plan,
    });
    writeFileSync(persisted.historyFile, `${canonicalJson(persisted.use)}\n${canonicalJson(persisted.use)}\n`);
    expect(() => planReadOnlyDispatchRepair(value.input)).toThrow(/one exact unobserved read-only issue is required/);
    writeFileSync(persisted.historyFile, `${canonicalJson(persisted.use)}\n{\n`);
    expect(() => planReadOnlyDispatchRepair(value.input)).toThrow(/one exact unobserved read-only issue is required/);
  }));

test('read-only repair context handoff preserves plan bytes and refuses forged or mismatched contexts', () =>
  withRepair((value, makeFixtureRoot) => {
    const { projectContext, snapshot } = repairSnapshot(value);
    const input = { ...value.input, snapshot };
    const config = input.config;

    if (config.schema !== 'AgentRuntimeConfig/v1') throw new Error('Fixture requires a v1 runtime config');
    const expected = planReadOnlyDispatchRepair(value.input);
    expect(buildReadOnlyDispatchRepairPlan(input)).toEqual(expected);
    expect(buildReadOnlyDispatchRepairPlan({ ...input, projectContext })).toEqual(expected);
    expect(() => buildReadOnlyDispatchRepairPlan({ ...input, projectContext: { ...projectContext } })).toThrow(
      /project context must be issued/,
    );
    expect(() =>
      buildReadOnlyDispatchRepairPlan({
        ...input,
        projectContext,
        config: { ...config, repository: { ...config.repository, title: 'changed title' } },
      }),
    ).toThrow(/repair project context differs/);
    copyFileSync(
      path.join(value.repositoryRoot, 'AGENT.sidecar.md'),
      path.join(value.repositoryRoot, 'packages/codex/AGENT.sidecar.md'),
    );

    const otherProjects = loadProjectSetContext(
      value.repositoryRoot,
      input.config,
      input.config.repository.repository_id,
      ['agent', 'codex'],
    );

    expect(() => buildReadOnlyDispatchRepairPlan({ ...input, projectContext: otherProjects })).toThrow(
      /repair project context differs/,
    );
    const foreignRoot = makeFixtureRoot();

    const foreignContext = loadProjectSetContext(
      foreignRoot,
      input.config,
      input.config.repository.repository_id,
      input.projectIds,
    );

    expect(() => buildReadOnlyDispatchRepairPlan({ ...input, projectContext: foreignContext })).toThrow(
      /resolved path profile identity is invalid/,
    );

    for (const projectIds of [[], ['agent', 'agent'], ['codex', 'agent']])
      expect(() => buildReadOnlyDispatchRepairPlan({ ...input, projectContext, projectIds })).toThrow(
        /project set must be exact sorted unique IDs/,
      );
    expect(readRepairRows(value.database)).toEqual([]);
  }));

test('read-only repair context handoff reuses its planning epoch while fenced commit rejects disk drift', () =>
  withRepair((value) => {
    const { projectContext, snapshot } = repairSnapshot(value);
    const input = { ...value.input, snapshot };
    const expected = buildReadOnlyDispatchRepairPlan(input);
    writeFileSync(
      path.join(value.repositoryRoot, 'agent-runtime.config.v1.yaml'),
      canonicalJson({
        ...input.config,
        repository: { ...input.config.repository, title: 'changed planning epoch' },
      }),
    );
    const plan = buildReadOnlyDispatchRepairPlan({ ...input, projectContext });
    expect(plan).toEqual(expected);
    expect(() => buildReadOnlyDispatchRepairPlan(input)).toThrow(/runtime config snapshot is stale or forged/);
    expect(() => applyPlan(value.input, plan)).toThrow(/work authority differs/);
    expect(readRepairRows(value.database)).toEqual([]);
  }));

test('read-only dispatch repair binds old unknown issue and idempotently prepares one generation', () =>
  withRepair((value) => {
    const plan = planReadOnlyDispatchRepair(value.input);
    expect(plan.prior_outcome).toBe('unknown');
    expect(plan.logical_action_id).toBe(value.input.actionId);
    expect(plan.dispatch_action_id).not.toBe(value.input.actionId);
    expect(plan.replacement_generation).toBe(1);

    const before = hostRows(value.database);

    expect(applyPlan(value.input, plan)).toEqual(plan);
    expect(hostRows(value.database)).toEqual(before);
    const firstRepairRows = readRepairRows(value.database);
    expect(firstRepairRows).toHaveLength(1);
    expect(applyPlan(value.input, plan)).toEqual(plan);
    expect(hostRows(value.database)).toEqual(before);
    expect(readRepairRows(value.database)).toEqual(firstRepairRows);

    class NativeReceiptWrapper {}

    const receiptStatement = value.database.query(
      'SELECT payload,digest FROM agent_host_readonly_dispatch_repair WHERE workspace_id=? AND work_id=? AND attempt=? AND logical_action_id=? AND generation=?',
    );

    receiptStatement.as(NativeReceiptWrapper);

    try {
      expect(() => applyPlan(value.input, plan)).toThrow('existing read-only dispatch repair generation differs');
      expect(readRepairRows(value.database)).toEqual(firstRepairRows);
    } finally {
      receiptStatement.as(Object);
    }

    const storedRow = firstRepairRows[0];

    if (
      !isObjectValue(storedRow) ||
      storedRow === null ||
      !('payload' in storedRow) ||
      !isStringValue(storedRow.payload) ||
      !('digest' in storedRow) ||
      !isStringValue(storedRow.digest)
    )
      throw new Error('persisted read-only dispatch repair row is malformed');
    const key = [value.input.workspaceId, value.input.workId, value.input.attempt, value.input.actionId] as const;

    for (const corrupted of [
      { column: 'payload', value: 'conflicting payload' },
      { column: 'digest', value: 'conflicting digest' },
      { column: 'payload', value: new Uint8Array([0]) },
      { column: 'digest', value: new Uint8Array([0]) },
    ] as const) {
      const changed = value.database
        .query(
          `UPDATE agent_host_readonly_dispatch_repair SET ${corrupted.column}=? WHERE workspace_id=? AND work_id=? AND attempt=? AND logical_action_id=? AND generation=1`,
        )
        .run(corrupted.value, ...key);

      expect(changed.changes).toBe(1);
      const conflictingRows = readRepairRows(value.database);
      expect(() => applyPlan(value.input, plan)).toThrow('existing read-only dispatch repair generation differs');
      expect(hostRows(value.database)).toEqual(before);
      expect(readRepairRows(value.database)).toEqual(conflictingRows);
      expect(
        value.database
          .query(
            'UPDATE agent_host_readonly_dispatch_repair SET payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=? AND logical_action_id=? AND generation=1',
          )
          .run(storedRow.payload, storedRow.digest, ...key).changes,
      ).toBe(1);
      expect(readRepairRows(value.database)).toEqual(firstRepairRows);
    }
  }));

test('read-only dispatch repair rejects a correctly digested plan from another maintenance generation before publication', () =>
  withRepair((value) => {
    const currentPlan = planReadOnlyDispatchRepair(value.input);
    expect(currentPlan.maintenance_generation).toBe(0);
    const { digest: _digest, ...currentBody } = currentPlan;
    const staleGenerationBody = { ...currentBody, maintenance_generation: 1 };

    const staleGenerationPlan = {
      ...staleGenerationBody,
      digest: canonicalJsonDigest(staleGenerationBody),
    };

    const before = allRows(value.database);

    expect(() => applyPlan(value.input, staleGenerationPlan)).toThrow(/maintenance generation is stale or missing/);
    expect(allRows(value.database)).toEqual(before);
  }));

test('read-only dispatch repair validates caller config before plan digest without recording', () =>
  withRepair((value) => {
    const plan = planReadOnlyDispatchRepair(value.input);
    let digestReads = 0;

    const staleConfigPlan = {
      ...plan,
      config_digest: '0'.repeat(64),
      get digest(): string {
        digestReads++;
        throw new Error('A mismatched config must not evaluate the plan digest');
      },
    };

    const message = 'vida read-only dispatch repair: repair plan digest or current configuration invalid';
    expect(() => applyPlan(value.input, staleConfigPlan)).toThrow(message);
    expect(digestReads).toBe(0);
    expect(() => applyPlan(value.input, { ...plan, digest: '0'.repeat(64) })).toThrow(message);
    expect(readRepairRows(value.database)).toEqual([]);
  }));

test('read-only dispatch repair denies stale report and source/config drift', () =>
  withRepair((value) => {
    const plan = planReadOnlyDispatchRepair(value.input);

    const changed = {
      ...value.state,
      items: value.state.items.map((item, index) =>
        index === 1
          ? { ...item, observation: completedObservation(value.input.actionId, '10000000-0000-4000-8000-000000000002') }
          : item,
      ),
    };

    replaceJournalRow(value, 10, changed);
    expect(() => applyPlan(value.input, plan)).toThrow(/state compare-and-swap conflict/);
    replaceJournalRow(value, 9, value.state);

    const drift = {
      ...value.state,
      items: value.state.items.map((item, index) =>
        index === 1 ? { ...item, request: { ...item.request, config_digest: 'f'.repeat(64) } } : item,
      ),
    };

    replaceJournalRow(value, 10, drift);
    expect(() => planReadOnlyDispatchRepair(value.input)).toThrow(/source or configuration binding differs/);
    replaceJournalRow(value, 9, value.state);
    writeFileSync(path.join(value.repositoryRoot, 'AGENT.sidecar.md'), 'Changed declared fixture source.\n');
    expect(() => applyPlan(value.input, plan)).toThrow(/declared source drift/);
    expect(() => planReadOnlyDispatchRepair(value.input)).toThrow(/declared source drift/);
    expect(readRepairRows(value.database)).toEqual([]);
  }));

test('read-only dispatch repair denies a pending request whose workflow has no configured assignment', () =>
  withRepair((value) => {
    const missingWorkflowState = {
      ...value.state,
      items: value.state.items.map((item, index) =>
        index === 1 ? { ...item, request: { ...item.request, workflow_id: 'missing-workflow' } } : item,
      ),
    };

    replaceJournalRow(value, 10, missingWorkflowState);

    const beforeRejectedPlan = allRows(value.database);

    expect(() => planReadOnlyDispatchRepair(value.input)).toThrow(
      'vida read-only dispatch repair: issued assignment is not configured cooperative read-only work',
    );
    expect(allRows(value.database)).toEqual(beforeRejectedPlan);
  }));

test('read-only dispatch repair commit rejects work, shared-ledger and journal CAS drift without recording', () => {
  for (const changed of ['work', 'ledger', 'journal'] as const) {
    withRepair((value) => {
      const plan = planReadOnlyDispatchRepair(value.input);

      if (changed === 'work') {
        const changedWork = {
          ...value.work,
          revision: 2,
          lifecycle: { ...value.work.lifecycle, revision: 2 },
          execution: { ...value.work.execution, input_digest: '7'.repeat(64) },
        };

        replaceHostRow(value, 'work', 2, changedWork);
      } else if (changed === 'ledger') {
        const changedLedger = { ...value.ledger, revision: 3, open_generation: 2 };
        replaceHostRow(value, 'ledger', 3, changedLedger);
      } else {
        const changedJournal = { ...value.state, step_id: 'changed-wave' };
        replaceJournalRow(value, 10, changedJournal);
      }

      const beforeRejectedApply = allRows(value.database);

      expect(() => applyPlan(value.input, plan)).toThrow(/state compare-and-swap conflict/);
      expect(allRows(value.database)).toEqual(beforeRejectedApply);
    });
  }
});

test('read-only dispatch repair requires the original owner to be cooperatively paused', () =>
  withRepair((value) => {
    const activeWork = {
      ...value.work,
      revision: 2,
      lifecycle: { ...value.work.lifecycle, revision: 2 },
      execution: { ...value.work.execution, status: 'active' as const },
    };

    replaceHostRow(value, 'work', 2, activeWork);
    expect(() => planReadOnlyDispatchRepair(value.input)).toThrow(/cooperatively paused/);
    expect(readRepairRows(value.database)).toEqual([]);
  }));

test('read-only dispatch repair rejects a well-formed but foreign native session handle', () =>
  withRepair((value) => {
    const wrongHandleInput = { ...value.input, nativeHandle: 'fixture-foreign-native-session' };
    expect(() => planReadOnlyDispatchRepair(wrongHandleInput)).toThrow(/exact owner-attributed released ticket/);
    expect(readRepairRows(value.database)).toEqual([]);
  }));

test('read-only dispatch repair denies started and uncertain Host assignments', () => {
  for (const status of ['started', 'uncertain'] as const) {
    withRepair((value) => {
      const unresolvedAttempt = {
        assignment_id: canonicalJsonDigest({
          binding: value.work.binding,
          run_id: value.work.execution.run_id,
          input_digest: value.work.execution.input_digest,
          stage_id: 'research_parallel',
          assignment_index: 1,
        }),
        attempt_id: '',
        request_digest: 'c'.repeat(64),
        stage_id: 'research_parallel',
        assignment_index: 1,
        lease: {
          ticket_id: 'fixture-released-ticket',
          thread_id: value.input.nativeHandle,
          generation: 1,
        },
        status,
        result: null,
        result_digest: null,
        previous_attempt_id: null,
        reconciliation: null,
        correction_generation: 0,
        correction_authorization: null,
      };

      unresolvedAttempt.attempt_id = canonicalJsonDigest({
        assignment_id: unresolvedAttempt.assignment_id,
        request_digest: unresolvedAttempt.request_digest,
        lease: unresolvedAttempt.lease,
        previous_attempt_id: null,
      });

      const unresolvedWork = {
        ...value.work,
        revision: 2,
        lifecycle: { ...value.work.lifecycle, revision: 2 },
        execution: { ...value.work.execution, assignment_attempts: [unresolvedAttempt] },
      };

      replaceHostRow(value, 'work', 2, unresolvedWork);
      expect(() => planReadOnlyDispatchRepair(value.input)).toThrow(/paused work authority or scoped source changed/);
      expect(readRepairRows(value.database)).toEqual([]);
    });
  }
});

test('read-only dispatch repair rejects a different actor for an already recorded generation', () =>
  withRepair((value) => {
    const firstPlan = planReadOnlyDispatchRepair(value.input);
    expect(applyPlan(value.input, firstPlan)).toEqual(firstPlan);
    const before = readRepairRows(value.database);
    const secondInput = { ...value.input, actor: 'fixture-other-operator' };
    const secondPlan = planReadOnlyDispatchRepair(secondInput);
    expect(secondPlan.repair_id).toBe(firstPlan.repair_id);
    expect(() => applyPlan(secondInput, secondPlan)).toThrow(/existing read-only dispatch repair generation differs/);
    expect(readRepairRows(value.database)).toEqual(before);
  }));

// The ledger schema binds release identity fields to the ticket; resources remain
// independently validated so the owner-provenance guard can reject a foreign set.
test('read-only dispatch repair rejects a released owner with foreign release provenance', () =>
  withRepair((value) => {
    const ledger = {
      ...value.ledger,
      revision: 3,
      operations: value.ledger.operations.map((operation) => ({ ...operation, resources: ['file:other.txt'] })),
    };

    replaceHostRow(value, 'ledger', 3, ledger);
    expect(() => planReadOnlyDispatchRepair(value.input)).toThrow(/released owner provenance differs/);
    expect(readRepairRows(value.database)).toEqual([]);
  }));
