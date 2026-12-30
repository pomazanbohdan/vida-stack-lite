import { expect, test } from 'bun:test';
import { readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { readAppliedRuntimeConfigRebind, runConfigureProfileRebind } from '../bin/runtime-config-rebind.ts';
import { loadRuntimeConfig, parseRuntimeConfigYaml, runtimeConfigDigest } from '../src/config/runtime-config.ts';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { expectRejection } from './helpers/expect-rejection.ts';
import {
  approveProfilePlan,
  seedState,
  checkedCliObject,
  configureProfile,
  databaseState,
  deliveryFixture,
  fence,
  fixture,
  json,
  parseFixtureJson,
  profileEffectArgs,
  profileOperation,
  profilePlanArgs,
  registerRuntimeConfigFixtureCleanup,
  requiredCliString,
  withoutPrewriterTemplateDelta,
  withAgentProfileChange,
} from './helpers/runtime-config-rebind-fixture.ts';

registerRuntimeConfigFixtureCleanup();

const configPath = 'agent-runtime.config.v1.yaml';
const receiptPath = '.agent/runtime-initialization.v1.json';
const operationDirectory = `.agent/work/${profileOperation}`;
const standardOperation = `${operationDirectory}/runtime-config-rebind-operation.v1.json`;
const deliveryOperation = `${operationDirectory}/runtime-config-delivery-operation.v1.json`;

test.each(['source', 'consumer'])(
  'prewriter operation binds only the maintained workflow addition and repeats without writes (%s)',
  async (kind) => {
    const f = fixture({ sourceMode: kind === 'source' ? 'historical' : false });
    const target = parseRuntimeConfigYaml(f.oldYaml);
    const before = withoutPrewriterTemplateDelta(target);
    f.put(configPath, json(before));
    f.put(receiptPath, json({ ...f.receipt, config_digest: runtimeConfigDigest(before) }));
    const id = 'prewriter-config-test';
    const root = ['--project-root', f.root];

    const plan = [
      'plan',
      ...root,
      '--prewriter-target',
      'next.yaml',
      '--operation',
      id,
      '--actor',
      'fixture-operator',
      '--instruction-ref',
      'fixture:prewriter',
    ];

    const command = (mode: string, approval: string) =>
      configureProfile([mode, ...root, '--prewriter-operation', id, '--approve-plan', approval]);

    await expectRejection(
      configureProfile([...plan, '--profile-baseline', 'old.yaml']),
      /excludes other configuration inputs/,
    );
    await expectRejection(
      configureProfile(plan.map((value) => (value === id ? profileOperation : value))),
      /prewriter-config-/,
    );
    f.put('next.yaml', f.target);
    await expectRejection(configureProfile(plan), /exact maintained prewriter/);
    const reasoning = target.agents.profiles.architect?.reasoning === 'high' ? 'low' : 'high';
    f.put('next.yaml', json(withAgentProfileChange(target, 'architect', { reasoning })));
    await expectRejection(configureProfile(plan), /exact maintained prewriter/);
    f.put('next.yaml', f.oldYaml);
    const result = checkedCliObject(await configureProfile(plan), 'prewriter plan');
    const digest = requiredCliString(result, 'plan_digest', 'prewriter approval');
    expect(runtimeConfigDigest(loadRuntimeConfig(f.root))).toBe(runtimeConfigDigest(before));
    await expectRejection(command('apply', '0'.repeat(64)), /plan digest differs/);
    const baselineYaml = readFileSync(path.join(f.root, configPath), 'utf8');
    f.put(configPath, baselineYaml + '\n');
    await expectRejection(command('apply', digest), /YAML|baseline|approved/);
    f.put(configPath, baselineYaml);
    const applied = await command('apply', digest);
    expect(applied).toMatchObject({
      status: 'applied',
      operation_id: id,
      target_config_digest: runtimeConfigDigest(target),
    });
    const read = () => readAppliedRuntimeConfigRebind(f.root, loadRuntimeConfig(f.root), id);
    const edge = read();
    expect(edge.value.maintenance_released).toBe(true);
    expect(edge.value.plan.old_config_digest).toBe(runtimeConfigDigest(before));
    expect(await command('resume', digest)).toEqual(applied);
    expect(await command('apply', digest)).toEqual(applied);
    expect(read().bytes).toEqual(edge.bytes);
    expect(readFileSync(path.join(f.root, configPath), 'utf8')).toBe(f.oldYaml);
  },
  30000,
);

function planDelivery(root: string) {
  return configureProfile([...profilePlanArgs(root, configPath), '--profile-baseline', 'accepted-baseline.yaml']);
}

async function approveDelivery(root: string): Promise<string> {
  const plan = checkedCliObject(await planDelivery(root), 'profile delivery plan');
  expect(plan.status).toBe('planned');
  expect(plan.operation_path).toBe(deliveryOperation);

  return requiredCliString(plan, 'plan_digest', 'profile delivery approval');
}

function interruptApply(projectRoot: string, approval: string, cutoff: string) {
  return runConfigureProfileRebind(
    { mode: 'apply', projectRoot, operationId: profileOperation, approval },
    {
      onPhase(phase) {
        if (phase === cutoff) throw new Error('injected profile apply interruption');
      },
    },
  );
}

test('delivered profile adopts only the authored receipt and preserves historical state', async () => {
  const f = fixture({ sourceMode: true });
  seedState(f, { native: true });
  f.put('accepted-baseline.yaml', f.oldYaml);
  f.put(configPath, f.target);
  const before = databaseState(f);
  expect(before.agent_host_state.length).toBeGreaterThan(0);
  expect(before.agent_host_mastra_session_ledger.length).toBeGreaterThan(0);
  const authored = path.join(f.root, configPath);
  const authoredIdentity = statSync(authored, { bigint: true });
  const originalReceipt = readFileSync(path.join(f.root, receiptPath));
  await expectRejection(configureProfile(profilePlanArgs(f.root, configPath)), 'unchanged baseline YAML and receipt');
  const approval = await approveDelivery(f.root);
  const operationPath = path.join(f.root, deliveryOperation);

  const planned = checkedCliObject(
    parseFixtureJson(readFileSync(operationPath, 'utf8')),
    'planned profile delivery operation',
  );

  expect(planned).toMatchObject({ schema: 'SourceDeliveryConfigRebindOperation/v1', phase: 'planned' });
  expect(databaseState(f)).toEqual(before);
  expect(readFileSync(path.join(f.root, receiptPath))).toEqual(originalReceipt);

  const completed = checkedCliObject(
    await configureProfile(profileEffectArgs(f.root, 'apply', approval)),
    'applied profile delivery',
  );

  expect(completed.status).toBe('applied');
  expect(readFileSync(authored, 'utf8')).toBe(f.target);
  expect(statSync(authored, { bigint: true })).toMatchObject({
    dev: authoredIdentity.dev,
    ino: authoredIdentity.ino,
    mtimeNs: authoredIdentity.mtimeNs,
  });
  expect(parseFixtureJson(readFileSync(path.join(f.root, receiptPath), 'utf8'))).toEqual({
    ...f.receipt,
    config_digest: runtimeConfigDigest(loadRuntimeConfig(f.root)),
  });
  const after = databaseState(f);
  expect(after.agent_host_state).toEqual(before.agent_host_state);
  expect(after.agent_host_mastra_session_ledger).toEqual(before.agent_host_mastra_session_ledger);
  expect(await configureProfile(profileEffectArgs(f.root, 'resume', approval))).toEqual(completed);
  await expectRejection(configureProfile(['restore', ...profileEffectArgs(f.root, 'resume', approval).slice(1)]));
  expect(databaseState(f)).toEqual(after);
}, 30_000);

test('delivered profile denies a substituted baseline and changed authored target before receipt effects', async () => {
  const f = deliveryFixture();
  const before = databaseState(f);
  const receipt = readFileSync(path.join(f.root, receiptPath));
  f.put('accepted-baseline.yaml', f.target);
  await expectRejection(planDelivery(f.root), 'unchanged baseline YAML and receipt');
  expect(databaseState(f)).toEqual(before);
  f.put('accepted-baseline.yaml', f.oldYaml);
  const approval = await approveDelivery(f.root);
  const operation = readFileSync(path.join(f.root, deliveryOperation));
  f.put(configPath, f.oldYaml);
  await expectRejection(configureProfile(profileEffectArgs(f.root, 'apply', approval)), 'authored YAML bytes differ');
  expect(databaseState(f)).toEqual(before);
  expect(readFileSync(path.join(f.root, receiptPath))).toEqual(receipt);
  expect(readFileSync(path.join(f.root, deliveryOperation))).toEqual(operation);
}, 30_000);

test.each(['fence_acquired', 'fenced', 'receipt_rebound', 'applied', 'released'])(
  'delivered profile resumes interrupted %s without duplicating receipt effects',
  async (cutoff) => {
    const f = deliveryFixture();
    const before = databaseState(f);
    const originalReceipt = readFileSync(path.join(f.root, receiptPath));
    const approval = await approveDelivery(f.root);
    await expectRejection(interruptApply(f.root, approval, cutoff), 'injected profile apply interruption');

    const held = cutoff === 'fenced' ? fence(f) : null;

    if (cutoff === 'fenced') {
      const fencedState = databaseState(f);
      const operation = readFileSync(path.join(f.root, deliveryOperation));
      expect(held).toMatchObject({ status: 'held', binding: { operation_id: profileOperation } });

      await expectRejection(
        configureProfile(profileEffectArgs(f.root, 'resume', '0'.repeat(64))),
        'profile operation plan digest differs from approval',
      );
      expect(fence(f)).toEqual(held);
      expect(databaseState(f)).toEqual(fencedState);
      expect(readFileSync(path.join(f.root, configPath), 'utf8')).toBe(f.target);
      expect(readFileSync(path.join(f.root, receiptPath))).toEqual(originalReceipt);
      expect(readFileSync(path.join(f.root, deliveryOperation))).toEqual(operation);
    }

    const resume = () => configureProfile(profileEffectArgs(f.root, 'resume', approval));
    const completed = checkedCliObject(await resume(), 'resumed profile delivery');
    expect(completed.status).toBe('applied');
    expect(readFileSync(path.join(f.root, configPath), 'utf8')).toBe(f.target);
    const receipt = readFileSync(path.join(f.root, receiptPath));
    expect(parseFixtureJson(receipt.toString('utf8'))).toEqual({
      ...f.receipt,
      config_digest: runtimeConfigDigest(loadRuntimeConfig(f.root)),
    });
    const after = databaseState(f);
    expect(after.agent_host_state).toEqual(before.agent_host_state);
    expect(fence(f)).toMatchObject({
      status: 'released',
      binding: held?.binding ?? { operation_id: profileOperation },
    });
    const receiptFile = path.join(f.root, receiptPath);
    const { dev, ino, mtimeNs } = statSync(receiptFile, { bigint: true });
    expect(await resume()).toEqual(completed);
    expect(readFileSync(path.join(f.root, receiptPath))).toEqual(receipt);
    expect(statSync(receiptFile, { bigint: true })).toMatchObject({ dev, ino, mtimeNs });
    expect(databaseState(f)).toEqual(after);
  },
  30_000,
);

test('delivered profile rejects an ambiguous or retagged fenced standard operation', async () => {
  const f = fixture({ sourceMode: true });

  const approval = await approveProfilePlan(f.root);
  await expectRejection(interruptApply(f.root, approval, 'fenced'), 'injected profile apply interruption');
  const ordinaryPath = path.join(f.root, standardOperation);
  const deliveredPath = path.join(f.root, deliveryOperation);
  const operation = checkedCliObject(parseFixtureJson(readFileSync(ordinaryPath, 'utf8')), 'fenced standard operation');
  const retagged = { ...operation, schema: 'SourceDeliveryConfigRebindOperation/v1' };
  const before = databaseState(f);
  const receipt = readFileSync(path.join(f.root, receiptPath));

  f.put(deliveryOperation, json(retagged));
  await expectRejection(
    configureProfile(profileEffectArgs(f.root, 'resume', approval)),
    'profile operation is missing or ambiguous',
  );

  renameSync(ordinaryPath, ordinaryPath + '.before');
  await expectRejection(
    configureProfile(profileEffectArgs(f.root, 'resume', approval)),
    'frozen operation invalid or foreign',
  );

  const deliveryDigest = canonicalJsonDigest({ schema: retagged.schema, plan: retagged.plan });
  f.put(deliveryOperation, json({ ...retagged, plan_digest: deliveryDigest }));
  f.put(configPath, f.target);
  await expectRejection(configureProfile(profileEffectArgs(f.root, 'resume', deliveryDigest)), /maintenance/);
  expect(databaseState(f)).toEqual(before);
  expect(readFileSync(path.join(f.root, receiptPath))).toEqual(receipt);

  rmSync(deliveredPath);
  renameSync(ordinaryPath + '.before', ordinaryPath);
  f.put(configPath, f.oldYaml);

  const resumed = checkedCliObject(
    await configureProfile(profileEffectArgs(f.root, 'resume', approval)),
    'resumed original profile',
  );

  expect(resumed.status).toBe('applied');
}, 30_000);
