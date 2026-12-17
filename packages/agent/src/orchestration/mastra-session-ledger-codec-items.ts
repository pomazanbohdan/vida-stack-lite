/**
 * Leaf home for the Mastra session ledger codec item/wave parsers (SCC
 * strangler segment 8a-3 dep-blocker inventory, lane B-E20bz47 chunk (b)):
 * parseResearchActivation, parseLedgerItem, parseLedgerItems,
 * parseCompletedWave and parseCompletedWaves moved verbatim (byte-identical
 * bodies, export added where the codec still calls them) from
 * mastra-session-ledger-codec.ts, together with their sole module-local
 * constant itemOptionalKeys. The five form the chunk's mutual closure:
 * parseLedgerItems/parseCompletedWaves map parseLedgerItem/parseCompletedWave,
 * which call parseResearchActivation; the only other repo references are the
 * codec call sites (parseMastraLedgerItem, parseStateFields) reached through
 * the three exports below.
 *
 * Census verdicts: parseResearchActivation consumes exactKeys (primitives
 * leaf, bz44) and validateActivationUse /
 * validateObservedActivationUseWritePlan (research-journal-contract values);
 * parseLedgerItem additionally consumes parseSessionBridgeRequest /
 * parseSessionBridgeObservation (bridge-contract, bz43 leaf-safe verdict
 * re-verified), parseJsonString (primitives),
 * parseWorkflowSessionReservationData (reservation-contract) and
 * validateObservedResearchRecordPlan (rjc). Value-reach proof for the
 * Seg8a-3 cycle gate: the rjc module edge reaches runtime-config,
 * safe-repository-access, research-source-catalog, public-ingress,
 * canonical-json-core and predicate-primitives only; runtime-config's value
 * graph stays inside config/contracts leaves plus maintained-source-inventory
 * (tooling: safe-repository-access type-only, forward-controller-values,
 * predicate-primitives), the project-* receipt chain, product-model ->
 * work-items/catalog (pure literals), host-capability and scoped-source-
 * snapshot (whose host-state/host-state-types edges are type-only and whose
 * remaining value edges are the comparison leaf, contracts and tooling);
 * reservation-contract adds approval-consumption (public-ingress only) and
 * runtime-config's PATH_PROFILE_KEYS. The only import-time side effect in
 * the graph is runtime-config's module-level existsSync stat of
 * package.json (read-only, bz46 precedent note). No ring member (ledger,
 * ISC, packet, recovery, host-state, codec) is value-reached, so no cycle
 * can close through this leaf.
 */
import type { CanonicalJsonValue } from '../contracts/canonical-json-core.js';
import {
  type SessionBridgeObservation,
  type SessionBridgeRequest,
  parseSessionBridgeObservation,
  parseSessionBridgeRequest,
} from './mastra-session-bridge-contract.js';
import {
  validateActivationUse,
  validateObservedActivationUseWritePlan,
  validateObservedResearchRecordPlan,
} from '../research-journal-contract.js';
import { parseWorkflowSessionReservationData } from './workflow-session-reservation-contract.js';
import { exactKeys, parseJsonString } from './mastra-session-ledger-codec-primitives.js';
import type { MastraLedgerItem, MastraSessionLedgerState } from './persistent-session-handoff.js';

const itemOptionalKeys = ['host_reservation', 'research_activation', 'research_normalization'] as const;

function parseResearchActivation(value: unknown): NonNullable<MastraLedgerItem['research_activation']> {
  if (!exactKeys(value, ['use', 'plan'])) throw new Error('Mastra research activation shape is invalid');

  // SAFETY: ledger members are caller-supplied arbitrary values; the validators gate shape and canonical JSON at this boundary.
  return {
    use: validateActivationUse(value.use as CanonicalJsonValue),
    plan: validateObservedActivationUseWritePlan(value.plan as CanonicalJsonValue),
  };
}

export function parseLedgerItem(value: unknown): MastraLedgerItem {
  if (!exactKeys(value, ['request', 'issue_id', 'observation'], itemOptionalKeys))
    throw new Error('Mastra session ledger item shape is invalid');
  const request: SessionBridgeRequest = parseSessionBridgeRequest(value.request);
  const issueId = value.issue_id === null ? null : parseJsonString(value.issue_id, 'Mastra session issue id');

  const observation: SessionBridgeObservation | null =
    value.observation === null ? null : parseSessionBridgeObservation(value.observation);

  const result: MastraLedgerItem = {
    request,
    issue_id: issueId,
    observation,
  };

  if (Object.hasOwn(value, 'host_reservation'))
    Object.assign(result, { host_reservation: parseWorkflowSessionReservationData(value.host_reservation) });

  if (Object.hasOwn(value, 'research_activation'))
    Object.assign(result, { research_activation: parseResearchActivation(value.research_activation) });

  if (Object.hasOwn(value, 'research_normalization')) {
    // SAFETY: ledger members are caller-supplied arbitrary values; validateObservedResearchRecordPlan gates shape and canonical JSON at this boundary.
    Object.assign(result, {
      research_normalization: validateObservedResearchRecordPlan(value.research_normalization as CanonicalJsonValue),
    });
  }

  return result;
}

function parseCompletedWave(value: unknown): MastraSessionLedgerState['completed'][number] {
  if (!exactKeys(value, ['step_id', 'items']) || !Array.isArray(value.items))
    throw new Error('Mastra completed wave shape is invalid');

  return {
    step_id: parseJsonString(value.step_id, 'Mastra completed wave step id'),
    items: value.items.map(parseLedgerItem),
  };
}

export function parseLedgerItems(value: unknown): readonly MastraLedgerItem[] {
  if (!Array.isArray(value)) throw new Error('Mastra session ledger items are invalid');

  return value.map(parseLedgerItem);
}

export function parseCompletedWaves(value: unknown): MastraSessionLedgerState['completed'] {
  if (!Array.isArray(value)) throw new Error('Mastra completed waves are invalid');

  return value.map(parseCompletedWave);
}
