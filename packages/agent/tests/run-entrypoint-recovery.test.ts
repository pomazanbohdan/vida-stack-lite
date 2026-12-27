import { afterAll, describe, expect, test } from 'bun:test';
import { boundedSpawnSync, executionBudget, pinnedEnvironment } from '../bin/bun.ts';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import type { CanonicalJsonObject as JsonObject } from '../src/contracts/canonical-json-core.ts';
import type { StateVersion } from '../src/host-state.ts';
import { loadRuntimeConfig, type FlowIntent, type WorkItemKind } from '../src/config/runtime-config.ts';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import { snapshotDeclaredSources, snapshotRuntimePackageSources } from '../src/orchestration/scoped-source-snapshot.ts';
import * as run from './helpers/run-entrypoint-test-support.ts';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';

const packageRoot = path.resolve(import.meta.dirname, '..');
const bundlePath = 'tools/agents';
const bundleDirs = ['src', 'dist', 'bin', 'tooling', 'schemas', 'instructions', 'templates'];
const copiedEntries = [...bundleDirs, 'package.json', 'TESTING.md', 'bun.lock', '.bun-version'];
const ordinaryDescribe = process.env.AGENT_RUNTIME_MUTATION_PART === 'bun' ? describe.skip : describe;
const v8CoverageMode = process.env.AGENT_RUNTIME_V8_COVERAGE === '1';
const liveInstallTest = v8CoverageMode ? test.skip : test;

const phaseBudget = executionBudget(undefined, 30_000);

function timing(stage: string, started: number) {
  process.stderr.write(JSON.stringify({ stage, elapsed_ms: performance.now() - started }) + '\n');
}

let sharedRecoveryBundle: string | undefined;
let sharedRecoveryRoot: string | undefined;
let sharedRecoveryBinding: string | undefined;
let recoveryOutcomeUnknown = false;
let recoveryFixtureFailed = false;

function copiedPackageBinding(bundle: string): string {
  const access = requireSafeRepositoryAccess(bundle);

  const files = copiedEntries
    .flatMap((entry) => {
      if (!fs.lstatSync(path.join(bundle, entry)).isDirectory()) return [entry];

      return fs
        .readdirSync(path.join(bundle, entry), { recursive: true, encoding: 'utf8' })
        .map((file) => path.posix.join(entry, file.replaceAll(path.sep, '/')))
        .filter((file) => fs.lstatSync(path.join(bundle, file)).isFile());
    })
    .sort()
    .map((file) => bundlePath + '/' + file);

  const snapshots = [];

  for (let index = 0; index < files.length; index += 512)
    snapshots.push(snapshotRuntimePackageSources(access, bundlePath, files.slice(index, index + 512)));

  return canonicalJsonDigest(snapshots);
}

function recoveryBundle(): string {
  if (recoveryOutcomeUnknown) throw new Error('Prior recovery child outcome prevents shared fixture reuse.');

  if (sharedRecoveryBundle) {
    verifyBinding();

    return sharedRecoveryBundle;
  }

  const started = performance.now();
  sharedRecoveryRoot = fs.mkdtempSync(path.join(tmpdir(), 'vida-recovery-package-'));
  sharedRecoveryBundle = path.join(sharedRecoveryRoot, bundlePath);
  fs.mkdirSync(sharedRecoveryBundle, { recursive: true });

  for (const entry of copiedEntries)
    fs.cpSync(path.join(packageRoot, entry), path.join(sharedRecoveryBundle, entry), {
      recursive: true,
      dereference: false,
      filter: (source) => path.resolve(source) !== path.join(packageRoot, 'dist', 'standalone'),
    });
  fs.symlinkSync(
    path.join(packageRoot, 'node_modules'),
    path.join(sharedRecoveryBundle, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  sharedRecoveryBinding = copiedPackageBinding(sharedRecoveryBundle);
  phaseBudget.remaining();
  timing('shared recovery package preparation', started);

  return sharedRecoveryBundle;
}

afterAll(() => {
  if (sharedRecoveryRoot && !recoveryOutcomeUnknown && !recoveryFixtureFailed)
    fs.rmSync(sharedRecoveryRoot, { recursive: true, force: true });
});

type Route = { workflow: string; kind: WorkItemKind; intent: FlowIntent };

const researchFirstRoutes: readonly Route[] = [
  { workflow: 'information_research_light', kind: 'research', intent: 'information_research' },
  { workflow: 'implementation_new', kind: 'feature', intent: 'implementation_new' },
  { workflow: 'implementation_change', kind: 'task', intent: 'implementation_change' },
  { workflow: 'bug_fix', kind: 'bug', intent: 'bug_fix' },
];

function readRecord(file: string) {
  return run.requireRecord(run.parseJsonUnknown(fs.readFileSync(file, 'utf8')), file);
}

function writeIntake(workDir: string, route: Route, revision: string) {
  fs.mkdirSync(workDir, { recursive: true });
  const relative = (name: string) => `.agent/work/session-work/${name}`;

  const put = (name: string, data: JsonObject) => fs.writeFileSync(path.join(workDir, name), JSON.stringify(data));

  put('scope.json', {
    schema: 'ImplementationScope/v1',
    scope_id: 'session-scope',
    work_id: 'session-work',
    source_revision: revision,
    ac_ids: ['AC-RESEARCH-1'],
    allowed_paths: ['AGENT.sidecar.md'],
    implementation_paths: ['AGENT.sidecar.md'],
    documentation_paths: [],
    changed_symbols: [],
    non_goals: ['Source mutation'],
    acceptance_trace: ['AC-RESEARCH-1'],
    behavior_trace: ['SR-RESEARCH-1'],
    test_trace: ['parallel wave and CAS fixture'],
    diagnostic_trace: ['fixture'],
    attribution: { thread_id: 'fixture-native-session', pointer: relative('intake.json') },
    owner: 'fixture',
    created_at: new Date().toISOString(),
  });
  put('acceptance.json', {
    schema: 'AcceptanceManifest/v1',
    id: 'session-acceptance',
    version: 1,
    ac_ids: ['AC-RESEARCH-1'],
    source: 'AGENT.sidecar.md',
    scope: 'session-scope',
    source_revision: revision,
    contracts: [
      {
        id: 'AC-RESEARCH-1',
        definition: 'Inspect the fixture without source mutation.',
        sr: 'SR-RESEARCH-1',
        evidence: ['fixture'],
      },
    ],
  });
  put('intake.json', {
    schema: 'VidaLocalSessionIntake/v1',
    native_session_handle: 'fixture-native-session',
    work_item: {
      schema: 'WorkItem/v1',
      id: 'session-work',
      provider: 'local',
      provider_type: 'Research',
      canonical_kind: route.kind,
      intent: route.intent,
      project_id: 'different-project',
      title: 'Read-only parallel research fixture',
      description: '',
      labels: [],
      risk_flags: [],
    },
    scope_path: relative('scope.json'),
    acceptance_path: relative('acceptance.json'),
    runtime_code_paths: ['vida-agent/bin/run.ts'],
    route: 'R2',
    risk: 'low',
    change_kind: 'fix',
  });
}

function initialize(root: string, route: Route, budget: ReturnType<typeof executionBudget>) {
  const bundle = recoveryBundle();
  fs.mkdirSync(path.join(root, bundlePath), { recursive: true });
  const externalConfig = path.join(root, 'source-config.yaml');
  fs.writeFileSync(
    externalConfig,
    fs
      .readFileSync(path.join(packageRoot, 'templates/agent-runtime.config.template.v1.yaml'), 'utf8')
      .replaceAll('{{REPOSITORY}}', 'ignored-repository')
      .replaceAll('{{REPOSITORY_PREFIX}}', 'IGNOREDREPOSITORY')
      .replaceAll('{{PROJECT}}', 'ignored-project')
      .replaceAll('{{PRODUCT_PREFIX}}', 'IGNOREDPROJECT')
      .replaceAll('{{BUNDLE}}', 'ignored-runtime'),
  );

  const target = ['--project-root', root, '--repository', 'different-repository', '--project', 'different-project'];

  const invoke = (command: string, extra: readonly string[], env: NodeJS.ProcessEnv = {}) => {
    const label = `recovery ${route.workflow}/${command}`;
    const args = [path.join(bundle, 'bin', command), ...target, ...extra];

    const options = {
      cwd: bundle,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 180_000,
      budget,
      diagnostics: true,
      env: pinnedEnvironment(process.execPath, { ...process.env, ...env }, bundle),
    } as const;

    const result: unknown = boundedSpawnSync(spawnSync, process.execPath, args, options, label);

    if (!run.isTerminalUtf8SpawnResult(result)) {
      recoveryOutcomeUnknown = true;
      throw Error(`${label} has an uncertain process outcome`);
    }

    return result;
  };

  const initialized = invoke('init.ts', [], { AGENT_RUNTIME_CONFIG: externalConfig });
  expect(initialized.status, initialized.stderr).toBe(0);
  expect(loadRuntimeConfig(root).runtime.bundle).toBe('vida-agent');
  expect(readRecord(path.join(root, '.agent/runtime-initialization.v1.json')).bundle).toBe('vida-agent');
  const source = snapshotDeclaredSources(requireSafeRepositoryAccess(root), ['AGENT.sidecar.md']);
  const workDir = path.join(root, '.agent', 'work', 'session-work');
  writeIntake(workDir, route, source.digest);

  const args = Object.entries({
    'work-path': bundlePath,
    'work-id': 'session-work',
    attempt: '1',
    'scope-digest': source.digest,
    team: 'default-development',
    kind: route.kind,
    intent: route.intent,
    workflow: route.workflow,
  }).flatMap(([key, value]) => ['--' + key, value]);

  const call = (extra: readonly string[] = [], status = 0) => {
    const result = invoke('run.ts', [...args, ...extra]);
    expect(result.status, result.stderr).toBe(status);
    const output = result.status === 0 ? result.stdout : result.stderr;

    const lines = output.split('\n').filter((line) => !line.startsWith('runtime call: '));

    return run.parseTestRunPayload(run.parseJsonUnknown(lines.join('\n')));
  };

  return { root, call, workDir, source, sharedChecks: route.workflow === researchFirstRoutes[0]?.workflow };
}

type Session = ReturnType<typeof initialize>;

const expected = (v: StateVersion) => ['--expected-revision', String(v.revision), '--expected-digest', v.digest];

const issue = (version: StateVersion) => [...expected(version), '--issue-wave', 'true'];

async function recover({ root, call, workDir, sharedChecks }: Session) {
  const prepared = call(['--intake', path.join(workDir, 'intake.json')]);
  const preparedActions = run.requireNextActions(prepared);
  const preparedVersion = run.requireStateVersion(prepared.state_version);

  const admittedIntake = readRecord(path.join(workDir, 'local-session-intake.v1.json'));

  if (!run.isStringArray(admittedIntake.runtime_code_paths)) throw Error('admitted runtime paths are invalid');
  expect(admittedIntake.runtime_code_paths).toContain('vida-agent/bin/run.ts');
  expect(admittedIntake.runtime_code_paths.every((file: string) => file.startsWith('vida-agent/'))).toBe(true);
  expect(preparedActions.length).toBeGreaterThan(1);

  // Interrupt durable reservation before history append, so issued actions cannot escape.
  const activationHistory = path.join(workDir, 'instruction-activation-history.jsonl');
  const lock = activationHistory + '.lock.lock';
  fs.writeFileSync(lock, JSON.stringify({ schema: 'SafeRepositoryAccessLock/v1', owner_pid: process.pid }));
  call(issue(preparedVersion), 1);
  fs.unlinkSync(lock);
  const { openConfiguredMastraSessionLedger } = await import('../src/orchestration/persistent-session-handoff.ts');

  const interruptedLedger = openConfiguredMastraSessionLedger(root);
  const interruptedSnapshot = interruptedLedger.resume('session-work', 1);
  interruptedLedger.close();

  if (!interruptedSnapshot) throw Error('interrupted session snapshot is missing');
  expect(interruptedSnapshot.state.research_wave_exposure).toBe('preparing');

  const reservedIssues = interruptedSnapshot.state.items
    .filter((item) => item.issue_id !== null)
    .map((item) => ({ action_id: item.request.action_id, issue_id: item.issue_id }));

  expect(reservedIssues).toHaveLength(preparedActions.length);
  expect(interruptedSnapshot.state.items.filter((item) => item.research_activation)).toHaveLength(1);
  expect(fs.existsSync(activationHistory)).toBe(false);
  // One copied bundle checks the shared incomplete status and report ingress.

  if (sharedChecks) {
    const status = call();
    expect(status.research_preparation_status).toBe('preparation_incomplete');
    expect(status.action_statuses?.every((item) => item.status === 'research_preparation_incomplete')).toBe(true);
  }

  const issued = call(issue(interruptedSnapshot.version));
  const issuedActions = run.requireIssuedActions(issued);
  const issuedVersion = run.requireStateVersion(issued.state_version);
  expect(issued.status).toBe('wave_recovered');
  expect(issued.research_preparation_status).toBe('exposure_possible');

  expect(issued.action_statuses?.every((item) => item.status === 'issued_outcome_uncertain')).toBe(true);

  for (const { action } of issuedActions) {
    expect(action.resolved_profile?.schema).toBe('ResolvedAgentProfile/v1');
    expect(action.resolved_profile?.enforcement_status).toBe('not_asserted');
  }

  const id = ({ request }: run.TestRunAction) => request.action_id;
  expect(issuedActions.map(id)).toEqual(preparedActions.map(id));
  expect(issuedActions.map(({ request, issue_id }) => ({ action_id: request.action_id, issue_id }))).toEqual(
    reservedIssues,
  );
  expect(issuedActions.every((item) => item.instruction_activation)).toBe(true);
  expect(new Set(issuedActions.map((item) => item.issue_id)).size).toBe(issuedActions.length);
  call(issue(issuedVersion), 1);

  return { issuedActions, issuedVersion };
}

function checkIngress(call: Session['call'], version: StateVersion, report: string) {
  const args = ['--report', report];
  expect(call([...issue(version), ...args], 1).code).toBe('GAP-VIDA-RUN-CLI-001');
  const deny = () => expect(call([...expected(version), ...args], 1).code).toBe('GAP-VIDA-RUN-REPORT-001');

  for (const body of ['x'.repeat(32769), '{']) {
    fs.writeFileSync(report, body);
    deny();
  }

  fs.writeFileSync(report, '{}');
  const secondLink = path.join(path.dirname(report), 'report-hardlink.json');
  fs.linkSync(report, secondLink);
  deny();
  fs.unlinkSync(secondLink);
}

function observation({ request: action, issue_id }: run.TestRunAction, digest: string) {
  if (!isStringValue(issue_id)) throw Error('issued action lacks its issue identity');
  const sourceId = `fixture-source-${action.assignment_index}`;

  const option_id = 'retain';
  const evidence_refs = [sourceId];
  const question = 'What does the fixture show?';

  const summary = JSON.stringify({
    schema: 'VidaResearchObservationOutput/v1',
    topic: `Read-only fixture research ${action.assignment_index}`,
    objective: 'Inspect fixture source without changing code.',
    question,
    source_refs: [
      {
        source_id: sourceId,
        source_kind: 'internal',
        locator: `AGENT.sidecar.md#fixture-${action.assignment_index}`,
        title: 'Fixture sidecar',
        claim: 'AC-RESEARCH-1 SR-RESEARCH-1: this fixture is read-only research.',
        retrieved_at: '2026-09-30T00:00:00Z',
        version_or_date: '2026-09-30',
        independence_group: 'fixture',
        digest,
      },
    ],
    findings: [
      {
        finding_id: `fixture-${action.assignment_index}`,
        statement: 'The fixture source is present.',
        source_ids: [sourceId],
        evidence_class: 'Code',
        status: 'confirmed',
      },
    ],
    evidence_classes: ['Code'],
    uncertainties: [],
    conflicts: [],
    br_ids: [],
    sr_ids: ['SR-RESEARCH-1'],
    ac_ids: ['AC-RESEARCH-1'],
    gap_ids: [],
    options: [{ option_id, label: 'Retain evidence', description: 'Preserve the read-only finding.', evidence_refs }],
    recommendation: { option_id, rationale: 'Fixture source supports the finding.', evidence_refs },
    completeness: {
      status: 'pass',
      required_questions: [question],
      answered_questions: [question],
      missing_questions: [],
      material_gaps: [],
      external_validation: {
        required: false,
        source_count: 0,
        minimum_sources: 0,
        status: 'not_required',
        live_check: null,
      },
    },
    readiness: 'informational',
  });

  return {
    schema: 'VidaSessionObservation/v1',
    action_id: action.action_id,
    issue_id,
    agent_id: `test-${action.assignment_index}`,
    tool_call_ref: `tool-${action.assignment_index}`,
    status: 'reported_complete',
    summary,
    output_digest: canonicalJsonDigest(summary),
    evidence_refs,
  };
}

async function checkRoute(root: string, route: Route, budget: ReturnType<typeof executionBudget>) {
  const session = initialize(root, route, budget);
  const { call, source, sharedChecks } = session;
  const { issuedActions, issuedVersion } = await recover(session);
  const reportFile = path.join(root, 'report.json');

  if (sharedChecks) checkIngress(call, issuedVersion, reportFile);
  const sourceEntry = source.entries[0];

  if (!sourceEntry?.sha256) throw Error('fixture source digest is missing');
  let version = issuedVersion;
  let final: ReturnType<typeof call> | undefined;
  const report = (status = 0) => call([...expected(version), '--report', reportFile], status);

  for (const item of issuedActions) {
    const outcome = observation(item, sourceEntry.sha256);

    if (item.request.assignment_index === 0) {
      fs.writeFileSync(reportFile, JSON.stringify({ ...outcome, action_id: 'wrong-action' }));
      report(1);
    }

    fs.writeFileSync(reportFile, JSON.stringify(outcome));
    final = report();
    expect(final.status).not.toBe('report_retrieved');
    const reportedVersion = run.requireStateVersion(final.state_version);
    expect(reportedVersion.revision).toBeGreaterThan(version.revision);
    version = reportedVersion;
  }

  if (!final) throw Error('report sequence produced no final result');
  const finalActions = run.requireNextActions(final);
  expect(final.resume_status).toBe('ready');
  expect(finalActions.length).toBeGreaterThan(0);
  expect(finalActions[0]?.request.wave_index).toBe(1);
  const replay = report();
  expect(replay.status).toBe('report_retrieved');
  expect(replay.state_version).toEqual(run.requireStateVersion(final.state_version));
  expect(run.requireIssuedActions(replay)).toEqual([]);
}

function verifyBinding(route?: Route) {
  if (!sharedRecoveryBundle || recoveryOutcomeUnknown) return;
  const started = performance.now();

  if (copiedPackageBinding(sharedRecoveryBundle) !== sharedRecoveryBinding) {
    recoveryOutcomeUnknown = true;
    throw Error('recovery package binding changed during the test');
  }

  if (route) timing(`recovery ${route.workflow} package immutability`, started);
}

ordinaryDescribe('vida-agent run entrypoint', () => {
  for (const route of researchFirstRoutes)
    liveInstallTest(
      `copied bundle recovers interrupted ${route.workflow} research preparation by CAS`,
      async () => {
        const budget = phaseBudget.child(180_000);
        const root = fs.mkdtempSync(path.join(tmpdir(), 'vida-run-session-'));
        const failures: unknown[] = [];

        try {
          await checkRoute(root, route, budget);
        } catch (error) {
          failures.push(error);
        }

        try {
          verifyBinding(route);

          if (!failures.length && !recoveryOutcomeUnknown) fs.rmSync(root, { recursive: true, force: true });
        } catch (error) {
          failures.push(error);
        }

        if (failures.length || recoveryOutcomeUnknown) {
          recoveryFixtureFailed = true;
          process.stderr.write(`Retained failed or nonterminal recovery fixture: ${root}\n`);
        }

        if (failures.length > 1) throw new AggregateError(failures, 'recovery test and finalization both failed');

        if (failures.length) throw failures[0];
      },
      180_000,
    );
});
