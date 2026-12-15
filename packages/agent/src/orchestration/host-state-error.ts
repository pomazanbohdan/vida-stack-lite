/**
 * Leaf owner for the host-state error class and the 64-hex digest pattern.
 * Both definitions moved verbatim from mastra-session-ledger.ts (B-E18aj
 * leaf extraction) so the config payload-boundary modules can import them
 * without the ledger value edge; mastra-session-ledger re-exports both names
 * and every existing importer keeps the identical class and regex identity.
 * This module is a leaf: it imports nothing.
 */

export class HostStateError extends Error {
  readonly code = 'GAP-HOST-STATE-001';
}

export const hashPattern = /^[a-f0-9]{64}$/;
