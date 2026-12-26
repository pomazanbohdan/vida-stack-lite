import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Database } from 'bun:sqlite';
import { readPin } from '../../bin/bun.ts';
import { readRuntimeConfigIdentityForObservation } from '../../src/config/runtime-config.js';
import { completeProjectUpgradeFixture, makeFreshRepository } from './project-upgrade-fixture.ts';
import { parseReleaseState, releaseState, getReleaseSourceRoots } from '../../bin/local-release-artifacts.ts';
import { releaseDigest as sha, releaseJSON as json } from '../../src/config/local-release-artifacts-boundary.ts';
import * as releaseLocal from '../../../../tooling/agent/release-local.ts';
import { testInputBinding } from '../../../../tooling/agent/release-assurance.ts';
import { isRecord as isFixtureRecord } from '../../src/contracts/forward-controller-values.ts';
import { isUnknownSynchronousChild } from './synchronous-child-outcome.ts';
import {
  isNumberValue,
  isBooleanValue,
  isBigIntValue,
  isStringValue,
  isFunctionValue,
  isObjectValue,
  isSymbolValue,
} from '../../src/contracts/predicate-primitives.ts';
import { testFile, custody, type RetargetCase, roots } from './release-retarget-core.ts';
import { fixtureGit, initializedFixtureOverlays } from './release-retarget-git.ts';
import { write } from './release-retarget-candidate.ts';
import { read } from './release-retarget-data.ts';

function describeParentStop<T>(error: T): string {
  if (error instanceof Error) return error.message;

  if (isObjectValue(error)) return 'object';

  if (isStringValue(error)) return 'string';

  if (isNumberValue(error)) return 'number';

  if (isBooleanValue(error)) return 'boolean';

  if (isFunctionValue(error)) return 'function';

  if (isBigIntValue(error)) return 'bigint';

  if (isSymbolValue(error)) return 'symbol';

  return 'undefined';
}

function assertFixtureLockMatches(fixtureLock: Buffer, maintainedLock: Buffer): void {
  assert.ok(fixtureLock.equals(maintainedLock), 'fixture lock differs from maintained lock');
}

async function initializedParentWorkerFixture(withTestEvidence: boolean, approvedIdentity = false) {
  const scenarioStarted = performance.now();
  const sourceRoot = path.resolve(path.dirname(testFile), '../../..');
  const sourceCommit = fixtureGit(sourceRoot, ['rev-parse', '--verify', 'HEAD^{commit}']);
  const observationDeadline = scenarioStarted + 55_000;
  let previousPhase = scenarioStarted;

  const phase = (name: string) => {
    const now = performance.now();
    const elapsed_ms = Math.round(now - previousPhase);
    const total_ms = Math.round(now - scenarioStarted);
    console.error('FIXTURE_PHASE ' + JSON.stringify({ name, elapsed_ms, total_ms }));
    previousPhase = now;
  };

  const root = await makeFreshRepository('vida-initialized-release-', { includeLocalInstructions: false });
  const snapshotRoot = mkdtempSync(path.join(tmpdir(), 'vida-initialized-source-'));
  console.error('Retained initialized release fixture: ' + root);
  console.error('Retained initialized source snapshot: ' + snapshotRoot);

  if (approvedIdentity) {
    const render = (value: string) =>
      value
        .replaceAll('{{REPOSITORY}}', 'vida-agent')
        .replaceAll('{{REPOSITORY_PREFIX}}', 'VIDAAGENT')
        .replaceAll('{{PRODUCT_PREFIX}}', 'AGENT')
        .replaceAll('{{PROJECT}}', 'agent')
        .replaceAll('{{PROJECTS}}', 'agent')
        .replaceAll('{{BUNDLE}}', 'vida-agent')
        .replaceAll('{{CREATED_AT}}', '2026-10-10T00:00:00.000Z');

    for (const [source, target] of [
      ['AGENTS.template.md', 'AGENTS.md'],
      ['AGENT.sidecar.template.md', 'AGENT.sidecar.md'],
      ['agent-runtime.config.template.v1.yaml', 'agent-runtime.config.v1.yaml'],
      ['documentation-policy.template.v1.json', 'docs/agent-instructions/documentation-policy.v1.json'],
    ])
      writeFileSync(
        path.join(root, target!),
        render(readFileSync(path.join(sourceRoot, 'packages/agent/templates', source!), 'utf8')),
      );
    const identity = readRuntimeConfigIdentityForObservation(root);
    assert.equal(identity.repository_id, 'vida-agent');
    assert.equal(identity.bundle, 'vida-agent');
    assert.ok(identity.project_ids.includes('agent'));
  }

  phase('fixture_identity');
  const archive = path.join(snapshotRoot, 'source-snapshot.tar');

  const sourcePaths = getReleaseSourceRoots()
    .map((entry) => entry.path)
    .filter((entry) => entry !== 'agent-runtime.config.v1.yaml' && entry !== 'AGENT.sidecar.md');

  function runFixture(command: string, args: string[], cwd: string, timeout: number, env = process.env) {
    const child = spawnSync(command, args, { cwd, timeout, env, encoding: 'utf8', windowsHide: true });

    if (isUnknownSynchronousChild(child)) custody.outcomeUnknown = true;
    assert.equal(child.status, 0, 'fixture ' + command + ': ' + (child.error?.message ?? child.stderr));
  }

  const archivePaths = [...sourcePaths, 'install/install.sh'];
  runFixture('git', ['archive', '--format=tar', '-o', archive, sourceCommit, '--', ...archivePaths], sourceRoot, 15000);
  phase('capture');
  runFixture('tar', ['-xf', archive, '-C', root], sourceRoot, 20000);
  phase('extract');
  rmSync(archive);

  for (const file of initializedFixtureOverlays) copyFileSync(path.join(sourceRoot, file), path.join(root, file));

  phase('overlay');
  const fixturePackage = path.join(root, 'packages/agent');

  {
    const maintainedPackage = path.join(sourceRoot, 'packages/agent');
    assertFixtureLockMatches(
      readFileSync(path.join(fixturePackage, 'bun.lock')),
      readFileSync(path.join(maintainedPackage, 'bun.lock')),
    );
    assert.equal(readPin(fixturePackage), Bun.version);
    assert.equal(readPin(maintainedPackage), Bun.version);
    const fixtureManifest: unknown = JSON.parse(readFileSync(path.join(fixturePackage, 'package.json'), 'utf8'));
    const maintainedManifest: unknown = JSON.parse(readFileSync(path.join(maintainedPackage, 'package.json'), 'utf8'));
    assert.ok(isFixtureRecord(fixtureManifest) && isFixtureRecord(maintainedManifest));

    for (const field of ['dependencies', 'devDependencies']) {
      const declared: unknown = fixtureManifest[field];
      assert.ok(isFixtureRecord(declared));
      assert.deepEqual(declared, maintainedManifest[field]);

      for (const [name, version] of Object.entries(declared)) {
        assert.ok(isStringValue(version));
        const installed = path.join(maintainedPackage, 'node_modules', name);
        const metadata: unknown = JSON.parse(readFileSync(path.join(installed, 'package.json'), 'utf8'));
        assert.ok(isFixtureRecord(metadata));
        assert.equal(metadata.version, version, 'fixture dependency ' + name);
        const destination = path.join(fixturePackage, 'node_modules', name);
        mkdirSync(path.dirname(destination), { recursive: true });
        symlinkSync(installed, destination, process.platform === 'win32' ? 'junction' : 'dir');
      }
    }
  }

  phase('dependencies');
  const initialized = await completeProjectUpgradeFixture(root);

  if (approvedIdentity) {
    assert.equal(initialized.plan.repository_id, 'vida-agent');
    assert.ok(initialized.plan.project_ids.includes('agent'));
  }

  phase('initialize');
  const workspace = initialized.workspaceId;
  const databasePath = '.vida/work/workspace.v1.sqlite';
  const userHome = path.join(root, '.fixture-user');
  mkdirSync(userHome);

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: userHome,
    USERPROFILE: userHome,
    LOCALAPPDATA: userHome,
    XDG_DATA_HOME: userHome,
    BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
    NODE_PATH: [path.join(sourceRoot, 'node_modules'), path.join(sourceRoot, 'packages/agent/node_modules')].join(
      path.delimiter,
    ),
  };

  delete env.GITHUB_TOKEN;
  delete env.GH_TOKEN;
  const prepared = await releaseLocal.prepareRelease(root);
  assert.ok(prepared);

  if (withTestEvidence) {
    runFixture(process.execPath, ['--no-install', 'tooling/build-package.ts'], fixturePackage, 15000, env);
    const inputs = ['packages/agent/package.json'];
    const binding = testInputBinding(root, inputs);

    const tests = ['retained-behavior', 'static', 'release-local'].map((lane) => {
      const file = `.tmp/initialized-${lane}.json`;

      const bytes = Buffer.from(
        JSON.stringify({ exit_code: 0, command: 'fixture', started_at: 'fixture', completed_at: 'fixture' }),
      );

      write(root, file, bytes);

      return { lane, path: file, inputs, input_binding: binding, sha256: sha(bytes) };
    });

    write(
      root,
      `.agent/work/agent-local-release/${prepared.operation_id}/tests.json`,
      JSON.stringify({ operation_id: prepared.operation_id, version: prepared.version, tests }),
    );
  }

  phase('prepare_and_evidence');
  const parentStarted = performance.now();

  const parent = Bun.spawn(
    [process.execPath, '--no-install', 'tooling/agent/release-local.ts', '--pack-npm', prepared.operation_id],
    { cwd: root, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', windowsHide: true },
  );

  const parentStdout = new Response(parent.stdout).text();
  const parentStderr = new Response(parent.stderr).text();
  let parentTimedOut = false;
  let parentStopError: unknown;

  const parentTimer = setTimeout(() => {
    parentTimedOut = true;

    try {
      parent.kill();
    } catch (error) {
      parentStopError = error;
    }
  }, 15_000);

  let parentStatus: number;

  try {
    parentStatus = await parent.exited;
  } finally {
    clearTimeout(parentTimer);
  }

  const [stdout, stderr] = await Promise.all([parentStdout, parentStderr]);
  const parentElapsed = performance.now() - parentStarted;
  phase('parent_reserve');

  if (parentTimedOut || parentElapsed >= 15_000) custody.outcomeUnknown = true;
  assert.ok(
    !parentTimedOut && parentElapsed < 15_000 && parentStatus === 0,
    `initialized parent transition status=${parentStatus} timeout=${parentTimedOut} elapsed_ms=${Math.round(parentElapsed)} stop_error=${describeParentStop(parentStopError)}: ${stderr}\n${stdout}`,
  );

  if (stderr) console.error(stderr.trimEnd());
  assert.ok(stdout.trim(), 'initialized parent did not return a journal');
  const running: unknown = JSON.parse(stdout);
  assert.ok(isFixtureRecord(running));
  assert.equal(running.status, 'running');
  assert.equal(running.launch_source_status, 'awaiting_assurance');
  assert.ok(isNumberValue(running.pid) && running.pid > 0);
  const readback = parseReleaseState(running);
  assert.equal(readback.launch_source_status, 'awaiting_assurance');
  let exited = false;

  while (performance.now() < observationDeadline) {
    try {
      process.kill(running.pid, 0);
    } catch (error) {
      if (isFixtureRecord(error) && error.code === 'ESRCH') {
        exited = true;
        break;
      }

      throw error;
    }

    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  if (!exited) {
    custody.outcomeUnknown = true;
    throw Error('Initialized fixture child has not reached observed process exit; retain ' + root);
  }

  phase('worker_exit');
  const observed = new Database(path.join(root, databasePath), { readonly: true });

  try {
    const row = observed
      .query<
        {
          phase: string;
          launch_pid: number | null;
          owner_kind: string;
          revision: number;
          evidence_digest: string | null;
        },
        [string, string]
      >(
        'SELECT phase,launch_pid,owner_kind,revision,evidence_digest FROM agent_host_service_operation_custody WHERE workspace_id=? AND operation_id=?',
      )
      .get(workspace, String(running.operation_id));

    assert.ok(row);
    assert.equal(row.owner_kind, 'release-pack-worker');
    const log = readFileSync(path.join(root, '.tmp/releases', String(running.operation_id), 'worker.log'), 'utf8');

    if (withTestEvidence) {
      assert.equal(row.phase, 'terminal', 'initialized worker: ' + log);
      const operationId = String(running.operation_id);
      const journal = releaseState(path.join(root, '.agent/work/agent-local-release', operationId, 'release.json'));

      const archiveBytes = readFileSync(
        path.join(root, '.tmp/releases', operationId, `vida-agent-${journal.version}.tgz`),
      );

      assert.equal(journal.status, 'awaiting_assurance');
      assert.equal(journal.tarball_sha256, sha(archiveBytes));
      assert.ok(archiveBytes.length > 0);
      const packLog: unknown = JSON.parse(read(root, `.tmp/releases/${operationId}/pack.json`).toString('utf8'));
      assert.ok(isFixtureRecord(packLog) && packLog.code === 0 && isNumberValue(packLog.elapsed_ms));
      console.error('FIXTURE_PACK ' + JSON.stringify({ elapsed_ms: packLog.elapsed_ms, code: packLog.code }));
      assert.equal(
        row.evidence_digest,
        sha(
          json({
            schema: 'VidaReleaseWorkerEvidence/v1',
            journal_digest: sha(json(journal)),
            archive_digest: sha(archiveBytes),
            installed_command_digest: null,
          }),
        ),
      );
      assert.equal(row.launch_pid, null);
      assert.ok(row.revision >= 4, 'child claim and terminal transition were not observed');
      phase('terminal_readback');
      assert.ok(performance.now() - scenarioStarted < 60_000, 'initialized scenario exceeded its existing 60s budget');

      return {
        root,
        workspace,
        operation: operationId,
        version: journal.version,
        journal,
        archive: archiveBytes,
        scenarioStarted,
        sourceCommit,
      };
    } else assert.equal(row.phase, 'unknown');
    assert.equal(row.launch_pid, null);
    assert.ok(row.revision >= 4, 'child claim and UNKNOWN transition were not observed');

    if (!withTestEvidence)
      assert.match(log, /current local retained-behavior\/static logs and CI\/CD build\/install evidence/);
    phase('unknown_readback');
    assert.ok(performance.now() - scenarioStarted < 60_000, 'initialized scenario exceeded its existing 60s budget');
  } finally {
    observed.close();
  }
}

const workerCases: RetargetCase[] = [
  [
    'initialized fixture refuses a dirty maintained lock',
    () => {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-'));
      roots.add(root);
      fixtureGit(root, ['init', '-q']);
      writeFileSync(path.join(root, 'bun.lock'), 'fixture lock');
      fixtureGit(root, ['add', '--', 'bun.lock']);
      fixtureGit(root, ['-c', 'user.name=fixture', '-c', 'user.email=fixture@invalid', 'commit', '-qm', 'fixture']);
      const captured = Buffer.from(fixtureGit(root, ['show', 'HEAD:bun.lock']));
      assertFixtureLockMatches(captured, readFileSync(path.join(root, 'bun.lock')));
      writeFileSync(path.join(root, 'bun.lock'), 'dirty fixture lock');
      assert.throws(
        () => assertFixtureLockMatches(captured, readFileSync(path.join(root, 'bun.lock'))),
        /fixture lock differs from maintained lock/,
      );
    },
  ],
];

export { workerCases, initializedParentWorkerFixture };
