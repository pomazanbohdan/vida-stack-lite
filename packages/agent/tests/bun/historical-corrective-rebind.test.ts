import { test } from 'bun:test';
import { registerRuntimeConfigFixtureCleanup } from '../helpers/runtime-config-rebind-fixture.ts';
import {
  verifyCliSuccessor,
  verifyStaleReentry,
  verifySupersededPlan,
} from '../helpers/historical-corrective-rebind-cli.ts';
import { packetJoinScenario } from '../helpers/historical-corrective-rebind-packet.ts';
import { verifySchemaSuccessor, verifyRebindBranch } from '../helpers/historical-corrective-rebind-planes.ts';
import { verifyRetainedProof } from '../helpers/historical-corrective-rebind-owner.ts';
import { verifyReacquisition } from '../helpers/historical-corrective-rebind-successor.ts';
import { verifySettledWriter } from '../helpers/historical-corrective-rebind-writer.ts';
import { verifyDeniedEntries } from '../helpers/historical-corrective-rebind-probe.ts';

registerRuntimeConfigFixtureCleanup();

test(
  'A2 S-D tester generation-0: successor, reacquisition, prepare and authorize under B',
  verifyReacquisition,
  180_000,
);

test(
  'A2 S-D2-write settled gen-1: lineage join at journal read, prepare and archive comparator',
  verifySettledWriter,
  180_000,
);

test('A2 probe: entry-denied shapes deny at the successor transaction without CAS write', verifyDeniedEntries, 180_000);

test(
  'A2 CLI --correct: single invocation completes successor+authorize; stale pre-successor version denies before commit',
  verifyCliSuccessor,
  180_000,
);

test(
  'A2 stale-inventory CLI: guard joins via successor receipt; re-entry with pre-successor journal version authorizes',
  verifyStaleReentry,
  180_000,
);

test('A2 packet join: A planning items pass CLI packet check (differing stale inventory); writer issues', async () => {
  await packetJoinScenario(true);
}, 240_000);

test('A2 packet join: A planning items pass CLI packet check (equal inventory); writer issues', async () => {
  await packetJoinScenario(false);
}, 240_000);

test(
  'A2 PLAN supersede: successor-joined prepare retires A-derived implementation_policy ref',
  verifySupersededPlan,
  180_000,
);

test(
  'A2 S-K schema/code-only: successor moves code+schema planes under unchanged configuration',
  verifySchemaSuccessor,
  180_000,
);

test(
  'A2 rebind branch: successor moves config+code+schema under closed_config_rebind_proven',
  verifyRebindBranch,
  180_000,
);

test(
  'A2 B-1 owner-shaped: genuine retained Source-delivery proof accepted by trusted verifier; wrong-formula and tampered plans denied',
  verifyRetainedProof,
  180_000,
);
