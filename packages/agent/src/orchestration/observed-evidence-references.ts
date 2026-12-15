import { isStringValue } from '../contracts/predicate-primitives.js';
const internalReference = /^(?:agent|artifact|history|issue|local|mcp|pr):\/\/[A-Za-z0-9][A-Za-z0-9._~:/#-]*$/;
const relativePath = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*(?:#[A-Za-z0-9._~:/;=-]+)?$/;

/** Native citations are report data. Reject unsafe locators before their observation is committed. */
export function validateObservedEvidenceReferences(references: readonly string[]): void {
  if (!Array.isArray(references) || references.length < 1 || references.length > 64)
    throw new Error('observed evidence references are missing or unbounded');

  for (const reference of references) {
    if (!isStringValue(reference) || reference.length < 1 || reference.length > 512)
      throw new Error('observed evidence reference is invalid');
    const locator = reference.includes('://') ? reference.slice(reference.indexOf('://') + 3) : reference;
    const valid = reference.includes('://') ? internalReference.test(reference) : relativePath.test(reference);

    if (!valid || reference.includes('\\') || locator.split(/[/#]/).some((part) => part === '.' || part === '..'))
      throw new Error('observed evidence reference is not a safe internal citation');
  }
}
