import { expect } from 'bun:test';
import { expectRejection } from './expect-rejection.ts';
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  existsSync,
  rmSync,
  renameSync,
  symlinkSync,
  linkSync,
  unlinkSync,
  truncateSync,
} from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync, type SpawnSyncOptionsWithStringEncoding } from 'node:child_process';
import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import {
  checkedCliObject,
  checkedRecord,
  checkedStringArray,
  cliChildDiagnostic,
  configureProfile,
  databaseState,
  fixture,
  json,
  parseFixtureJson,
  profileEffectArgs,
  profilePlanArgs,
  withRuntimeConfigFixtureCase,
  retainedSourceCorrectionFixture,
  requiredCliObject,
  requiredCliString,
  requiredElement,
  seedState,
  sha,
  source,
} from './runtime-config-rebind-fixture.ts';
import { expectCloseRegression, runWithReadAndCloseErrors } from './runtime-config-rebind-close-regression.ts';
import { rebindPlanSubstitutions } from './rebind-plan-substitutions.ts';
import { applyProfilePlan } from './rebind-check-profile.ts';

const retainedAssetTimeout = 60_000;

const streamRetainedAsset = () =>
  withRuntimeConfigFixtureCase(async () => {
    const assetBytes = Buffer.alloc(64 * 1024 * 1024 + 1, 0x5a);
    const retained = await retainedSourceCorrectionFixture('historical', assetBytes);
    const { f, assetPath, custodyPath, archivedBytes, read, completion } = retained;
    const before = databaseState(f);
    const absoluteAsset = path.join(f.root, assetPath);
    const linkedAsset = absoluteAsset + '.link';
    expect(readFileSync(path.join(f.root, custodyPath))).toEqual(archivedBytes);
    expect((await read()).transition).toEqual(completion);

    linkSync(absoluteAsset, linkedAsset);

    try {
      await expectRejection(read(), /asset.*(unsafe|regular file|hardlink)|hard link/i);
    } finally {
      unlinkSync(linkedAsset);
    }

    truncateSync(absoluteAsset, assetBytes.length - 1);
    await expectRejection(read(), /source asset.*(unsafe|changed)/);
    truncateSync(absoluteAsset, assetBytes.length);
    await expectRejection(read(), /installed receipt, command PATH or native executable differs/);
    truncateSync(absoluteAsset, assetBytes.length - 1);
    appendFileSync(absoluteAsset, assetBytes.subarray(-1));

    const outside = mkdtempSync(path.join(tmpdir(), 'vida-source-custody-outside-'));
    const localParent = path.dirname(path.join(f.root, custodyPath));
    const relocated = path.join(outside, 'retained');
    renameSync(localParent, relocated);

    try {
      symlinkSync(relocated, localParent, process.platform === 'win32' ? 'junction' : 'dir');
      await expectRejection(read(), /ENOTDIR|unsafe|link|symlink|^reparse points are not allowed beneath root$/i);
      expect(readFileSync(path.join(relocated, path.basename(custodyPath)))).toEqual(archivedBytes);
    } finally {
      if (existsSync(localParent)) unlinkSync(localParent);
      renameSync(relocated, localParent);
      rmSync(outside, { recursive: true });
    }

    expect((await read()).transition).toEqual(completion);
    expect(databaseState(f)).toEqual(before);
  }, retainedAssetTimeout);

const preserveSourceFailures = async (_label: string, bodyError: Error | undefined) => {
  await withRuntimeConfigFixtureCase(async () => {
    const retained = await retainedSourceCorrectionFixture('historical');
    const before = databaseState(retained.f);
    const target = path.join(retained.f.root, retained.custodyPath);
    expectCloseRegression(await runWithReadAndCloseErrors(retained, target, bodyError), bodyError);
    expect((await retained.read()).transition).toEqual(retained.completion);
    expect(databaseState(retained.f)).toEqual(before);
  });
};

const preserveAssetFailures = async (_label: string, bodyError: Error | undefined) => {
  await withRuntimeConfigFixtureCase(async () => {
    const retained = await retainedSourceCorrectionFixture('historical');
    const before = databaseState(retained.f);
    const target = path.join(retained.f.root, retained.assetPath);
    expectCloseRegression(await runWithReadAndCloseErrors(retained, target, bodyError), bodyError);
    expect((await retained.read()).transition).toEqual(retained.completion);
    expect(databaseState(retained.f)).toEqual(before);
  });
};

const denyChangedBeforeimages = async () => {
  const retained = await retainedSourceCorrectionFixture('historical');
  const { f, archived, archivedBytes, custodyPath, request, read, writeSidecar } = retained;
  const before = databaseState(f);
  const first = requiredElement(archived.beforeimages, 0, 'retained Source beforeimage');
  const firstBytes = Buffer.from(first.bytes_base64, 'base64');
  firstBytes[0] = (firstBytes[0] ?? 0) ^ 1;

  const drifted = Buffer.from(
    json({
      ...archived,
      beforeimages: [{ ...first, bytes_base64: firstBytes.toString('base64') }, ...archived.beforeimages.slice(1)],
    }),
  );

  f.put(custodyPath, drifted);
  request.source_beforeimages.bytes = drifted.length;
  request.source_beforeimages.sha256 = sha(drifted);
  writeSidecar();
  await expectRejection(read(), /retained source beforeimage bytes differ/);
  f.put(custodyPath, archivedBytes);
  request.source_beforeimages.bytes = archivedBytes.length;
  request.source_beforeimages.sha256 = sha(archivedBytes);
  const restored = writeSidecar();
  expect((await read()).transition).toEqual(restored);
  expect(databaseState(f)).toEqual(before);
};

const surviveHostProgress = async () => {
  const {
    f,
    read,
    completion,
    changedPath,
    completedReceipt,
    receiptPath,
    operationPath,
    sidecarPath,
    report,
    request,
    writeSidecar,
  } = await retainedSourceCorrectionFixture('historical');

  const before = databaseState(f);
  const operation = readFileSync(path.join(f.root, operationPath));
  const sidecar = readFileSync(path.join(f.root, sidecarPath));
  seedState(f);
  const after = databaseState(f);
  expect(after.agent_host_state).not.toEqual(before.agent_host_state);
  expect((await read()).transition).toEqual(completion);

  const retainedReport = structuredClone(report);

  for (const change of [
    () => {
      report.publish_operation_id = request.operation_id;
    },
    () => {
      report.build_manifest.version = '0.0.0';
    },
    () => {
      report.ci_delivery.artifact_id = request.prior_system_update.artifact_id;
    },
  ]) {
    change();
    writeSidecar();
    await expectRejection(read(), /report does not bind the current package-native build and CI result/);
    Object.assign(report, structuredClone(retainedReport));
  }

  f.put(sidecarPath, sidecar);

  f.put(receiptPath, json({ ...f.receipt, config_digest: sha('foreign postimage') }));
  await expectRejection(read(), /closed source delivery configuration/);
  f.put(receiptPath, completedReceipt);
  const sourceBytes = readFileSync(path.join(f.root, changedPath));
  f.put(changedPath, Buffer.concat([sourceBytes, Buffer.from('\n// post-delivery drift\n')]));
  await expectRejection(read(), /closed source delivery current Source differs/);
  f.put(changedPath, sourceBytes);
  expect((await read()).transition).toEqual(completion);

  const operationRecord = checkedRecord(
    parseFixtureJson(new TextDecoder('utf-8', { fatal: true }).decode(operation)),
    'retained operation record',
  );

  const operationPlan = requiredCliObject(operationRecord, 'plan', 'retained operation plan');
  const planDigest = requiredCliString(operationRecord, 'plan_digest', 'retained operation plan digest');

  const retainedResult = checkedRecord(await read(), 'retained closed transition result');
  const retainedTransition = checkedRecord(retainedResult.transition, 'retained closed transition');
  const retainedFence = checkedRecord(retainedTransition.fence, 'retained closed transition fence');

  expect(retainedFence.binding).toEqual({
    schema: 'MaintenanceFenceBinding/v1',
    project_ids: checkedStringArray(operationPlan.project_ids, 'retained plan project IDs'),
    operation_id: requiredCliString(operationPlan, 'operation_id', 'retained plan operation ID'),
    manifest_digest: planDigest,
    request_digest: planDigest,
    bindings_digest: canonicalJsonDigest({
      selector: requiredCliString(operationPlan, 'selector_digest', 'retained plan selector'),
      state: requiredCliString(operationPlan, 'state_digest', 'retained plan state'),
    }),
    closure_digest: canonicalJsonDigest({
      old_receipt: requiredCliString(operationPlan, 'baseline_receipt', 'retained plan baseline receipt'),
      target: requiredCliString(operationPlan, 'target_config_digest', 'retained plan target'),
    }),
    bundle_digest: requiredCliString(operationPlan, 'bundle_digest', 'retained plan bundle'),
  });

  for (const mutate of rebindPlanSubstitutions) {
    const tampered = checkedRecord(
      parseFixtureJson(new TextDecoder('utf-8', { fatal: true }).decode(operation)),
      'retained operation record',
    );

    const plan = requiredCliObject(tampered, 'plan', 'retained operation plan');
    mutate(plan);
    tampered.plan_digest = canonicalJsonDigest({ schema: 'SourceDeliveryConfigRebindOperation/v1', plan });
    f.put(operationPath, json(tampered));
    await expectRejection(
      read(),
      /frozen operation invalid or foreign|source delivery close operation differs from its retained original bytes/,
    );
    f.put(operationPath, operation);
  }

  expect(readFileSync(path.join(f.root, operationPath))).toEqual(operation);
  expect(readFileSync(path.join(f.root, sidecarPath))).toEqual(sidecar);
  expect(databaseState(f)).toEqual(after);
};

const planProfile = async () => {
  const f = fixture();
  const before = readFileSync(path.join(f.root, '.agent/runtime-initialization.v1.json'));
  seedState(f, { native: true });
  const persisted = databaseState(f);

  const cliOptions: SpawnSyncOptionsWithStringEncoding = {
    cwd: f.root,
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
  };

  const cli = spawnSync(
    process.execPath,
    [path.join(source, 'bin/configure.ts'), ...profilePlanArgs(f.root, 'proposed.yaml')],
    cliOptions,
  );

  expect(cli.status, cliChildDiagnostic('configure profile plan child', cli)).toBe(0);
  const plan = checkedCliObject(parseFixtureJson(cli.stdout), 'configure profile plan result');
  expect(plan.status).toBe('planned');
  const approval = requiredCliString(plan, 'plan_digest', 'approved profile plan');
  expect(databaseState(f)).toEqual(persisted);
  expect(readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), 'utf8')).toBe(f.oldYaml);
  expect(readFileSync(path.join(f.root, '.agent/runtime-initialization.v1.json'))).toEqual(before);

  const applied = await applyProfilePlan(f.root, approval, 'profile apply');

  expect(applied.status).toBe('applied');
  expect(readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), 'utf8')).toBe(f.target);
  const after = parseFixtureJson(readFileSync(path.join(f.root, '.agent/runtime-initialization.v1.json'), 'utf8'));
  expect(after).toEqual({ ...f.receipt, config_digest: runtimeConfigDigest(loadRuntimeConfig(f.root)) });
  const appliedState = databaseState(f);
  expect(appliedState.agent_host_state).toEqual(persisted.agent_host_state);
  expect(appliedState.agent_host_mastra_session_ledger).toEqual(persisted.agent_host_mastra_session_ledger);
  expect(await configureProfile(profileEffectArgs(f.root, 'resume', approval))).toEqual(applied);
  expect(databaseState(f)).toEqual(appliedState);
};

export {
  streamRetainedAsset,
  retainedAssetTimeout,
  preserveSourceFailures,
  preserveAssetFailures,
  denyChangedBeforeimages,
  surviveHostProgress,
  planProfile,
};
