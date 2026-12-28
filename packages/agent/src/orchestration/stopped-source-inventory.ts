import { exactKeys } from './mastra-session-ledger-codec-primitives.js';
import { isPlainRecord } from '../contracts/public-ingress.js';
import {
  isStringValue,
  isNumberValue,
  isStringArrayValue as isStringArray,
} from '../contracts/predicate-primitives.js';
import { SHA256_HEX } from '../contracts/check-primitives.js';

export type StoppedSourceCandidatePresenceEntry =
  | Readonly<{ path: string; presence: 'present'; sha256: string; size: number }>
  | Readonly<{ path: string; presence: 'absent'; sha256: null; size: null }>;

export interface StoppedSourceCandidatePresence {
  readonly schema: 'StoppedSourceCandidatePresence/v1';
  readonly entries: readonly StoppedSourceCandidatePresenceEntry[];
}

export interface StoppedSourceDriftCandidate {
  readonly schema: 'StoppedSourceDriftCandidate/v1';
  readonly entries: readonly StoppedSourceCandidatePresenceEntry[];
  readonly source_io_ended_at: string;
  readonly terminal_inventory: Readonly<{
    schema: 'StoppedSourceTerminalActorInventory/v1';
    entries: readonly StoppedSourceCandidatePresenceEntry[];
    actors: readonly Readonly<{
      actor_id: string;
      in_scope_paths: readonly string[];
      changed_paths: readonly string[];
    }>[];
  }>;
  readonly external_changes: readonly Readonly<{
    path: string;
    actor_id: string;
    event_ref: string;
    observed_at: string;
    before: StoppedSourceCandidatePresenceEntry;
    terminal: StoppedSourceCandidatePresenceEntry;
    current: StoppedSourceCandidatePresenceEntry;
  }>[];
}

function validPresentMetadata(entry: { sha256?: unknown; size?: unknown }): boolean {
  return (
    isStringValue(entry.sha256) &&
    SHA256_HEX.test(entry.sha256) &&
    Number.isSafeInteger(entry.size) &&
    isNumberValue(entry.size) &&
    entry.size >= 0
  );
}

function allEntries<T>(values: unknown, valid: (entry: unknown) => entry is T): values is readonly T[] {
  if (!Array.isArray(values)) return false;

  for (const entry of values) if (!valid(entry)) return false;

  return true;
}

function validSourcePresenceEntry(entry: unknown): entry is StoppedSourceCandidatePresenceEntry {
  return (
    exactKeys(entry, ['path', 'presence', 'sha256', 'size']) &&
    isStringValue(entry.path) &&
    ((entry.presence === 'present' && validPresentMetadata(entry)) ||
      (entry.presence === 'absent' && entry.sha256 === null && entry.size === null))
  );
}

type StoppedTerminalInventory = StoppedSourceDriftCandidate['terminal_inventory'];

function validStoppedActor(actor: unknown): actor is StoppedTerminalInventory['actors'][number] {
  return (
    exactKeys(actor, ['actor_id', 'changed_paths', 'in_scope_paths']) &&
    isStringValue(actor.actor_id) &&
    isStringArray(actor.changed_paths) &&
    isStringArray(actor.in_scope_paths)
  );
}

function validStoppedTerminal(inventory: unknown): inventory is StoppedTerminalInventory {
  return (
    exactKeys(inventory, ['actors', 'entries', 'schema']) &&
    inventory.schema === 'StoppedSourceTerminalActorInventory/v1' &&
    allEntries(inventory.entries, validSourcePresenceEntry) &&
    allEntries(inventory.actors, validStoppedActor) &&
    inventory.actors.length > 0 &&
    new Set(inventory.actors.map((actor: { readonly actor_id: string }) => actor.actor_id)).size ===
      inventory.actors.length
  );
}

function validStoppedExternalChange(
  change: unknown,
): change is StoppedSourceDriftCandidate['external_changes'][number] {
  return (
    exactKeys(change, ['actor_id', 'before', 'current', 'event_ref', 'observed_at', 'path', 'terminal']) &&
    isStringValue(change.path) &&
    isStringValue(change.actor_id) &&
    isStringValue(change.event_ref) &&
    isStringValue(change.observed_at) &&
    Number.isFinite(Date.parse(change.observed_at)) &&
    [change.before, change.terminal, change.current].every(validSourcePresenceEntry)
  );
}

export function validStoppedInventory(
  candidate: unknown,
): candidate is { entries: readonly StoppedSourceCandidatePresenceEntry[] } {
  return (
    isPlainRecord(candidate) &&
    exactKeys(candidate, [
      'entries',
      'schema',
      ...(candidate.schema === 'StoppedSourceDriftCandidate/v1'
        ? ['external_changes', 'source_io_ended_at', 'terminal_inventory']
        : []),
    ]) &&
    allEntries(candidate.entries, validSourcePresenceEntry)
  );
}

export function validStoppedDriftEvidence(drift: unknown): drift is StoppedSourceDriftCandidate {
  return (
    isPlainRecord(drift) &&
    drift.schema === 'StoppedSourceDriftCandidate/v1' &&
    isStringValue(drift.source_io_ended_at) &&
    Number.isFinite(Date.parse(drift.source_io_ended_at)) &&
    validStoppedTerminal(drift.terminal_inventory) &&
    allEntries(drift.external_changes, validStoppedExternalChange) &&
    validStoppedInventory(drift)
  );
}
