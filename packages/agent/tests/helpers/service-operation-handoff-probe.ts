import { expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { closeServiceOperationDatabase } from '../../src/config/service-operation-custody.js';
import { openCustodyFixture } from './service-custody-fixture.js';
import {
  type Route,
  type HandoffVerifier,
  handoffDigest,
  operationId,
  requestDigest,
  retargetDigest,
  evidenceDigest,
  finishOperation,
  reserve,
  persisted,
  cleanup,
  expectHandoffFailure,
  read,
  reopen,
} from './service-operation-handoff-fixture.ts';

function runJavaScriptProbe(program: string): string {
  const child = spawnSync(process.execPath, ['--eval', program], {
    cwd: path.resolve(import.meta.dir, '../..'),
    encoding: 'utf8',
    timeout: 4_000,
    windowsHide: true,
  });

  if (child.error) throw child.error;

  if (child.status !== 0) throw new Error(child.stderr || `JavaScript probe exited with status ${child.status}.`);

  return child.stdout;
}

export async function inert(route: Route) {
  const fixture = openCustodyFixture('service-inert-admission-result-');
  let failure: { error: unknown } | undefined;

  try {
    if (route === 'handoff') finishOperation(fixture, 'release-pack-worker');
    else reserve(fixture);
    const before = persisted(fixture);
    const message = `Service operation custody: same-operation ${route === 'handoff' ? 'handoff' : 'reconciliation'} did not close`;

    const input = {
      root: fixture.root,
      relative: fixture.relative,
      workspaceId: fixture.workspaceId,
      operationId,
      requestDigest,
      retargetDigest,
      evidenceDigest,
      handoffDigest,
      route,
    };

    const admissionModuleUrl = new URL('../../src/config/storage-read-admission.ts', import.meta.url).href;

    const custodyModuleUrl = new URL('../../src/config/service-operation-custody.ts', import.meta.url).href;

    const program = `
const { spyOn } = await import('bun:test');
const admission = await import(${JSON.stringify(admissionModuleUrl)});
const custody = await import(${JSON.stringify(custodyModuleUrl)});
const input = ${JSON.stringify(input)};
let verifierCalls = 0;
const inert = spyOn(admission, 'withExclusiveServiceOperationAdmission').mockImplementation(async () => undefined);
const source = custody.openServiceOperationDatabase(input.root, input.relative, input.workspaceId);
try {
  if (input.route === 'handoff') {
    await custody.handoffServiceOperationCustody(source, input.root, input.relative, input.workspaceId, input.operationId, input.requestDigest, input.retargetDigest, async () => {
      verifierCalls++;
      return { phase: 'prepared', evidence_digest: input.evidenceDigest, handoff_digest: input.handoffDigest };
    });
  } else {
    await custody.reconcileServiceOperationCustody(source, input.root, input.relative, input.workspaceId, 'release-pack-worker', input.operationId, input.requestDigest, () => {
      verifierCalls++;
      return { phase: 'prepared', evidence_digest: input.evidenceDigest };
    });
  }
  process.stdout.write(JSON.stringify({ status: 'returned', verifierCalls }) + '\\n');
} catch (error) {
  process.stdout.write(JSON.stringify({ status: 'rejected', message: error instanceof Error ? error.message : String(error), verifierCalls }) + '\\n');
} finally {
  inert.mockRestore();
}
`;

    expect(runJavaScriptProbe(program)).toBe(JSON.stringify({ status: 'rejected', message, verifierCalls: 0 }) + '\n');
    expect(persisted(fixture)).toEqual(before);
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    cleanup(failure, () => closeServiceOperationDatabase(fixture.database));
    console.error('SERVICE_CUSTODY_INERT_ADMISSION_FIXTURE_RETAINED', {
      root: fixture.root,
      route,
      externalProcessStarted: false,
    });
  }
}

export async function invalidKeys() {
  const fixture = openCustodyFixture('reconcile-invalid-operation-key-');
  let reader: Database | undefined;
  let completed = false;
  let failure: { error: unknown } | undefined;

  const invalidKeys: readonly { kind: string; operation: string; digest: string; message: string }[] = [
    {
      kind: 'release-pack-worker',
      operation: '!' + operationId,
      digest: requestDigest,
      message: 'operation identity is invalid',
    },
    {
      kind: 'invalid-worker',
      operation: operationId,
      digest: requestDigest,
      message: 'owner kind is invalid',
    },
    {
      kind: 'release-pack-worker',
      operation: operationId,
      digest: 'g'.repeat(64),
      message: 'request digest is invalid',
    },
  ];

  try {
    closeServiceOperationDatabase(fixture.database);

    for (const key of invalidKeys) {
      const input = {
        root: fixture.root,
        relative: fixture.relative,
        workspaceId: fixture.workspaceId,
        operationId,
        key,
        requestDigest,
        evidenceDigest,
      };

      const custodyModuleUrl = new URL('../../src/config/service-operation-custody.ts', import.meta.url).href;

      const program = `
const custody = await import(${JSON.stringify(custodyModuleUrl)});
const input = ${JSON.stringify(input)};
const source = custody.openServiceOperationDatabase(input.root, input.relative, input.workspaceId);
let verifierCalls = 0;
try {
  await custody.reconcileServiceOperationCustody(source, input.root, input.relative, input.workspaceId, input.key.kind, input.key.operation, input.key.digest, () => {
    verifierCalls++;
    return { phase: 'prepared', evidence_digest: input.evidenceDigest };
  });
  process.stdout.write(JSON.stringify({ status: 'returned', verifierCalls }) + '\\n');
} catch (error) {
  process.stdout.write(JSON.stringify({ status: 'rejected', message: error instanceof Error ? error.message : String(error), verifierCalls }) + '\\n');
}
`;

      expect(runJavaScriptProbe(program)).toBe(
        JSON.stringify({
          status: 'rejected',
          message: 'Service operation custody: ' + key.message,
          verifierCalls: 0,
        }) + '\n',
      );
    }

    const reopened = reopen(fixture);

    reader = reopened;
    expect(read(fixture, reopened)).toBeNull();
    completed = true;
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    cleanup(
      failure,
      () => {
        if (reader) closeServiceOperationDatabase(reader);
      },
      () => closeServiceOperationDatabase(fixture.database),
    );

    if (completed) rmSync(fixture.root, { recursive: true, force: true });
    else console.error('Retained failed reconciliation operation-key fixture: ' + fixture.root);
  }
}

export async function digests() {
  const fixture = openCustodyFixture('handoff-invalid-request-digest-');
  let completed = false;
  let failure: { error: unknown } | undefined;

  try {
    const prior = finishOperation(fixture, 'release-pack-worker');
    let verifierCalls = 0;

    const verifier: HandoffVerifier = async () => {
      verifierCalls++;

      return { phase: 'prepared', evidence_digest: evidenceDigest, handoff_digest: handoffDigest };
    };

    const invalid = 'g'.repeat(64);
    expect(
      await expectHandoffFailure(
        fixture,
        prior,
        verifier,
        'Service operation custody: prior request digest is invalid',
        invalid,
      ),
    ).toEqual(prior);
    expect(
      await expectHandoffFailure(
        fixture,
        prior,
        verifier,
        'Service operation custody: request digest is invalid',
        requestDigest,
        invalid,
      ),
    ).toEqual(prior);
    expect(verifierCalls).toBe(0);
    completed = true;
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    cleanup(failure, () => closeServiceOperationDatabase(fixture.database));

    if (completed) rmSync(fixture.root, { recursive: true, force: true });
    else console.error('Retained failed handoff prior-digest fixture: ' + fixture.root);
  }
}

export async function missing() {
  const fixture = openCustodyFixture('handoff-missing-verifier-');
  let completed = false;

  try {
    const prior = finishOperation(fixture, 'release-pack-worker');
    const custodyModuleUrl = new URL('../../src/config/service-operation-custody.ts', import.meta.url).href;

    const input = {
      root: fixture.root,
      relative: fixture.relative,
      workspaceId: fixture.workspaceId,
      operationId,
      requestDigest,
      retargetDigest,
    };

    const program = `
const custody = await import(${JSON.stringify(custodyModuleUrl)});
const input = ${JSON.stringify(input)};
const source = custody.openServiceOperationDatabase(input.root, input.relative, input.workspaceId);
try {
  await custody.handoffServiceOperationCustody(source, input.root, input.relative, input.workspaceId, input.operationId, input.requestDigest, input.retargetDigest, undefined);
  process.stdout.write(JSON.stringify({ status: 'returned' }) + '\\n');
} catch (error) {
  process.stdout.write(JSON.stringify({ status: 'rejected', message: error instanceof Error ? error.message : String(error) }) + '\\n');
}
`;

    expect(runJavaScriptProbe(program)).toBe(
      JSON.stringify({ status: 'rejected', message: 'Service operation custody: handoff verifier is required' }) + '\n',
    );
    expect(persisted(fixture)).toEqual(prior);
    completed = true;
  } finally {
    if (completed) rmSync(fixture.root, { recursive: true, force: true });
    else console.error('Retained failed missing-verifier fixture: ' + fixture.root);
  }
}

export async function malformed() {
  const fixture = openCustodyFixture('handoff-verifier-failure-');

  try {
    const prior = finishOperation(fixture, 'release-pack-worker');

    const verifierFailure = async (): Promise<never> => {
      throw new Error('retarget receipt unavailable');
    };

    const afterVerifierFailure = await expectHandoffFailure(
      fixture,
      prior,
      verifierFailure,
      'retarget receipt unavailable',
    );

    expect(afterVerifierFailure).toEqual(prior);

    const malformedReceipt: HandoffVerifier = async () => ({
      phase: 'prepared',
      evidence_digest: 'invalid',
      handoff_digest: handoffDigest,
    });

    const afterMalformedReceipt = await expectHandoffFailure(
      fixture,
      prior,
      malformedReceipt,
      /handoff install image digest is invalid/u,
    );

    expect(afterMalformedReceipt).toEqual(prior);

    const malformedHandoffReceipt: HandoffVerifier = async () => ({
      phase: 'prepared',
      evidence_digest: evidenceDigest,
      handoff_digest: 'invalid',
    });

    const afterMalformedHandoffReceipt = await expectHandoffFailure(
      fixture,
      prior,
      malformedHandoffReceipt,
      'Service operation custody: retarget receipt digest is invalid',
    );

    expect(afterMalformedHandoffReceipt).toEqual(prior);

    const custodyModuleUrl = new URL('../../src/config/service-operation-custody.ts', import.meta.url).href;

    const input = {
      root: fixture.root,
      relative: fixture.relative,
      workspaceId: fixture.workspaceId,
      operationId,
      requestDigest,
      retargetDigest,
      proof: { phase: 'terminal', evidence_digest: evidenceDigest, handoff_digest: handoffDigest },
    };

    const program = `
const custody = await import(${JSON.stringify(custodyModuleUrl)});
const input = ${JSON.stringify(input)};
const source = custody.openServiceOperationDatabase(input.root, input.relative, input.workspaceId);
let verifierCalls = 0;
try {
  await custody.handoffServiceOperationCustody(source, input.root, input.relative, input.workspaceId, input.operationId, input.requestDigest, input.retargetDigest, async () => {
    verifierCalls++;
    return input.proof;
  });
  process.stdout.write(JSON.stringify({ status: 'returned', verifierCalls }) + '\\n');
} catch (error) {
  process.stdout.write(JSON.stringify({ status: 'rejected', message: error instanceof Error ? error.message : String(error), verifierCalls }) + '\\n');
}
`;

    expect(runJavaScriptProbe(program)).toBe(
      JSON.stringify({
        status: 'rejected',
        message: 'Service operation custody: handoff receipt is not a prepared install image',
        verifierCalls: 1,
      }) + '\n',
    );
    expect(persisted(fixture)).toEqual(prior);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}
