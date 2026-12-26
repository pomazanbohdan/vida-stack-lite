import { test } from 'bun:test';
import * as gates from '../helpers/service-operation-handoff-gates.ts';
import * as probe from '../helpers/service-operation-handoff-probe.ts';
import * as validation from '../helpers/service-operation-handoff-validation.ts';
import * as close from '../helpers/service-operation-handoff-close.ts';
import * as commit from '../helpers/service-operation-handoff-commit.ts';
// Fault-only dependency response: no proof is issued and no operation callback runs.
// This validates the caller's missing-result denial, not native gate acceptance.

for (const route of ['handoff', 'reconciliation'] as const) {
  test(`${route} rejects an inert admission response without a custody result`, () => probe.inert(route));
}

for (const route of ['handoff', 'reconciliation', 'reconciliation_unknown'] as const) {
  test(`exclusive ${route} connections preserve SQLite int64 precision before row normalization`, () =>
    gates.integers(route));
}

for (const [title, check] of [
  [
    'reconciliation rejects malformed keys and request digests before verifying or mutating a journal',
    probe.invalidKeys,
  ],
  [
    'handoff rejects malformed prior and new request digests before verifying and preserves its terminal row',
    probe.digests,
  ],
  [
    'handoff and reconciliation reject unbound connections and mismatched database paths before receipt verification',
    validation.paths,
  ],
] as const)
  test(title, check);

for (const route of ['handoff', 'reconciliation'] as const) {
  test(`${route} rejects an absent operation before invoking its receipt verifier`, () => validation.absent(route));
}

for (const [title, check] of [
  [
    'reconciliation rejects schema drift before receipt verification and succeeds after exact restoration',
    validation.reconciliationSchema,
  ],
  [
    'handoff rejects custody schema drift before verification and succeeds after exact restoration',
    validation.handoffSchema,
  ],
] as const)
  test(title, check);

for (const [title, check] of [
  [
    'reconciliation rechecks a gate replaced immediately before its operation callback',
    () => gates.entry('reconciliation'),
  ],
  ['handoff rechecks a gate replaced immediately before its operation callback', () => gates.entry('handoff')],
  ['same-metadata reconciliation rejects a replaced admission gate before receipt or row effects', gates.sameMetadata],
] as const)
  test(title, check);

test(
  'terminal pack custody transfers to one prepared release image with exact lineage and no owner token',
  validation.positive,
);

for (const [title, check] of [
  ['handoff keeps its source-read diagnostic when owned source cleanup also fails', () => close.readFault('handoff')],
  [
    'reconciliation keeps its source-read diagnostic when owned source cleanup also fails',
    () => close.readFault('reconciliation'),
  ],
  [
    'handoff stops before receipt verification when a valid source read cannot close',
    () => close.readFault('handoff', true),
  ],
] as const)
  test(title, check);

for (const [title, check] of [
  [
    'handoff rejects a release owner, a different prior request, and a nonterminal pack row without mutation',
    validation.lineage,
  ],
  ['handoff rejects a missing verifier before touching the exact terminal pack row', probe.missing],
  ['verifier rejection and malformed prepared receipt preserve the terminal pack row', probe.malformed],
] as const)
  test(title, check);

for (const route of ['handoff', 'reconciliation'] as const) {
  for (const failCas of [false, true]) {
    test(`${route} retains ${failCas ? 'CAS and close failures' : 'a close failure after its real CAS'}`, () =>
      close.cas(route, failCas));
  }
}

test('receipt failure retains its cause when closing the real UNKNOWN connection also fails', close.unknown);

for (const operation of ['handoff', 'reconciliation'] as const) {
  test(`${operation} rejects a custody row removed after its real COMMIT`, () => commit.afterCommit(operation));
}

const invalidPersistedHandoffCases = [
  ['retargeted owner kind', 'owner_kind', 'release-pack-worker'],
  ['predecessor owner kind', 'handoff_from_kind', 'release-worker'],
  ['handoff digest', 'handoff_digest', 'invalid'],
  ['absent handoff digest', 'handoff_digest', null],
  ['predecessor request digest', 'handoff_from_request_digest', 'invalid'],
  ['absent predecessor request digest', 'handoff_from_request_digest', null],
  ['predecessor evidence digest', 'handoff_from_evidence_digest', 'invalid'],
  ['absent predecessor evidence digest', 'handoff_from_evidence_digest', null],
  ['predecessor phase', 'handoff_from_phase', 'prepared'],
  ['zero predecessor revision', 'handoff_from_revision', 0],
  ['fractional predecessor revision', 'handoff_from_revision', 0.5],
  ['absent predecessor revision', 'handoff_from_revision', null],
] as const;

for (const [label, column, value] of invalidPersistedHandoffCases) {
  test(`reader rejects a persisted ${label} that breaks handoff lineage`, () => commit.corrupt(label, column, value));
}

test('handoff rolls back when an AFTER UPDATE trigger deletes its CAS row', commit.deletion);

for (const [column, value] of [
  ['evidence_digest', 'a'.repeat(64)],
  ['request_digest', 'a'.repeat(64)],
  ['handoff_digest', 'a'.repeat(64)],
  ['revision', 99],
] as const) {
  test(`handoff rolls back a valid but changed ${column} afterimage`, () => commit.change(column, value));
}

for (const route of ['handoff', 'reconciliation'] as const) {
  test(`${route} gate replacement during an awaited receipt leaves its original row intact`, () =>
    gates.awaited(route));
}
