import { isStringValue } from '../contracts/predicate-primitives.js';

const internalReference = /^(?:agent|artifact|history|issue|local|mcp|pr):\/\/[A-Za-z0-9][A-Za-z0-9._~:/#-]*$/;
const relativePath = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*(?:#[A-Za-z0-9._~:/;=-]+)?$/;

function isSafeCitation(reference: string): boolean {
  const separator = reference.indexOf('://');
  const pattern = separator < 0 ? relativePath : internalReference;

  if (!pattern.test(reference) || reference.includes('\\')) return false;
  const locator = separator < 0 ? reference : reference.slice(separator + 3);

  return !locator.split(/[/#]/).some((part) => part === '.' || part === '..');
}

/** Native citations are report data. Reject unsafe locators before their observation is committed. */
export function validateObservedEvidenceReferences(references: readonly string[]): void {
  if (!Array.isArray(references) || references.length < 1 || references.length > 64)
    throw new Error('observed evidence references are missing or unbounded');

  for (const reference of references) {
    if (!isStringValue(reference) || reference.length < 1 || reference.length > 512)
      throw new Error('observed evidence reference is invalid');

    if (!isSafeCitation(reference)) throw new Error('observed evidence reference is not a safe internal citation');
  }
}
