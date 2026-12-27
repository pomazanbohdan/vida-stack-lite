import { expect, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { runConfigureProfileRebind } from '../../bin/runtime-config-rebind.ts';
import { retryPendingWorkspaceDatabaseCloses } from '../../src/config/workspace-database-raw.ts';
import { expectRejection, rejectionReason } from './expect-rejection.ts';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { loadRuntimeConfig, parseRuntimeConfigYaml, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { HostStateStore } from '../../src/host-state.ts';
import {
  approveProfilePlan,
  checkedCliObject,
  checkedFixtureInitializationReceipt,
  configureProfile,
  databaseState,
  fence,
  fixture,
  json,
  parseFixtureJson,
  profileEffectArgs,
  profileOperation,
  profilePlanArgs,
  withRuntimeConfigFixtureCase,
  requiredCliString,
  seedState,
  withAgentProfileChange,
  withDatabase,
  withoutPrewriterTemplateDelta,
} from './runtime-config-rebind-fixture.ts';
import type { FixtureDatabaseState, MaintenanceFenceAcquisition } from './runtime-config-rebind-fixture.ts';
import {
  expectProfilePlanRefusal,
  applyProfilePlan,
  interruptProfileEffect,
  profileIntegrationTimeout,
} from './rebind-check-profile.ts';

const followAdoption = async () => {
  const f = fixture({ sourceMode: 'historical' });
  const baseline = withoutPrewriterTemplateDelta(parseRuntimeConfigYaml(f.oldYaml));
  const target = withoutPrewriterTemplateDelta(parseRuntimeConfigYaml(f.target));
  const template = parseRuntimeConfigYaml(f.target);
  const targetYaml = json(target);
  const deliveryId = 'profile-config-prior-delivery';
  const deliveryPath = path.join(f.root, '.agent/work', deliveryId, 'runtime-config-delivery-operation.v1.json');
  const normalPath = path.join(f.root, '.agent/work', profileOperation, 'runtime-config-rebind-operation.v1.json');
  const receiptPath = path.join(f.root, '.agent/runtime-initialization.v1.json');
  f.put('accepted-baseline.yaml', json(baseline));
  f.put('agent-runtime.config.v1.yaml', targetYaml);
  f.put('.agent/runtime-initialization.v1.json', json({ ...f.receipt, config_digest: runtimeConfigDigest(baseline) }));

  const planned = checkedCliObject(
    await configureProfile([
      ...profilePlanArgs(f.root, 'agent-runtime.config.v1.yaml', deliveryId),
      '--profile-baseline',
      'accepted-baseline.yaml',
    ]),
    'receipt adoption plan',
  );

  expect(planned.status).toBe('planned');
  const approval = requiredCliString(planned, 'plan_digest', 'receipt adoption approval');

  const adopted = checkedCliObject(
    await configureProfile(profileEffectArgs(f.root, 'apply', approval, deliveryId)),
    'applied receipt adoption',
  );

  expect(adopted.status).toBe('applied');
  const deliveryBytes = readFileSync(deliveryPath);
  expect(parseFixtureJson(deliveryBytes.toString('utf8'))).toMatchObject({
    phase: 'applied',
    maintenance_released: true,
  });
  const before = databaseState(f);
  const receipt = readFileSync(receiptPath);

  for (const incompatible of [template, withAgentProfileChange(template, 'architect', { reasoning: 'high' })]) {
    f.put('proposed.yaml', json(incompatible));
    await expectProfilePlanRefusal(f.root, /only executor and reviewer model and reasoning/);
    expect(databaseState(f)).toEqual(before);
    expect(readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), 'utf8')).toBe(targetYaml);
    expect(readFileSync(receiptPath)).toEqual(receipt);
    expect(readFileSync(deliveryPath)).toEqual(deliveryBytes);
  }

  const next = withAgentProfileChange(target, 'executor', { reasoning: 'high' });
  f.put('proposed.yaml', json(next));
  const nextApproval = await approveProfilePlan(f.root);

  const applied = await applyProfilePlan(f.root, nextApproval, 'applied normal profile');

  expect(applied.status).toBe('applied');
  expect(parseFixtureJson(readFileSync(normalPath, 'utf8'))).toMatchObject({
    phase: 'applied',
    maintenance_released: true,
  });
  expect(readFileSync(deliveryPath)).toEqual(deliveryBytes);
  expect(runtimeConfigDigest(loadRuntimeConfig(f.root))).toBe(runtimeConfigDigest(next));
  expect(databaseState(f).agent_host_state).toEqual(before.agent_host_state);
};

const preserveSource = async (change: string) => {
  await withRuntimeConfigFixtureCase(async () => {
    const f = fixture({ sourceMode: 'historical' });
    const approval = await approveProfilePlan(f.root);
    await expectRejection(
      interruptProfileEffect(f.root, 'apply', approval, 'yaml_published'),
      /fixture interruption at yaml_published/,
    );
    const held = fence(f);
    expect(held?.status).toBe('held');
    const before = databaseState(f);

    if (change === 'source bytes') f.put(f.bundle + '/bin/run.ts', '// changed Source');
    else f.put('.agent/active-runtime-selector.v1.json', json({ schema: 'ActiveRuntimeSelector/v1' }));

    const expectedDenial =
      change === 'source bytes'
        ? /current runtime bundle differs from the approved profile plan/
        : /Source configuration rejects an active selector/;

    await expectRejection(configureProfile(profileEffectArgs(f.root, 'resume', approval)), expectedDenial);
    expect(fence(f)).toEqual(held);
    expect(databaseState(f)).toEqual(before);
    expect(readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), 'utf8')).toBe(f.target);
    expect(JSON.parse(readFileSync(path.join(f.root, '.agent/runtime-initialization.v1.json'), 'utf8'))).toEqual(
      f.receipt,
    );
  }, profileIntegrationTimeout);
};

async function interruptAndFailClose(root: string, approval: string) {
  const primary = new Error('fixture interruption at fenced');
  const secondary = new Error('fixture close failure');
  const close = Object.getOwnPropertyDescriptors(Database.prototype).close.value;

  if (!close) throw new Error('Expected Database.close');

  let armed = false;

  const spy = spyOn(Database.prototype, 'close').mockImplementation(function (this: Database, force) {
    if (armed && this.filename.startsWith(root + path.sep)) {
      armed = false;
      throw secondary;
    }

    close.call(this, force);
  });

  try {
    const failure = await rejectionReason(
      runConfigureProfileRebind(
        { mode: 'apply', projectRoot: root, operationId: profileOperation, approval },
        {
          onPhase(phase) {
            if (phase !== 'fenced') return;
            armed = true;
            throw primary;
          },
        },
      ),
    );

    if (!(failure instanceof AggregateError)) throw failure;
    const errors: readonly unknown[] = failure.errors;
    const [work, cleanup] = errors;
    expect(errors).toHaveLength(2);
    expect(work).toBe(primary);
    expect(cleanup instanceof Error && cleanup.cause).toBe(secondary);
  } finally {
    spy.mockRestore();
    retryPendingWorkspaceDatabaseCloses();
  }
}

const resumeOrdinary = async () => {
  const f = fixture();
  const receiptPath = path.join(f.root, '.agent/runtime-initialization.v1.json');
  const receipt = readFileSync(receiptPath);
  const approval = await approveProfilePlan(f.root);
  await interruptAndFailClose(f.root, approval);
  const held = fence(f);
  expect(held).toMatchObject({ status: 'held', binding: { operation_id: profileOperation } });
  const before = databaseState(f);
  const rollback = () => configureProfile(['restore', ...profileEffectArgs(f.root, 'resume', approval).slice(1)]);
  await expectRejection(rollback());
  expect(databaseState(f)).toEqual(before);
  expect(readFileSync(receiptPath)).toEqual(receipt);
  expect(readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), 'utf8')).toBe(f.oldYaml);

  const resumed = checkedCliObject(
    await configureProfile(profileEffectArgs(f.root, 'resume', approval)),
    'resumed ordinary profile',
  );

  expect(resumed.status).toBe('applied');
  expect(fence(f)).toMatchObject({ status: 'released', binding: held?.binding });
  const appliedReceipt = readFileSync(receiptPath);
  const after = databaseState(f);
  await expectRejection(rollback());
  expect(readFileSync(receiptPath)).toEqual(appliedReceipt);
  expect(databaseState(f)).toEqual(after);
};

const denyOperationalChanges = async () => {
  const f = fixture();
  const invalidTarget = f.target.replace(/^config_revision: (\d+)$/m, (_, n) => `config_revision: ${Number(n) + 1}`);
  expect(invalidTarget).not.toBe(f.target);
  const before = databaseState(f);
  const receipt = readFileSync(path.join(f.root, '.agent/runtime-initialization.v1.json'));
  f.put('proposed.yaml', invalidTarget);
  await expectRejection(
    configureProfile(profilePlanArgs(f.root, 'proposed.yaml')),
    /only executor and reviewer model and reasoning/,
  );
  expect(existsSync(path.join(f.root, '.agent/work', profileOperation))).toBe(false);
  f.put('proposed.yaml', f.target);
  const approval = await approveProfilePlan(f.root);
  f.put('agent-runtime.config.v1.yaml', f.target);
  await expectRejection(configureProfile(profileEffectArgs(f.root, 'apply', approval)), /wait for held/);
  expect(fence(f)).toBeNull();
  expect(databaseState(f)).toEqual(before);
  expect(readFileSync(path.join(f.root, '.agent/runtime-initialization.v1.json'))).toEqual(receipt);
};

const denyOwnerDrift = async (change: string) => {
  const f = fixture();
  const approval = await approveProfilePlan(f.root);
  const original: MaintenanceFenceAcquisition = HostStateStore.prototype['acquireMaintenanceFenceWithRecordedToken'];
  let injected: FixtureDatabaseState | undefined;
  HostStateStore.prototype.acquireMaintenanceFenceWithRecordedToken = function (
    this: HostStateStore,
    binding: Parameters<MaintenanceFenceAcquisition>[0],
    token: Parameters<MaintenanceFenceAcquisition>[1],
  ) {
    if (change === 'governance')
      withDatabase(f, (db) =>
        new HostStateStore(db, f.workspace).reserveOperation(
          'race',
          canonicalJsonDigest('operation'),
          canonicalJsonDigest('request'),
        ),
      );
    else seedState(f, change === 'queued ownership' ? { ticketStatus: 'queued' } : { native: change === 'journal' });
    injected = databaseState(f);

    return original.call(this, binding, token);
  };

  try {
    await expectRejection(
      configureProfile(profileEffectArgs(f.root, 'apply', approval)),
      /ownership|global state differs|governance effect pending\/unknown/,
    );
    expect(fence(f)).toBeNull();

    if (injected === undefined) throw Error('Fixture state injection was not recorded');
    expect(databaseState(f)).toEqual(injected);
    expect(readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), 'utf8')).toBe(f.oldYaml);
    expect(JSON.parse(readFileSync(path.join(f.root, '.agent/runtime-initialization.v1.json'), 'utf8'))).toEqual(
      f.receipt,
    );
  } finally {
    HostStateStore.prototype.acquireMaintenanceFenceWithRecordedToken = original;
  }
};

const preserveGovernance = async () => {
  const f = fixture();
  withDatabase(f, (db) => {
    const store = new HostStateStore(db, f.workspace);

    const operation = store.reserveOperation(
      'settled',
      canonicalJsonDigest('operation'),
      canonicalJsonDigest('request'),
    );

    if (operation === null) throw Error('Settled governance fixture reservation was denied');
    store.transitionOperation(operation, 'commit_unknown');
    store.transitionOperation(operation, 'applied', canonicalJsonDigest('result'));
  });
  const before = databaseState(f);
  const approval = await approveProfilePlan(f.root);

  const applied = await applyProfilePlan(f.root, approval, 'profile apply');

  expect(applied.status).toBe('applied');
  expect(databaseState(f).agent_host_governance).toEqual(before.agent_host_governance);
};

const preserveForeignMaintenance = async () => {
  const f = fixture();
  const approval = await approveProfilePlan(f.root);
  const original: MaintenanceFenceAcquisition = HostStateStore.prototype['acquireMaintenanceFenceWithRecordedToken'];
  let foreign: ReturnType<MaintenanceFenceAcquisition>['fence'] | undefined, before: FixtureDatabaseState | undefined;
  HostStateStore.prototype.acquireMaintenanceFenceWithRecordedToken = function (
    this: HostStateStore,
    binding: Parameters<MaintenanceFenceAcquisition>[0],
    token: Parameters<MaintenanceFenceAcquisition>[1],
  ) {
    withDatabase(f, (db) => {
      const owner = new HostStateStore(db, f.workspace, undefined, undefined, undefined, {
        principal: 'fixture:foreign-maintenance',
        projectIds: f.receipt.project_ids,
        verify: () => null,
      });

      foreign = owner.acquireMaintenanceFence({ ...binding, operation_id: 'foreign-operation' }).fence;
    });
    before = databaseState(f);

    return original.call(this, binding, token);
  };

  try {
    await expectRejection(
      configureProfile(profileEffectArgs(f.root, 'apply', approval)),
      /maintenance\/global state differs/,
    );

    if (foreign === undefined || before === undefined) throw Error('Foreign maintenance fixture was not recorded');
    expect(fence(f)).toEqual(foreign);
    expect(databaseState(f)).toEqual(before);
  } finally {
    HostStateStore.prototype.acquireMaintenanceFenceWithRecordedToken = original;
  }
};

const resumeAfterFence = async (phase: string) => {
  const f = fixture();
  const before = databaseState(f);
  const receiptPath = path.join(f.root, '.agent/runtime-initialization.v1.json');
  const receipt = readFileSync(receiptPath);
  const configPath = path.join(f.root, 'agent-runtime.config.v1.yaml');
  const approval = await approveProfilePlan(f.root);
  await expectRejection(interruptProfileEffect(f.root, 'apply', approval, phase), /fixture interruption at/);
  const beforeConfigWrite = phase === 'fence_acquired' || phase === 'fenced';
  expect(readFileSync(configPath, 'utf8')).toBe(beforeConfigWrite ? f.oldYaml : f.target);

  if (beforeConfigWrite) expect(readFileSync(receiptPath)).toEqual(receipt);
  expect(fence(f)?.status).toBe(phase === 'released' ? 'released' : 'held');
  const resume = () => configureProfile(profileEffectArgs(f.root, 'resume', approval));
  const applied = checkedCliObject(await resume(), 'resumed profile operation');
  expect(applied.status).toBe('applied');
  expect(readFileSync(configPath, 'utf8')).toBe(f.target);
  expect(fence(f)?.status).toBe('released');
  const after = databaseState(f);
  expect(after.agent_host_state).toEqual(before.agent_host_state);
  expect(after.agent_host_mastra_session_ledger).toEqual(before.agent_host_mastra_session_ledger);
  expect(after.agent_host_governance).toEqual(before.agent_host_governance);
  const appliedReceipt = readFileSync(receiptPath);
  expect(checkedFixtureInitializationReceipt(f, appliedReceipt.toString('utf8')).config_digest).toBe(
    runtimeConfigDigest(loadRuntimeConfig(f.root)),
  );
  expect(await resume()).toEqual(applied);
  expect(databaseState(f)).toEqual(after);
  expect(readFileSync(receiptPath)).toEqual(appliedReceipt);
};

export {
  followAdoption,
  preserveSource,
  resumeOrdinary,
  denyOperationalChanges,
  denyOwnerDrift,
  preserveGovernance,
  preserveForeignMaintenance,
  resumeAfterFence,
};
