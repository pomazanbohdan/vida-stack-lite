import { expect } from 'bun:test';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { advanceCutoff } from '../../bin/run.ts';
import { parseJsonUnknown, requireRecord } from './run-entrypoint-test-support.ts';
import { type ActiveSelectorState, packageRoot, repositoryRoot } from './run-entrypoint-shared.ts';
import { deriveWorkspaceId, loadRuntimeConfig } from '../../src/index.ts';

const checkCutoffOwner = async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-cutoff-process-'));
  let child: ReturnType<typeof spawn> | undefined;
  let childCloseObserved = false;
  let childTerminationRequested = false;
  let assertionsPassed = false;
  let preserveRoot = false;
  let stdout = '';
  let stderr = '';
  let childError: string | null = null;
  let closed: Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }> | null = null;
  let closeWaitAttempted = false;
  let closeWaitResult: { readonly code: number | null; readonly signal: NodeJS.Signals | null } | null = null;

  const waitForChildClose = async () => {
    const childClosed = closed;

    if (!childClosed || closeWaitAttempted) return closeWaitResult;
    closeWaitAttempted = true;
    let closeTimer: ReturnType<typeof setTimeout> | undefined;

    const result = await Promise.race([
      childClosed,
      new Promise<null>((resolve) => (closeTimer = setTimeout(() => resolve(null), 5000))),
    ]);

    if (closeTimer) clearTimeout(closeTimer);
    closeWaitResult = result;

    return result;
  };

  try {
    for (const file of ['agent-runtime.config.v1.yaml', 'AGENTS.md', 'AGENT.sidecar.md'])
      writeFileSync(path.join(root, file), readFileSync(path.join(repositoryRoot, file)));
    const generationRoot = path.join(root, '.agent', 'cutover', 'fixture-generation');
    mkdirSync(generationRoot, { recursive: true });
    const selectorBytes = Buffer.from(JSON.stringify({ schema: 'FixtureSelector', generation: 'fixture-generation' }));
    const selectorSha = createHash('sha256').update(selectorBytes).digest('hex');
    writeFileSync(path.join(root, '.agent', 'active-runtime-selector.v1.json'), selectorBytes);
    const witnessPath = path.join(generationRoot, 'cutoff-witness.json');
    writeFileSync(
      witnessPath,
      JSON.stringify(
        {
          schema: 'VidaNewWorkCutoffWitness/v1',
          generation: 'fixture-generation',
          selector_sha256: selectorSha,
          first_admitted_work_attempt: null,
        },
        null,
        2,
      ) + '\n',
    );

    const selector: ActiveSelectorState = {
      generationRoot,
      generation: 'fixture-generation',
      selectorSha,
      planSha256: 'a'.repeat(64),
      archiveManifestSha256: 'b'.repeat(64),
      repaired: false,
      forward: false,
      currentMutableOutput: null,
    };

    const values = {
      project_root: root,
      repository: 'fixture-repository',
      work_id: 'new-work',
      attempt: '1',
      scope_digest: 'a'.repeat(64),
    };

    const cutoffLockPath = path.join(generationRoot, 'cutoff-witness.lock');
    const cutoffLockBytes = Buffer.from('fixture-owned cutoff marker\n');
    const witnessBeforeMarkerCheck = readFileSync(witnessPath);
    writeFileSync(cutoffLockPath, cutoffLockBytes, { flag: 'wx' });
    let markerChecksPassed = false;

    try {
      await Promise.resolve(
        expect(advanceCutoff(selector, values)).rejects.toMatchObject({
          code: 'GAP-VIDA-RUN-CUTOFF-001',
          message: 'Cutoff witness is held or unsafe.',
        }),
      );
      expect(existsSync(cutoffLockPath)).toBe(true);
      expect(readFileSync(cutoffLockPath)).toEqual(cutoffLockBytes);
      expect(readFileSync(witnessPath)).toEqual(witnessBeforeMarkerCheck);
      markerChecksPassed = true;
    } finally {
      if (markerChecksPassed && existsSync(cutoffLockPath) && readFileSync(cutoffLockPath).equals(cutoffLockBytes))
        unlinkSync(cutoffLockPath);
    }

    expect(existsSync(cutoffLockPath)).toBe(false);

    const config = loadRuntimeConfig(root);
    mkdirSync(path.join(root, config.control.work_root), { recursive: true });
    const databasePath = path.join(root, config.control.work_root, 'session-handoff.v1.sqlite');
    const sourceUrl = pathToFileURL(path.join(packageRoot, 'src', 'host-state.ts')).href;

    const transactionInput: Parameters<typeof import('../../src/host-state.ts').withHostStateExclusiveTransaction>[0] =
      {
        repositoryRoot: root,
        databaseRelativePath: path.relative(root, databasePath).replaceAll('\\', '/'),
        workspaceId: deriveWorkspaceId(config.repository.repository_id, root),
      };

    unlinkSync(witnessPath);
    await Promise.resolve(
      expect(advanceCutoff(selector, values)).rejects.toMatchObject({
        code: 'GAP-VIDA-RUN-CUTOFF-001',
        message: 'Cutoff witness is missing.',
      }),
    );
    expect(existsSync(witnessPath)).toBe(false);
    expect(existsSync(cutoffLockPath)).toBe(false);
    writeFileSync(witnessPath, witnessBeforeMarkerCheck);
    expect(readFileSync(witnessPath)).toEqual(witnessBeforeMarkerCheck);

    const otherSelectorWitnessBytes = Buffer.from(
      JSON.stringify(
        {
          schema: 'VidaNewWorkCutoffWitness/v1',
          generation: 'other-generation',
          selector_sha256: selector.selectorSha,
          first_admitted_work_attempt: null,
        },
        null,
        2,
      ) + '\n',
    );

    writeFileSync(witnessPath, otherSelectorWitnessBytes);
    await Promise.resolve(
      expect(advanceCutoff(selector, values)).rejects.toMatchObject({
        code: 'GAP-VIDA-RUN-CUTOFF-001',
        message: 'Cutoff witness is bound to another selector.',
      }),
    );
    expect(readFileSync(witnessPath)).toEqual(otherSelectorWitnessBytes);
    expect(existsSync(cutoffLockPath)).toBe(false);
    writeFileSync(witnessPath, witnessBeforeMarkerCheck);
    expect(readFileSync(witnessPath)).toEqual(witnessBeforeMarkerCheck);

    const existingAdmissionWitnessBytes = Buffer.from(
      JSON.stringify(
        {
          schema: 'VidaNewWorkCutoffWitness/v1',
          generation: selector.generation,
          selector_sha256: selector.selectorSha,
          first_admitted_work_attempt: `${values.repository}/${values.work_id}/${values.attempt}/${values.scope_digest}`,
        },
        null,
        2,
      ) + '\n',
    );

    writeFileSync(witnessPath, existingAdmissionWitnessBytes);
    await advanceCutoff(selector, values);
    expect(readFileSync(witnessPath)).toEqual(existingAdmissionWitnessBytes);
    expect(existsSync(cutoffLockPath)).toBe(false);
    writeFileSync(witnessPath, witnessBeforeMarkerCheck);
    expect(readFileSync(witnessPath)).toEqual(witnessBeforeMarkerCheck);

    const invalidIdentityWitnessBytes = Buffer.from(
      JSON.stringify(
        {
          schema: 'VidaNewWorkCutoffWitness/v1',
          generation: selector.generation,
          selector_sha256: selector.selectorSha,
          first_admitted_work_attempt: '',
        },
        null,
        2,
      ) + '\n',
    );

    writeFileSync(witnessPath, invalidIdentityWitnessBytes);
    await Promise.resolve(
      expect(advanceCutoff(selector, values)).rejects.toMatchObject({
        code: 'GAP-VIDA-RUN-CUTOFF-001',
        message: 'Cutoff witness identity is invalid.',
      }),
    );
    expect(readFileSync(witnessPath)).toEqual(invalidIdentityWitnessBytes);
    expect(existsSync(cutoffLockPath)).toBe(false);
    writeFileSync(witnessPath, witnessBeforeMarkerCheck);
    expect(readFileSync(witnessPath)).toEqual(witnessBeforeMarkerCheck);

    const staleSelector: ActiveSelectorState = {
      ...selector,
      selectorSha: `${selector.selectorSha[0] === '0' ? '1' : '0'}${selector.selectorSha.slice(1)}`,
    };

    await Promise.resolve(
      expect(advanceCutoff(staleSelector, values)).rejects.toMatchObject({
        code: 'GAP-VIDA-RUN-CUTOFF-001',
        message: 'Cutoff selector changed while acquiring exclusion.',
      }),
    );
    expect(readFileSync(witnessPath)).toEqual(witnessBeforeMarkerCheck);
    expect(existsSync(cutoffLockPath)).toBe(false);

    const runningChild = spawn(
      process.execPath,
      [
        '-e',
        `import {writeSync} from 'node:fs';
    import {withHostStateExclusiveTransaction} from ${JSON.stringify(sourceUrl)};
    writeSync(1,'opening\\n');
    withHostStateExclusiveTransaction(${JSON.stringify(transactionInput)},()=>{writeSync(1,'locked\\n');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);});`,
      ],
      { cwd: packageRoot, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    );

    child = runningChild;
    let resolveReady!: () => void;
    const ready = new Promise<void>((resolve) => (resolveReady = resolve));
    closed = new Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }>((resolve) =>
      runningChild.once('close', (code, signal) => {
        childCloseObserved = true;
        resolve({ code, signal });
      }),
    );
    runningChild.stdout.on('data', (bytes: Buffer) => {
      stdout += bytes.toString();

      if (stdout.includes('locked')) {
        resolveReady();
      }
    });
    runningChild.stderr.on('data', (bytes: Buffer) => {
      stderr += bytes.toString();
    });
    runningChild.once('error', (error) => {
      childError = error.message;
    });
    let readinessTimer: ReturnType<typeof setTimeout> | undefined;

    const readiness = await Promise.race([
      ready.then(() => ({ kind: 'ready' as const })),
      closed.then((receipt) => ({ kind: 'closed' as const, receipt })),
      new Promise<{ readonly kind: 'timeout' }>(
        (resolve) => (readinessTimer = setTimeout(() => resolve({ kind: 'timeout' }), 10000)),
      ),
    ]);

    if (readinessTimer) clearTimeout(readinessTimer);

    if (readiness.kind !== 'ready') {
      const terminal =
        readiness.kind === 'closed'
          ? `exit=${readiness.receipt.code ?? 'null'} signal=${readiness.receipt.signal ?? 'none'}`
          : 'readiness deadline expired; child terminal state pending';

      throw Error(
        `fixture writer did not report SQLite exclusion (${terminal}; spawnError=${childError ?? 'none'})` +
          `\nstdout:\n${stdout}\nstderr:\n${stderr}`,
      );
    }

    await Promise.resolve(
      expect(advanceCutoff(selector, values)).rejects.toMatchObject({ code: 'GAP-VIDA-RUN-CUTOFF-001' }),
    );
    expect(
      requireRecord(parseJsonUnknown(readFileSync(witnessPath, 'utf8')), 'cutoff witness').first_admitted_work_attempt,
    ).toBeNull();
    childTerminationRequested = true;
    expect(runningChild.kill('SIGKILL')).toBe(true);
    const stopped = await waitForChildClose();

    if (!stopped) throw Error(`fixture writer close was not observed after termination request\n${stderr}`);
    expect(stopped.signal).toBe('SIGKILL');
    await advanceCutoff(selector, values);
    expect(
      requireRecord(parseJsonUnknown(readFileSync(witnessPath, 'utf8')), 'cutoff witness').first_admitted_work_attempt,
    ).toBe('fixture-repository/new-work/1/' + values.scope_digest);
    expect(existsSync(path.join(generationRoot, 'cutoff-witness.lock'))).toBe(false);
    assertionsPassed = true;
  } finally {
    if (child && !childCloseObserved && !childTerminationRequested) {
      childTerminationRequested = true;
      child.kill('SIGKILL');
    }

    if (child && !childCloseObserved && !closeWaitAttempted) await waitForChildClose();
    preserveRoot = !assertionsPassed || (child !== undefined && !childCloseObserved);

    if (preserveRoot)
      process.stderr.write(
        `Retained failed or nonterminal cutoff fixture: ${root}\n` +
          `childCloseObserved=${childCloseObserved} childError=${childError ?? 'none'}\nstdout:\n${stdout}\nstderr:\n${stderr}\n`,
      );
    else rmSync(root, { recursive: true, force: true });
  }
};

export { checkCutoffOwner };
