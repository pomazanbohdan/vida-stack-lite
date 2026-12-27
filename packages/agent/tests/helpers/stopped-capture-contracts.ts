import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { runtimePackageAccess } from '../../src/config/runtime-config.ts';
import type { HostStateSnapshot, RetiredSourceCaptureRequest } from '../../src/host-state.ts';
import {
  openConfiguredMastraSessionLedger,
  type MastraSessionLedgerSnapshot,
} from '../../src/orchestration/persistent-session-handoff.ts';
import type { WorkflowSessionReservation } from '../../src/runtime-kernel.ts';
import { run } from '../../bin/run.ts';
import { type ContainedControllerFixture } from '../contained-controller-fixture.ts';
import { snapshotRuntimePackageSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { isFunctionValue, isNumberValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';

type ExecutionBudget = ReturnType<ContainedControllerFixture['caseBudget']>;

type SessionLedger = ReturnType<typeof openConfiguredMastraSessionLedger>;

type SessionObservation = NonNullable<MastraSessionLedgerSnapshot['state']['items'][number]['observation']>;

type StoppedCaptureRequest = Parameters<SessionLedger['hostState']['captureStoppedSourceObservation']>[0];

type StoppedCaptureOperation = Mutable<Omit<StoppedCaptureRequest, 'verifyCurrent' | 'fault'>>;

type Mutable<T> = { -readonly [Key in keyof T]: T[Key] };

type RetiredCaptureOperation = Mutable<Omit<RetiredSourceCaptureRequest, 'verifyCurrent' | 'fault'>>;

type WorkflowReservation = WorkflowSessionReservation;

interface RetiredTurnArtifact {
  data: {
    turns: Array<{ items: object[] }>;
    thread: object;
  };
}

function isJournalVersion(value: unknown): value is { readonly revision: number; readonly digest: string } {
  return isRecord(value) && isNumberValue(value.revision) && isStringValue(value.digest);
}

function isNativeBindingGetter(value: unknown): value is () => { rootRemovalUnlink?: unknown } {
  return isFunctionValue(value);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function isRetiredTurnArtifact(value: unknown): value is RetiredTurnArtifact {
  if (!isRecord(value) || !isRecord(value.data)) return false;
  const data = value.data;

  if (!isUnknownArray(data.turns) || !isRecord(data.thread)) return false;

  return data.turns.every(
    (turn) => isRecord(turn) && isUnknownArray(turn.items) && turn.items.every((item) => isRecord(item)),
  );
}

function workflowReservation(value: WorkflowReservation | undefined): WorkflowReservation {
  if (!value) throw new Error('Writer fixture did not reserve its configured workflow assignment.');

  return value;
}

function at<T>(values: readonly T[], index: number, label: string): T {
  const value = values[index];

  if (value === undefined) throw new Error(`${label} is missing.`);

  return value;
}

function required<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) throw new Error(`${label} is missing.`);

  return value;
}

type CompleteHostSnapshot = HostStateSnapshot & {
  readonly work: NonNullable<HostStateSnapshot['work']>;
  readonly ledger: NonNullable<HostStateSnapshot['ledger']>;
  readonly workVersion: NonNullable<HostStateSnapshot['workVersion']>;
  readonly ledgerVersion: NonNullable<HostStateSnapshot['ledgerVersion']>;
};

function completeHost(snapshot: HostStateSnapshot): CompleteHostSnapshot {
  const { work, ledger, workVersion, ledgerVersion } = snapshot;

  if (!work || !ledger || !workVersion || !ledgerVersion) throw new Error('Fixture Host snapshot is incomplete.');

  return { ...snapshot, work, ledger, workVersion, ledgerVersion };
}

type LedgerSnapshot = NonNullable<ReturnType<SessionLedger['resume']>>;

type ConfigModule = { runtimePackageAccess: typeof runtimePackageAccess };

type SnapshotModule = { snapshotRuntimePackageSources: typeof snapshotRuntimePackageSources };

type RunModule = { run: typeof run };

function isConfigModule(value: unknown): value is ConfigModule {
  return isRecord(value) && isFunctionValue(value.runtimePackageAccess);
}

function isSnapshotModule(value: unknown): value is SnapshotModule {
  return isRecord(value) && isFunctionValue(value.snapshotRuntimePackageSources);
}

function isRunModule(value: unknown): value is RunModule {
  return isRecord(value) && isFunctionValue(value.run);
}

function currentJournal(ledger: SessionLedger, workId: string, attempt: number): LedgerSnapshot {
  const snapshot = ledger.resume(workId, attempt);

  if (!snapshot) throw new Error(`Session journal ${workId}/${attempt} is missing.`);

  return snapshot;
}

async function publicRun(args: string[], runner: typeof run = run) {
  const result: unknown = await runner(args);

  if (!isRecord(result)) throw new Error('Public run returned a non-object result.');

  return result;
}

function jsonText<T>(value: T): string {
  const encoded = JSON.stringify(value);

  if (encoded === undefined) throw new Error('Fixture JSON value is not serializable.');

  return encoded;
}

const writeJson = <T>(root: string, file: string, value: T): void => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), jsonText(value));
};

export {
  type LedgerSnapshot,
  currentJournal,
  required,
  at,
  writeJson,
  publicRun,
  completeHost,
  workflowReservation,
  isRetiredTurnArtifact,
  type ExecutionBudget,
  type WorkflowReservation,
  type SessionObservation,
  type StoppedCaptureOperation,
  jsonText,
  type RetiredCaptureOperation,
  type CompleteHostSnapshot,
  isConfigModule,
  isSnapshotModule,
  isRunModule,
  isJournalVersion,
  isNativeBindingGetter,
};
