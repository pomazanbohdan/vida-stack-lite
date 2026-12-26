import path from 'node:path';
import { spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { base, fixture, read, repairRoot, retainRoot, write } from './native-delivery-repair-fixture.ts';

function sqliteMethod<K extends keyof Database>(key: K): Database[K] {
  return Database.prototype[key];
}

function closeProbe(root: string, both: boolean) {
  const worker = path.resolve(root, base, 'worker.sqlite');
  const admission = path.resolve(root, '.agent/work/agent-local-release/admission.sqlite');
  const workerCloseError = new Error('injected worker close failure');
  const admissionCloseError = new Error('injected admission close failure');
  const attempts: string[] = [];
  const original = sqliteMethod('close');

  const spy = spyOn(Database.prototype, 'close').mockImplementation(function (this: Database, force?: boolean) {
    const filename = path.resolve(this.filename);
    original.call(this, force);

    if (filename === worker) {
      attempts.push('worker');
      throw workerCloseError;
    }

    if (filename === admission) {
      attempts.push('admission');

      if (both) throw admissionCloseError;
    }
  });

  return { attempts, workerCloseError, admissionCloseError, restore: () => spy.mockRestore() };
}

export function flattenErrors<T>(error: T): unknown[] {
  if (!(error instanceof AggregateError)) return [error];
  const errors: unknown = error.errors;

  if (!Array.isArray(errors)) return [error];

  return errors.flatMap((item) => flattenErrors(item));
}

export async function outcomeOf<T>(action: () => Promise<T>): Promise<{ threw: boolean; error?: unknown; value?: T }> {
  try {
    return { threw: false, value: await action() };
  } catch (error) {
    return { threw: true, error };
  }
}

interface CloseFixture extends ReturnType<typeof closeProbe> {
  f: ReturnType<typeof fixture>;
  marker: string;
  original: Buffer | undefined;
}

export async function withCloseFailures(paired: boolean, check: (state: CloseFixture) => Promise<void>) {
  const f = fixture();
  const marker = repairRoot + '/foreign-owner.json';

  if (paired) {
    retainRoot(f.root, 'Expected UNKNOWN cleanup regression fixture retained');
    write(f.root, marker, '{"owner":"foreign"}\n');
  }

  const original = paired ? read(f.root, marker) : undefined;
  let completed = false;

  const probe = closeProbe(f.root, paired);

  try {
    await check({ ...probe, f, marker, original });
    completed = true;
  } finally {
    probe.restore();

    if (!completed && !paired) retainRoot(f.root, 'Failed paired repair lock cleanup regression fixture retained');
  }
}
