import path from 'node:path';
import { childStderr } from './repair-cli-behavior-plans.ts';
import { expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { runReconcileArtifacts as executeReconcileArtifacts } from '../../bin/reconcile-artifacts.ts';
import { boundedSpawnSync, executionBudget, commandOutcomeUnknown, requireTerminalCommand } from '../../bin/bun.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { loadRuntimeConfig } from '../../src/config/runtime-config.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import { deriveWorkspaceId } from '../../src/workspace-identity.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.ts';
import { configuredTestContext } from '../configured-context.ts';
import { writeControlledRuntimeInitializationReceipt } from './controlled-runtime-initialization-fixture.ts';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { createInitializationBundle } from './init-bundle.ts';

const bundle = path.resolve(import.meta.dirname, '../..');
export const timestamp = new Date(Date.now() - 60_000).toISOString();
export const json = <T>(value: T): string => `${JSON.stringify(value, null, 2)}\n`;
export const sha = (value: string): string => createHash('sha256').update(value).digest('hex');

export const sealed = <T extends Record<string, unknown>>(body: T): T & { digest: string } => ({
  ...body,
  digest: canonicalJsonDigest(body),
});

const roots: string[] = [];
export const databases: Database[] = [];
const phaseBudget = executionBudget(undefined, 1_000);

export type PhaseBudget = ReturnType<typeof phaseBudget.child>;

type ReconcileOptions = Parameters<typeof executeReconcileArtifacts>[1];

let repairOutcomeUnknown = false;
let caseName: string | undefined;

function report(
  stage: string,
  started: number,
  detail: Record<string, string | boolean | number | undefined> = {},
): void {
  process.stderr.write(
    JSON.stringify({ stage, case: caseName, elapsed_ms: performance.now() - started, ...detail }) + '\n',
  );
}

export async function runRepairCase(
  name: string,
  execute: (budget: PhaseBudget) => Promise<void>,
  timeoutMs: number,
): Promise<void> {
  if (repairOutcomeUnknown) throw Error('Prior repair child outcome prevents fixture reuse.');
  caseName = name;
  const started = performance.now();

  try {
    return await execute(phaseBudget.child(timeoutMs, 250));
  } finally {
    report('repair case', started, { outcome_unknown: repairOutcomeUnknown });
  }
}

export async function runReconcileArtifacts(args: string[], options?: ReconcileOptions) {
  const started = performance.now();

  try {
    const result: unknown = await executeReconcileArtifacts(args, options);

    if (!isRecord(result)) throw new Error('repair CLI result must be an object');

    return result;
  } finally {
    report('repair operation', started, {
      kind: args.includes('--kind') ? args[args.indexOf('--kind') + 1] : 'research-identity',
      mode: args[args.indexOf('--mode') + 1],
    });
  }
}

export function retainRepairFixture(root: string, reason: string): void {
  const index = roots.indexOf(root);

  if (index >= 0) roots.splice(index, 1);
  console.error(`repair fixture retained (${reason}): ${root}`);
}

export function cleanupRepairCase() {
  const started = performance.now();

  if (repairOutcomeUnknown) {
    report('repair fixture retained', started, { roots: roots.length, databases: databases.length });

    return;
  }

  for (const database of databases.splice(0)) closeWorkspaceDatabaseWithAdmission(database);
  report('repair databases closed', started);
  const cleanup = performance.now();

  for (const root of roots.splice(0)) {
    for (let attempt = 0; ; attempt++) {
      try {
        rmSync(root, { recursive: true, force: true });
        break;
      } catch (error) {
        if (!(error instanceof Error) || !('code' in error) || error.code !== 'EBUSY' || attempt >= 20) throw error;
        Bun.sleepSync(100);
      }
    }
  }

  report('repair fixture cleanup', cleanup);
}

export function fixture() {
  if (repairOutcomeUnknown) throw Error('Prior repair child outcome prevents fixture reuse.');
  const started = performance.now();
  const contextRoot = configuredTestContext().repositoryRoot;
  const root = mkdtempSync(path.join(tmpdir(), 'vida-repair-cli-'));
  roots.push(root);
  mkdirSync(path.join(root, '.git'));

  for (const relative of ['agent-runtime.config.v1.yaml', 'AGENTS.md', 'AGENT.sidecar.md'])
    writeFileSync(path.join(root, relative), readFileSync(path.join(contextRoot, relative)));

  // The CLI runs from the real bundle. Only the declared source needs an isolated writable copy.
  createInitializationBundle(bundle, root, ['TESTING.md', 'package.json'], 'packages/agent');
  mkdirSync(path.join(root, 'packages/codex'), { recursive: true });
  mkdirSync(path.join(root, 'packages/powers'), { recursive: true });
  const documentationPolicy = 'docs/agent-instructions/documentation-policy.v1.json';
  mkdirSync(path.dirname(path.join(root, documentationPolicy)), { recursive: true });
  writeFileSync(path.join(root, documentationPolicy), readFileSync(path.join(contextRoot, documentationPolicy)));
  const config = loadRuntimeConfig(root);
  writeControlledRuntimeInitializationReceipt(root, config);
  const records = config.research_decision.paths.research_records;
  const changelog = config.research_decision.paths.changelog;
  mkdirSync(path.join(root, records), { recursive: true });
  mkdirSync(path.dirname(path.join(root, changelog)), { recursive: true });
  writeFileSync(path.join(root, changelog), '\n');
  mkdirSync(path.join(root, '.agent/work'), { recursive: true });
  writeFileSync(
    path.join(root, '.agent/active-runtime-selector.v1.json'),
    json({
      schema: 'ActiveRuntimeSelector/v1',
      generation: 'test-setup',
      payload_manifest_sha256: 'a'.repeat(64),
    }),
  );
  const workspace = deriveWorkspaceId(config.repository.repository_id, root);
  const source = snapshotDeclaredSources(requireSafeRepositoryAccess(root), ['packages/agent/TESTING.md']);
  report('repair fresh fixture', started);

  return { root, config, records, changelog, workspace, source };
}

export function openRepairDatabase(context: ReturnType<typeof fixture>) {
  const database = new Database(path.join(context.root, '.agent/work/session-handoff.v1.sqlite'));
  databases.push(database);

  return database;
}

export function repairChild(args: string[], budget: PhaseBudget, label: string) {
  const child = boundedSpawnSync(
    spawnSync,
    process.execPath,
    [path.join(bundle, 'bin/reconcile-artifacts.ts'), ...args],
    { cwd: bundle, encoding: 'utf8', windowsHide: true, timeout: 15_000, budget, diagnostics: true },
    label,
  );

  if (commandOutcomeUnknown(child)) repairOutcomeUnknown = true;
  requireTerminalCommand(child, label);
  expect(child.status).toBe(1);

  return childStderr(child);
}
