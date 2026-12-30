import { expect, spyOn } from 'bun:test';
import { expectRejection } from './expect-rejection.ts';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { loadRuntimeConfig, parseRuntimeConfigYaml, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { type WorkState } from '../../src/host-state.ts';
import * as scopedSourceSnapshots from '../../src/orchestration/scoped-source-snapshot.ts';
import {
  checkedCliObject,
  checkedFixtureInitializationReceipt,
  configureProfile,
  databaseState,
  fence,
  fixture,
  json,
  persistedEffectDenialCases,
  profileEffectArgs,
  profileOperation,
  profilePlanArgs,
  withRuntimeConfigFixtureCase,
  recoveryFixture,
  retainedSourceCorrectionFixture,
  requiredCliString,
  runReconcileArtifacts,
  seedState,
  sourceCorrectionNativeRuntime,
  sourceCorrectionRebindWithNative,
  withAgentProfileChange,
  withDatabase,
} from './runtime-config-rebind-fixture.ts';
import { interruptProfileEffect, applyProfilePlan } from './rebind-check-profile.ts';

const verifyBeforeimages = async () => {
  const fixture = await retainedSourceCorrectionFixture();
  const before = databaseState(fixture.f);
  const readSnapshot = spyOn(scopedSourceSnapshots, 'snapshotDeclaredSources');

  try {
    expect(await fixture.read()).toMatchObject({
      status: 'closed_config_transition_proven',
      caller_owner_cas_required: true,
      writes_host_state: false,
      runtime_accepted: false,
      transition: fixture.completion,
      transition_digest: canonicalJsonDigest(fixture.completion),
    });
    expect(readSnapshot.mock.calls.map(([, paths]) => paths)).toEqual([
      fixture.request.new_source.entries.map((entry) => entry.path),
      ['.agent/active-runtime-selector.v1.json', 'package.json'],
    ]);
  } finally {
    readSnapshot.mockRestore();
  }

  const original = { ...fixture.request.config };

  for (const changed of [
    { baseline_config_digest: original.target_config_digest },
    { current_yaml_sha256: '0'.repeat(64) },
    { receipt_sha256: '0'.repeat(64) },
    { initialization_schema_digest: '0'.repeat(64) },
  ]) {
    Object.assign(fixture.request.config, original, changed);
    fixture.writeSidecar();
    await expectRejection(fixture.read(), /closed source delivery configuration/);
  }

  Object.assign(fixture.request.config, original);
  fixture.writeSidecar();
  expect(databaseState(fixture.f)).toEqual(before);
};

const applyReasoning = async () => {
  const f = fixture();
  const baseline = withAgentProfileChange(parseRuntimeConfigYaml(f.oldYaml), 'architect', { reasoning: 'max' });
  const target = withAgentProfileChange(baseline, 'architect', { reasoning: 'xhigh' });

  const baselineYaml = json(baseline),
    targetYaml = json(target);

  f.put('agent-runtime.config.v1.yaml', baselineYaml);
  f.put('.agent/runtime-initialization.v1.json', json({ ...f.receipt, config_digest: runtimeConfigDigest(baseline) }));
  f.put('profile-target.yaml', targetYaml);
  seedState(f, { native: true });
  const before = databaseState(f);
  const configPath = path.join(f.root, 'agent-runtime.config.v1.yaml');
  const receiptPath = path.join(f.root, '.agent/runtime-initialization.v1.json');
  const originalReceipt = readFileSync(receiptPath);

  const plan = checkedCliObject(await configureProfile(profilePlanArgs(f.root, 'profile-target.yaml')), 'profile plan');

  expect(plan.status).toBe('planned');
  expect(databaseState(f)).toEqual(before);
  expect(readFileSync(configPath, 'utf8')).toBe(baselineYaml);
  expect(readFileSync(receiptPath)).toEqual(originalReceipt);
  const approval = requiredCliString(plan, 'plan_digest', 'approved profile plan');
  const args = profileEffectArgs(f.root, 'apply', approval);
  const result = checkedCliObject(await configureProfile(args), 'applied profile');
  expect(result.status).toBe('applied');
  const config = loadRuntimeConfig(f.root);
  expect(config).toEqual(target);
  expect(readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), 'utf8')).toBe(targetYaml);
  expect(
    checkedFixtureInitializationReceipt(
      f,
      readFileSync(path.join(f.root, '.agent/runtime-initialization.v1.json'), 'utf8'),
    ).config_digest,
  ).toBe(runtimeConfigDigest(target));
  const appliedState = databaseState(f);
  expect(appliedState.agent_host_state).toEqual(before.agent_host_state);
  expect(appliedState.agent_host_mastra_session_ledger).toEqual(before.agent_host_mastra_session_ledger);
  expect(appliedState.agent_host_governance).toEqual(before.agent_host_governance);

  const appliedReceipt = readFileSync(receiptPath);
  expect(await configureProfile(args)).toEqual(result);
  expect(databaseState(f)).toEqual(appliedState);
  expect(readFileSync(configPath, 'utf8')).toBe(targetYaml);
  expect(readFileSync(receiptPath)).toEqual(appliedReceipt);
};

const recoverInterrupted = async () => {
  const f = fixture();
  const { work, identity } = seedState(f, { native: true });
  const original = parseRuntimeConfigYaml(f.oldYaml);
  const developer = withAgentProfileChange(original, 'executor', { model: 'gpt-6.1-terra', reasoning: 'xhigh' });

  const correctness = withAgentProfileChange(developer, 'reviewer-correctness', {
    model: 'swe-2-flash-medium',
    reasoning: 'medium',
  });

  const target = withAgentProfileChange(correctness, 'reviewer-requirements', {
    model: 'swe-2-flash-medium',
    reasoning: 'medium',
  });

  const yaml = JSON.stringify(target, null, 2) + '\n';
  f.put('profile-target.yaml', yaml);
  const configFile = path.join(f.root, 'agent-runtime.config.v1.yaml');
  const receiptFile = path.join(f.root, '.agent/runtime-initialization.v1.json');
  const receipt = readFileSync(receiptFile);
  const before = databaseState(f);

  const plan = checkedCliObject(await configureProfile(profilePlanArgs(f.root, 'profile-target.yaml')), 'profile plan');

  const approval = requiredCliString(plan, 'plan_digest', 'approved profile plan');
  expect(plan.status).toBe('planned');
  expect(databaseState(f)).toEqual(before);
  expect(readFileSync(configFile, 'utf8')).toBe(f.oldYaml);

  await expectRejection(configureProfile(profileEffectArgs(f.root, 'apply', '0'.repeat(64))), /differs from approval/);
  expect(fence(f)).toBeNull();
  expect(readFileSync(receiptFile)).toEqual(receipt);

  await expectRejection(
    interruptProfileEffect(f.root, 'apply', approval, 'yaml_published'),
    /fixture interruption at yaml_published/,
  );
  expect(readFileSync(configFile, 'utf8')).toBe(yaml);
  expect(readFileSync(receiptFile)).toEqual(receipt);
  expect(fence(f)?.status).toBe('held');
  await expectRejection(
    interruptProfileEffect(f.root, 'resume', approval, 'released'),
    /fixture interruption at released/,
  );
  expect(fence(f)?.status).toBe('released');
  const adopted = databaseState(f);
  expect(adopted.agent_host_state).toEqual(before.agent_host_state);
  expect(adopted.agent_host_mastra_session_ledger).toEqual(before.agent_host_mastra_session_ledger);
  expect(adopted.agent_host_governance).toEqual(before.agent_host_governance);

  const laterId = 'later-profile-work';
  const digest = runtimeConfigDigest(target);

  const later: WorkState = {
    ...work,
    binding: { ...work.binding, config_digest: digest, lifecycle_work_id: laterId },
    lifecycle: { ...work.lifecycle, config_binding: { ...work.lifecycle.config_binding, config_digest: digest } },
  };

  withDatabase(f, (db) =>
    db
      .query('INSERT INTO agent_host_state VALUES(?,?,?,?,?,?)')
      .run(
        f.workspace,
        'work',
        JSON.stringify([identity.repository_id, identity.project_ids, identity.integrations_digest, laterId]),
        later.revision,
        json(later),
        canonicalJsonDigest(later),
      ),
  );
  const afterLaterWork = databaseState(f);
  const resume = () => configureProfile(profileEffectArgs(f.root, 'resume', approval));
  const result = checkedCliObject(await resume(), 'resumed profile operation');
  expect(result.status).toBe('applied');
  expect(result.target_config_digest).toBe(digest);
  expect(checkedFixtureInitializationReceipt(f, readFileSync(receiptFile, 'utf8')).config_digest).toBe(digest);
  expect(await resume()).toEqual(result);
  expect(databaseState(f)).toEqual(afterLaterWork);
  f.put('agent-runtime.config.v1.yaml', f.oldYaml);
  await expectRejection(resume(), /cannot precede target YAML/);
  expect(databaseState(f)).toEqual(afterLaterWork);
};

const adoptBaseline = async () => {
  const f = fixture();
  seedState(f, { native: true });
  f.put('accepted.yaml', f.oldYaml);
  f.put('agent-runtime.config.v1.yaml', f.target);
  const args = profilePlanArgs(f.root, 'agent-runtime.config.v1.yaml');
  await expectRejection(configureProfile(args), /unchanged baseline YAML and receipt/);

  const plan = checkedCliObject(
    await configureProfile([...args, '--profile-baseline', 'accepted.yaml']),
    'profile adoption plan',
  );

  const approval = requiredCliString(plan, 'plan_digest', 'approved profile adoption');
  const before = databaseState(f);

  const result = await applyProfilePlan(f.root, approval, 'applied profile adoption');

  expect(result.status).toBe('applied');
  const config = loadRuntimeConfig(f.root);
  expect(readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), 'utf8')).toBe(f.target);
  expect(result.target_config_digest).toBe(runtimeConfigDigest(config));
  const appliedState = databaseState(f);
  expect(appliedState.agent_host_state).toEqual(before.agent_host_state);
  expect(appliedState.agent_host_mastra_session_ledger).toEqual(before.agent_host_mastra_session_ledger);
};

const refuseRetainedEffect = async (
  _effect: string,
  setup: (typeof persistedEffectDenialCases)[number][1],
  diagnostic: RegExp,
) => {
  await withRuntimeConfigFixtureCase(async () => {
    const f = fixture();
    seedState(f, setup);
    const before = databaseState(f);
    const receipt = readFileSync(path.join(f.root, '.agent/runtime-initialization.v1.json'));
    await expectRejection(configureProfile(profilePlanArgs(f.root, 'proposed.yaml')), diagnostic);
    expect(existsSync(path.join(f.root, '.agent/work', profileOperation))).toBe(false);
    expect(readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), 'utf8')).toBe(f.oldYaml);
    expect(readFileSync(path.join(f.root, '.agent/runtime-initialization.v1.json'))).toEqual(receipt);
    expect(databaseState(f)).toEqual(before);
  });
};

const settleRecovery = async (status: 'PASS' | 'FAIL') => {
  const { f, input, call, observation } = recoveryFixture(),
    before = databaseState(f);

  const prepared = await call('prepare');
  expect(prepared.status).toBe('reserved');
  expect(prepared.request.historicalOwner).not.toBe(input.callerSession);
  const resumed = { ...input, request: prepared.request };
  expect((await call('inspect', resumed)).status).toBe('reserved');
  expect((await call('begin', resumed)).status).toBe('commit_unknown');
  const observed = observation(prepared.operation, status);
  const settled = await call('complete', { ...resumed, observation: observed });
  expect(settled.status).toBe('applied');
  expect(settled.rights_granted).toBe(false);
  expect(settled.runtime_acceptance).toBe(false);
  expect(settled.native_dispatch_performed).toBe(false);
  expect((await call('complete', { ...resumed, observation: observed })).operation).toEqual(settled.operation);
  const changed = structuredClone(observed);
  changed.observation.result = { findings: ['Different retained body'] };
  await Promise.resolve(
    expect(call('complete', { ...resumed, observation: changed })).rejects.toThrow(/result conflict/),
  );
  const after = databaseState(f);
  expect(after.agent_host_state).toEqual(before.agent_host_state);
  expect(after.agent_host_mastra_session_ledger).toEqual(before.agent_host_mastra_session_ledger);
};

const preserveUnknown = async () => {
  const { f, input, call, observation } = recoveryFixture();

  const prepared = await call('prepare'),
    resumed = { ...input, request: prepared.request };

  await Promise.resolve(
    expect(call('complete', { ...resumed, observation: observation(prepared.operation) })).rejects.toThrow(
      /reissue forbidden/,
    ),
  );
  await call('begin', resumed);
  const before = databaseState(f);
  expect((await call('inspect', resumed)).status).toBe('commit_unknown');
  await Promise.resolve(expect(call('begin', resumed)).rejects.toThrow(/reissue forbidden/));
  await Promise.resolve(expect(call('prepare')).rejects.toThrow(/reservation exists/));
  await Promise.resolve(expect(call('inspect', input)).rejects.toThrow(/shape/));
  const foreign = { ...resumed, callerSession: 'fixture-foreign' };
  await Promise.resolve(expect(call('inspect', foreign)).rejects.toThrow(/request changed/));
  const mismatchedObservation = observation(prepared.operation);
  mismatchedObservation.caller_session = 'fixture-foreign';
  await Promise.resolve(
    expect(call('complete', { ...resumed, observation: mismatchedObservation })).rejects.toThrow(/observation differs/),
  );
  const altered = observation(prepared.operation);
  altered.controller_id = 'foreign';
  await Promise.resolve(
    expect(call('complete', { ...resumed, observation: altered })).rejects.toThrow(/observation differs/),
  );
  expect(databaseState(f)).toEqual(before);
};

const denyStaleSource = async () => {
  const { f, input, call, observation } = recoveryFixture();

  const prepared = await call('prepare'),
    resumed = { ...input, request: prepared.request };

  await call('begin', resumed);
  const before = databaseState(f);
  f.put('.githooks/pre-commit', 'Concurrent scoped edit');
  await Promise.resolve(
    expect(call('complete', { ...resumed, observation: observation(prepared.operation) })).rejects.toThrow(),
  );
  expect(databaseState(f)).toEqual(before);
};

const denyControllerDrift = async () => {
  const { f, input, call } = recoveryFixture({ fullSource: true });

  const prepared = await call('prepare'),
    resumed = { ...input, request: prepared.request };

  const before = databaseState(f);
  f.put(
    'packages/agent/src/runtime-kernel.ts',
    readFileSync(path.join(f.root, 'packages/agent/src/runtime-kernel.ts'), 'utf8') +
      '\n// Injected controller drift\n',
  );
  await Promise.resolve(expect(call('begin', resumed)).rejects.toThrow(/request changed/));
  expect(databaseState(f)).toEqual(before);
};

const reviewCurrentDependencies = async () => {
  const { f, input, call, observation } = recoveryFixture();
  f.put('.githooks/pre-commit', 'Authorized Source correction before recovery prepare');
  const before = databaseState(f);

  const prepared = await call('prepare'),
    resumed = { ...input, request: prepared.request };

  expect(prepared.request.source.digest).not.toBe(prepared.request.context.original_source);
  await call('begin', resumed);
  expect((await call('complete', { ...resumed, observation: observation(prepared.operation) })).status).toBe('applied');
  const after = databaseState(f);
  expect(after.agent_host_state).toEqual(before.agent_host_state);
  expect(after.agent_host_mastra_session_ledger).toEqual(before.agent_host_mastra_session_ledger);
};

const denyMixedFlags = async () => {
  const { f, input, call } = recoveryFixture(),
    before = databaseState(f);

  await Promise.resolve(expect(call('prepare', input, ['--issue-wave', 'true'])).rejects.toThrow(/exact mode/));
  await Promise.resolve(expect(call('prepare', { ...input, baselinePath: 'missing.yaml' })).rejects.toThrow());
  await Promise.resolve(
    expect(call('prepare', { ...input, userInstructionRef: '' })).rejects.toThrow(/binding missing/),
  );
  expect(databaseState(f)).toEqual(before);
};

const fallbackNative = async () => {
  const previousPath = process.env.PATH,
    previousRuntime = sourceCorrectionNativeRuntime.value,
    previousRuntimePath = sourceCorrectionNativeRuntime.previousPath;

  try {
    await sourceCorrectionRebindWithNative({ root: tmpdir(), executable: process.execPath });
    sourceCorrectionNativeRuntime.value = null;

    const bunModule = await import('../../bin/bun.ts');
    expect(bunModule.standaloneRuntime({})).toBeNull();
  } finally {
    sourceCorrectionNativeRuntime.value = previousRuntime;

    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    sourceCorrectionNativeRuntime.previousPath = previousRuntimePath;
  }
};

const refuseRetiredCommands = async () => {
  const f = fixture();
  const before = databaseState(f);

  for (const [kind, mode] of [
    ['project-upgrade', 'plan'],
    ['runtime-config', 'plan'],
    ['runtime-config-delivery', 'repair-plan'],
    ['runtime-config-delivery', 'repair-withdraw'],
  ] as const) {
    await expectRejection(
      runReconcileArtifacts(['--kind', kind, '--mode', mode, '--project-root', f.root]),
      /unsupported artifact repair kind/,
    );
  }

  expect(databaseState(f)).toEqual(before);
  expect(readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), 'utf8')).toBe(f.oldYaml);
  expect(readFileSync(path.join(f.root, '.agent/runtime-initialization.v1.json'), 'utf8')).toBe(json(f.receipt));
};

export {
  verifyBeforeimages,
  applyReasoning,
  recoverInterrupted,
  adoptBaseline,
  refuseRetainedEffect,
  settleRecovery,
  preserveUnknown,
  denyStaleSource,
  denyControllerDrift,
  reviewCurrentDependencies,
  denyMixedFlags,
  fallbackNative,
  refuseRetiredCommands,
};
