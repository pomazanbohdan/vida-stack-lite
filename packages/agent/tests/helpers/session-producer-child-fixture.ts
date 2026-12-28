import { expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { producerFixture } from './host-state-test-shared.ts';

type ChildExitStatus = { code: number | null; signal: NodeJS.Signals | null };

function producerChildProgram(f: Awaited<ReturnType<typeof producerFixture>>, phase: string): string {
  const source = (relative: string) => JSON.stringify(new URL(relative, import.meta.url).href);

  return `
      import {existsSync,writeFileSync} from 'node:fs';
      import {LibSQLStore} from ${JSON.stringify(new URL('../../node_modules/@mastra/libsql/dist/index.js', import.meta.url).href)};
      import {HostStateStore} from ${source('../../src/host-state.ts')};
      import {loadRuntimeConfig} from ${source('../../src/config/runtime-config.ts')};
      import {canonicalJsonDigest} from ${source('../../src/contracts/public-ingress.ts')};
      import {captureMethod} from ${source('./capture-method.ts')};
      import {openConfiguredMastraSessionLedger, MastraSessionLedger} from ${source('../../src/orchestration/persistent-session-handoff.ts')};
      import {MastraSessionBridge} from ${source('../../src/orchestration/mastra-session-bridge.ts')};
      const args = ${JSON.stringify({ ...f.input, workspaceId: f.args.workspaceId })};
      args.config = loadRuntimeConfig(args.repositoryRoot);
      args.ledger = openConfiguredMastraSessionLedger(args.repositoryRoot);
      const pause = () => {writeFileSync(${JSON.stringify(path.join(f.args.repositoryRoot, 'producer-barrier'))}, 'actual protected producer reached'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);};
      const phase = ${JSON.stringify(phase)};
      if (phase === 'before-seed' || phase === 'before-init') {
        const init = captureMethod(LibSQLStore.prototype, 'init');
        LibSQLStore.prototype.init = async function() {
          const placed = existsSync(${JSON.stringify(f.enginePath)});
          if (placed === (phase === 'before-init')) pause();
          return init.call(this);
        };
      }
      const bridge = await MastraSessionBridge.open(args);
      if (phase === 'before-start' || phase === 'before-resume') {
        const actual = HostStateStore.prototype.assertSessionProducerCurrent;
        HostStateStore.prototype.assertSessionProducerCurrent = function(handle) {
          actual.call(this, handle);
          const count = args.ledger.sessionProducerBinding().database.query("SELECT COUNT(*) AS count FROM agent_host_governance WHERE store_id='vida-session-producers' AND kind='operation'").get().count;
          if (count === (phase === 'before-start' ? 2 : 3)) pause();
        };
      }
      if (phase === 'before-journal') MastraSessionLedger.prototype.syncFromSessionProducer = function() {pause();};
      if (phase === 'before-settle') HostStateStore.prototype.settleSessionProducer = function() {pause();};
      const engine = await bridge.start();
      if (phase === 'before-resume') {
        let journal = args.ledger.resume('producer', 1);
        if (!journal) throw new Error('Child producer journal is missing before resume');
        journal = args.ledger.issueWave('producer', 1, journal.version);
        for (const item of journal.state.items) {
          const summary = 'Actual child fixture observation';
          journal = args.ledger.report('producer', 1, journal.version, {schema: 'VidaSessionObservation/v1', action_id: item.request.action_id,
            issue_id: item.issue_id, agent_id: 'child', tool_call_ref: 'local:producer/child', status: 'reported_complete', summary,
            output_digest: canonicalJsonDigest(summary), evidence_refs: ['local://fixture/child']});
        }
        await bridge.resume(engine.step_id, journal.state.items.map(item => item.observation));
      }
      throw new Error('Producer did not reach its actual barrier');
    `;
}

function startProducerChild(script: string) {
  const child = spawn(process.execPath, ['--no-env-file', '--no-install', script], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdout = '',
    stderr = '',
    terminal = false,
    exitStatus: ChildExitStatus | null = null;

  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });

  const exited = new Promise<ChildExitStatus>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      terminal = true;
      const status = { code, signal };
      exitStatus = status;
      resolve(status);
    });
  });

  return {
    child,
    exited,
    terminal: () => terminal,
    exitStatus: () => exitStatus,
    stdout: () => stdout,
    stderr: () => stderr,
  };
}

export function startProducerChildForPhase(f: Awaited<ReturnType<typeof producerFixture>>, phase: string) {
  const marker = path.join(f.args.repositoryRoot, 'producer-barrier');
  const script = path.join(f.args.repositoryRoot, 'producer-child.mjs');
  writeFileSync(script, producerChildProgram(f, phase));

  return { marker, proc: startProducerChild(script) };
}

export async function stopProducerChild(proc: ReturnType<typeof startProducerChild>): Promise<void> {
  proc.child.kill();
  await proc.exited;
}

export async function releaseProducerChildFixture(
  proc: ReturnType<typeof startProducerChild>,
  f: Awaited<ReturnType<typeof producerFixture>>,
): Promise<void> {
  if (!proc.terminal()) await stopProducerChild(proc);

  if (!proc.terminal()) throw new Error('Producer child outcome unknown; fixture retained: ' + f.args.repositoryRoot);
}

export async function awaitProducerBarrier(marker: string, proc: ReturnType<typeof startProducerChild>) {
  const startedAt = Date.now(),
    deadline = startedAt + 12_000;

  for (;;) {
    if (existsSync(marker) || proc.terminal() || Date.now() >= deadline) break;

    await new Promise<void>((resolve) => setTimeout(resolve, 25));
  }

  if (!existsSync(marker))
    throw new Error(
      'Session producer child missed its barrier before the 12s deadline: ' +
        JSON.stringify({
          elapsed_ms: Date.now() - startedAt,
          child_exit: proc.exitStatus(),
          still_running: !proc.terminal(),
          stdout_tail: proc.stdout().slice(-4000),
          stderr_tail: proc.stderr().slice(-4000),
        }),
    );
}

export function expectBeforeInitEngineImage(f: Awaited<ReturnType<typeof producerFixture>>): void {
  const image = new Database(f.enginePath, { readonly: true });

  try {
    expect(image.query('PRAGMA integrity_check').values()).toEqual([['ok']]);
    expect(image.query("SELECT name FROM sqlite_schema WHERE name = 'mastra_workflow_snapshot'").values()).toEqual([
      ['mastra_workflow_snapshot'],
    ]);
  } finally {
    image.close(true);
  }
}
