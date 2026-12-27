import { expect } from 'bun:test';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicCliFixturePhaseMarker } from './public-cli-fixture-runner.ts';
import { containedControllerFixture, type ContainedControllerFixture } from '../contained-controller-fixture.ts';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { type ExecutionBudget } from './stopped-capture-contracts.ts';

function caseBudgetValue(): ExecutionBudget {
  if (!caseBudget) throw new Error('Contained controller case budget is unavailable.');

  return caseBudget;
}

const bundle = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

let containedPackage: ContainedControllerFixture | undefined;
let containedPreparationFailure: { error: unknown } | undefined;
const cleanupHookOptions = { timeout: 15000 };
let caseBudget: ExecutionBudget | undefined;
let containedCasesInFlight = 0;
let deferFixtureCleanup = false;
let activeConsumerRoots: string[] = [];
const successfulConsumerRoots: string[] = [];
const retainedConsumerRoots: string[] = [];
const phaseReceipt = process.env.VIDA_STOPPED_SOURCE_PHASE_LOG;
const markPhase = phaseReceipt === undefined ? undefined : createPublicCliFixturePhaseMarker(phaseReceipt);

function candidateBindingValue(): string {
  if (!containedPackage?.binding) throw new Error('Contained controller binding is unavailable.');

  return containedPackage.binding;
}

function ensureContainedPackage(prepare = containedControllerFixture): ContainedControllerFixture {
  if (containedPreparationFailure) throw containedPreparationFailure.error;

  if (!containedPackage) {
    try {
      containedPackage = prepare(bundle);
    } catch (error) {
      containedPreparationFailure = { error };
      throw error;
    }
  }

  return containedPackage;
}

function ownCaptureCase(body: () => Promise<void>, sourceOnly: boolean) {
  const ownedBody = async () => {
    if (!sourceOnly && containedPreparationFailure) throw containedPreparationFailure.error;
    containedCasesInFlight += 1;

    const priorDeferCleanup = deferFixtureCleanup,
      priorActiveRoots = activeConsumerRoots,
      caseRoots: string[] = [];

    deferFixtureCleanup = true;
    activeConsumerRoots = caseRoots;

    try {
      let primaryFailure: unknown;
      let hasPrimaryFailure = false;

      try {
        await body();
      } catch (error) {
        primaryFailure = error;
        hasPrimaryFailure = true;
      }

      let cleanupFailure: unknown;
      let hasCleanupFailure = false;

      try {
        if (!sourceOnly) ensureContainedPackage().assertUnchanged();
      } catch (error) {
        cleanupFailure = error;
        hasCleanupFailure = true;
      }

      const keep = hasPrimaryFailure || hasCleanupFailure || (!sourceOnly && ensureContainedPackage().retained);

      if (keep) {
        if (!sourceOnly && (hasCleanupFailure || ensureContainedPackage().retained)) ensureContainedPackage().retain();
        retainedConsumerRoots.push(...caseRoots);

        for (const root of caseRoots) console.warn('Failed or uncertain consumer fixture retained: ' + root);
      } else {
        successfulConsumerRoots.push(...caseRoots);
      }

      if (hasPrimaryFailure && hasCleanupFailure)
        throw new AggregateError([primaryFailure, cleanupFailure], 'Test body and package custody check both failed.');

      if (hasPrimaryFailure) throw primaryFailure;

      if (hasCleanupFailure) throw cleanupFailure;
    } finally {
      containedCasesInFlight -= 1;
      deferFixtureCleanup = priorDeferCleanup;
      activeConsumerRoots = priorActiveRoots;
    }
  };

  return ownedBody;
}

function prepareContainedCase() {
  const fixturePackage = ensureContainedPackage();
  caseBudget = fixturePackage.caseBudget();
  fixturePackage.assertUnchanged();
  caseBudgetValue().remaining();
}

function closeCaptureSuite() {
  if (containedCasesInFlight > 0) {
    containedPackage?.retain();

    for (const root of activeConsumerRoots) console.warn('Timed-out consumer fixture retained: ' + root);

    for (const root of successfulConsumerRoots)
      console.warn('Consumer fixture retained while a case is in flight: ' + root);

    return containedPackage?.close();
  }

  if (retainedConsumerRoots.length > 0) {
    containedPackage?.retain();

    for (const root of retainedConsumerRoots) console.warn('Consumer fixture retained for failure review: ' + root);
  }

  return (async () => {
    for (const [index, root] of successfulConsumerRoots.entries()) {
      try {
        await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      } catch (error) {
        containedPackage?.retain();
        console.error('Successful consumer fixture cleanup failed; retained: ' + root, error);

        for (const pendingRoot of successfulConsumerRoots.slice(index + 1))
          console.warn('Consumer fixture cleanup not attempted; retained: ' + pendingRoot);
        throw error;
      }
    }

    await containedPackage?.close();
  })();
}

function copiedRun(args: string[]) {
  if (!containedPackage) throw new Error('Contained controller fixture is unavailable.');
  const result = containedPackage.run(args, caseBudgetValue());

  if (!isRecord(result.payload)) throw new Error('Contained run payload is not a JSON object.');

  if (result.status !== 0)
    throw new Error(isStringValue(result.payload.message) ? result.payload.message : 'Contained run failed.');

  return result.payload;
}

const setupFence = async () => {
  const previousPackage = containedPackage;
  const previousPreparationFailure = containedPreparationFailure;
  const deadlineAt = performance.now() + 5000;

  try {
    for (const failure of [new Error('controlled controller setup failure'), undefined]) {
      containedPackage = undefined;
      containedPreparationFailure = undefined;
      let attempts = 0;

      const prepare = () => {
        attempts++;
        throw failure;
      };

      for (let index = 0; index < 3; index++) {
        let caught = false;
        let observed: unknown;

        try {
          ensureContainedPackage(prepare);
        } catch (error) {
          caught = true;
          observed = error;
        }

        expect(caught).toBe(true);
        expect(observed).toBe(failure);
      }

      expect(attempts).toBe(1);
    }

    expect(performance.now()).toBeLessThan(deadlineAt);
  } finally {
    containedPackage = previousPackage;
    containedPreparationFailure = previousPreparationFailure;
  }
};

export {
  closeCaptureSuite,
  cleanupHookOptions,
  ownCaptureCase,
  prepareContainedCase,
  setupFence,
  activeConsumerRoots,
  markPhase,
  deferFixtureCleanup,
  bundle,
  candidateBindingValue,
  copiedRun,
  ensureContainedPackage,
  caseBudgetValue,
};
