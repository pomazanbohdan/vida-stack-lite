import { SHA256_HEX } from '../contracts/check-primitives.js';
/**
 * Leaf owner for the host-state error class, the 64-hex digest pattern and
 * the maintenance id pattern. The error class and digest pattern moved
 * verbatim from mastra-session-ledger.ts (B-E18aj leaf extraction) so the
 * config payload-boundary modules can import them without the ledger value
 * edge; mastra-session-ledger re-exports both names and every existing
 * importer keeps the identical class and regex identity. The maintenance id
 * pattern moved verbatim from the maintenance-fence leaf (B-E20bz13 SCC
 * segment 3); every importer keeps the identical regex identity.
 * This module is a leaf: it imports nothing.
 */

export class HostStateError extends Error {
  readonly code = 'GAP-HOST-STATE-001';
}

export const hashPattern = SHA256_HEX;

export const maintenanceIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
