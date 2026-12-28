import { expect, test } from 'bun:test';
import {
  verifyWriterCaptureReceipt,
  type StoppedSourceCaptureReceiptRecord,
} from '../src/orchestration/final-assurance.ts';
import { validStoppedDriftEvidence } from '../src/orchestration/stopped-source-inventory.ts';
import { fixture } from './helpers/stopped-capture-fixture.ts';
import { required } from './helpers/stopped-capture-contracts.ts';

function checkWriterInventory(
  receipt: StoppedSourceCaptureReceiptRecord,
  kind: 'recorded_zero_change' | 'capture_created_partial',
) {
  const candidate = receipt.candidate_snapshot;

  if (!validStoppedDriftEvidence(candidate)) throw new Error('Expected stored v3 drift evidence');
  const terminal = candidate.terminal_inventory;
  const paths = receipt.original_work.binding.implementation_paths;

  const verify = (patch: {
    entries?: readonly unknown[];
    terminal_inventory?: typeof terminal;
    external_changes?: readonly unknown[];
  }) => verifyWriterCaptureReceipt({ ...receipt, candidate_snapshot: { ...candidate, ...patch } }, paths);

  const accepted = required(verify({}), 'Valid writer correction');
  expect(accepted.correctionKind).toBe(kind);
  expect(Object.isFrozen(accepted.beforeimageEntries)).toBe(true);
  expect(verify({ entries: [...candidate.entries, candidate.entries[0]!] })).toBeNull();
  expect(
    verify({ terminal_inventory: { ...terminal, entries: [...terminal.entries, terminal.entries[0]!] } }),
  ).toBeNull();
  expect(verify({ terminal_inventory: { ...terminal, actors: [...terminal.actors, terminal.actors[0]!] } })).toBeNull();

  expect(verify({ entries: new Array(candidate.entries.length) })).toBeNull();
  const actors = terminal.actors.map((actor) => ({ ...actor, in_scope_paths: new Array<string>(paths.length) }));
  expect(verify({ terminal_inventory: { ...terminal, actors } })).toBeNull();

  if (kind === 'capture_created_partial') {
    const changes = candidate.external_changes;
    expect(changes.length).toBeGreaterThan(0);
    expect(verify({ external_changes: changes.map(({ event_ref: _ref, ...entry }) => entry) })).toBeNull();
    expect(verify({ external_changes: changes.map((entry) => ({ ...entry, actor_id: null })) })).toBeNull();
  }
}

test('writer correction rejects duplicate paths, repeated actors and incomplete external evidence', async () => {
  for (const drift of [false, true]) {
    const f = await fixture({ readonlyPaths: ['AGENTS.md'] });

    try {
      const capture = f.captureInput({ containedReviews: false, drift, recordedFailure: !drift });
      const { operation, verifyCurrent } = capture;
      f.store.captureStoppedSourceObservation({ ...operation, verifyCurrent });
      const action = required(operation.observation, 'Writer observation').action_id;
      const receipt = f.store.readStoppedSourceCaptureReceipt(f.identity, operation.attempt, action);
      checkWriterInventory(
        required(receipt, 'Stored capture'),
        drift ? 'capture_created_partial' : 'recorded_zero_change',
      );
    } finally {
      await f.close();
    }
  }
}, 60000);
