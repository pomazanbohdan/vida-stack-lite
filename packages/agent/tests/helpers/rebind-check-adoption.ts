import { expect, spyOn } from 'bun:test';
import { expectRejection } from './expect-rejection.ts';
import { readFileSync, existsSync, renameSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { runConfigureProfileRebind } from '../../bin/runtime-config-rebind.ts';
import * as runtimeConfig from '../../src/config/runtime-config.ts';
import { loadRuntimeConfig, parseRuntimeConfigYaml, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import {
  approveProfilePlan,
  checkedRecord,
  configureProfile,
  databaseState,
  fence,
  fixture,
  json,
  parseFixtureJson,
  profileEffectArgs,
  profileOperation,
  profilePlanArgs,
  requiredCliObject,
  requiredElement,
  requiredRuntimeAgentProfile,
  sha,
  withAgentProfileChange,
  withProjectTitle,
  withoutLastProject,
  withoutPrewriterTemplateDelta,
} from './runtime-config-rebind-fixture.ts';
import { applyProfilePlan, expectProfilePlanRefusal } from './rebind-check-profile.ts';

const refuseActiveDrift = async (adoption: boolean) => {
  const f = fixture();
  const activePath = 'agent-runtime.config.v1.yaml';
  const active = adoption ? f.target : f.oldYaml;

  if (adoption) {
    f.put(activePath, active);
    f.put('accepted.yaml', f.oldYaml);
  }

  const args = profilePlanArgs(f.root, adoption ? activePath : 'proposed.yaml');

  if (adoption) args.push('--profile-baseline', 'accepted.yaml');
  const edited = active + '\n# drift after active configuration load\n';
  const receiptPath = path.join(f.root, '.agent/runtime-initialization.v1.json');
  const receipt = readFileSync(receiptPath);
  const before = databaseState(f);
  const originalLoad = runtimeConfig.loadRuntimeConfig;
  let captured = false;

  const load = spyOn(runtimeConfig, 'loadRuntimeConfig').mockImplementation((root) => {
    const config = originalLoad(root);

    if (root === f.root && !captured) {
      captured = true;
      f.put(activePath, edited);
    }

    return config;
  });

  try {
    await expectRejection(configureProfile(args), /active profile YAML changed during planning/);
  } finally {
    load.mockRestore();
  }

  expect(captured).toBe(true);
  expect(readFileSync(path.join(f.root, activePath), 'utf8')).toBe(edited);
  expect(readFileSync(receiptPath)).toEqual(receipt);
  expect(existsSync(path.join(f.root, '.agent/work', profileOperation))).toBe(false);
  expect(databaseState(f)).toEqual(before);
};

const refuseBaseline = async () => {
  const f = fixture();
  const activePath = 'agent-runtime.config.v1.yaml';
  const invalidBytes = Buffer.concat([Buffer.from(f.oldYaml + '\n# malformed UTF-8 '), Buffer.from([0xff, 0x0a])]);
  f.put(activePath, invalidBytes);
  const receiptPath = path.join(f.root, '.agent/runtime-initialization.v1.json');
  const receipt = readFileSync(receiptPath);
  const before = databaseState(f);
  await expectRejection(
    configureProfile(profilePlanArgs(f.root, 'proposed.yaml')),
    /profile baseline YAML is not canonical UTF-8/,
  );
  expect(readFileSync(path.join(f.root, activePath))).toEqual(invalidBytes);
  expect(readFileSync(receiptPath)).toEqual(receipt);
  expect(existsSync(path.join(f.root, '.agent/work', profileOperation))).toBe(false);
  expect(databaseState(f)).toEqual(before);
};

const refuseBytes = async () => {
  const f = fixture();
  const activePath = 'agent-runtime.config.v1.yaml';
  const prefix = f.target + '\n# approved comment ';
  const target = prefix + '\uFFFD\n';
  const drift = Buffer.concat([Buffer.from(prefix), Buffer.from([0xff, 0x0a])]);
  f.put('proposed.yaml', target);
  const approval = await approveProfilePlan(f.root);
  const receiptPath = path.join(f.root, '.agent/runtime-initialization.v1.json');
  const receipt = readFileSync(receiptPath);

  await expectRejection(
    runConfigureProfileRebind(
      { mode: 'apply', projectRoot: f.root, operationId: profileOperation, approval },
      {
        onPhase(phase) {
          if (phase === 'yaml_published') f.put(activePath, drift);
        },
      },
    ),
    /authored YAML bytes differ/,
  );
  expect(fence(f)?.status).toBe('held');
  expect(readFileSync(path.join(f.root, activePath))).toEqual(drift);
  expect(readFileSync(receiptPath)).toEqual(receipt);

  f.put(activePath, target);
  expect(await configureProfile(profileEffectArgs(f.root, 'resume', approval))).toMatchObject({ status: 'applied' });
  expect(fence(f)?.status).toBe('released');
};

const rebindSource = async () => {
  const f = fixture({ sourceMode: true });
  const before = databaseState(f);
  const approval = await approveProfilePlan(f.root);
  expect(databaseState(f)).toEqual(before);

  const applied = await applyProfilePlan(f.root, approval, 'profile apply');

  expect(applied.status).toBe('applied');

  const adoptedConfig = loadRuntimeConfig(f.root),
    executor = requiredRuntimeAgentProfile(adoptedConfig, 'executor');

  expect(executor.model).toBe('gpt-6-luna');
  expect(executor.reasoning).toBe('max');
  expect(databaseState(f).agent_host_state).toEqual(before.agent_host_state);
  expect(existsSync(path.join(f.root, '.agent/active-runtime-selector.v1.json'))).toBe(false);
  expect(JSON.parse(readFileSync(path.join(f.root, '.agent/runtime-initialization.v1.json'), 'utf8'))).toEqual({
    ...f.receipt,
    config_digest: runtimeConfigDigest(loadRuntimeConfig(f.root)),
  });
  expect(await configureProfile(profileEffectArgs(f.root, 'resume', approval))).toEqual(applied);
};

const rejectLinks = async () => {
  const f = fixture({ sourceMode: true });
  const directory = path.join(f.root, f.bundle, 'src');
  renameSync(directory, directory + '-original');
  f.put('external/file.ts', '// outside Source');
  symlinkSync(path.join(f.root, 'external'), directory, process.platform === 'win32' ? 'junction' : 'dir');
  const before = databaseState(f);
  await expectRejection(configureProfile(profilePlanArgs(f.root, 'proposed.yaml')), /symlink|reparse|boundary|link/);
  expect(databaseState(f)).toEqual(before);
  const g = fixture({ sourceMode: true });

  for (let i = 0; i < 513; i++) g.put(g.bundle + '/src/config/entry-' + i + '.ts', '// bounded fixture');
  const otherBefore = databaseState(g);
  await expectRejection(configureProfile(profilePlanArgs(g.root, 'proposed.yaml')), /inventory exceeds the path bound/);
  expect(databaseState(g)).toEqual(otherBefore);
};

const rejectSubstitution = async () => {
  const f = fixture();
  const args = profilePlanArgs(f.root, 'proposed.yaml');
  const before = databaseState(f);

  const invalidReasoning = f.target.replace(
    /(    executor:\r?\n      model: [^\r\n]+\r?\n      reasoning:) medium/,
    '$1 123',
  );

  expect(invalidReasoning).not.toBe(f.target);
  f.put('proposed.yaml', invalidReasoning);
  await expectRejection(configureProfile(args), /validation failed/);
  const invalidModel = f.target.replace(/(    executor:\r?\n      model:) [^\r\n]+/, '$1 123');
  expect(invalidModel).not.toBe(f.target);
  f.put('proposed.yaml', invalidModel);
  await expectRejection(configureProfile(args), /validation failed/);
  f.put('proposed.yaml', f.target.replace(/(architect:\r?\n      model:) [^\r\n]+/, '$1 another-model'));
  await expectRejection(configureProfile(args), /only executor and reviewer model and reasoning/);
  expect(existsSync(path.join(f.root, '.agent/work', profileOperation))).toBe(false);
  expect(databaseState(f)).toEqual(before);
  const reasoningOnly = f.oldYaml.replace(/(model: gpt-6-sol\r?\n      reasoning:) high/, '$1 max');
  expect(reasoningOnly).not.toBe(f.oldYaml);
  f.put('proposed.yaml', reasoningOnly);
  await approveProfilePlan(f.root);
  expect(readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), 'utf8')).toBe(f.oldYaml);
  expect(databaseState(f)).toEqual(before);
};

const preserveMultipleProjects = async () => {
  const f = fixture({ sourceMode: 'historical', extraProject: true });
  const baseline = parseRuntimeConfigYaml(f.oldYaml);
  const target = parseRuntimeConfigYaml(f.target);
  const before = databaseState(f);

  for (const changed of [
    withProjectTitle(target, 1, 'foreign project change'),
    withoutPrewriterTemplateDelta(target),
    withAgentProfileChange(target, 'architect', { model: 'gpt-6.1-sol' }),
  ]) {
    f.put('proposed.yaml', json(changed));
    await expectProfilePlanRefusal(f.root, /only executor and reviewer model and reasoning/);
    expect(databaseState(f)).toEqual(before);
  }

  const withRemovedProject = withoutLastProject(target);
  f.put('proposed.yaml', json(withRemovedProject));
  await expectRejection(configureProfile(profilePlanArgs(f.root, 'proposed.yaml')));
  expect(existsSync(path.join(f.root, '.agent/work', profileOperation))).toBe(false);
  expect(databaseState(f)).toEqual(before);
  f.put('proposed.yaml', f.target);

  const schemaPath = 'schemas/runtime-initialization.v1.schema.json';
  const native = runtimeConfig.runtimePackageAccess();
  const verifiedRead = native.readVerifiedCaptureBytes;
  const captures: Buffer[] = [];

  const accessSpy = verifiedRead
    ? spyOn(runtimeConfig, 'runtimePackageAccess').mockImplementation(() => ({
        ...native,
        readVerifiedCaptureBytes(name: string, label: string, maxBytes?: number) {
          const bytes = verifiedRead.call(native, name, label, maxBytes);

          if (name === schemaPath && label === 'initialization schema') captures.push(Buffer.from(bytes));

          return bytes;
        },
      }))
    : undefined;

  let approval: string;

  try {
    approval = await approveProfilePlan(f.root);
  } finally {
    accessSpy?.mockRestore();
  }

  if (verifiedRead) {
    expect(captures).toHaveLength(1);
    const operationPath = path.join(f.root, '.agent/work', profileOperation, 'runtime-config-rebind-operation.v1.json');
    const operationBytes = readFileSync(operationPath);
    const operation = checkedRecord(parseFixtureJson(operationBytes.toString('utf8')), 'profile operation');
    const plan = requiredCliObject(operation, 'plan', 'profile operation plan');
    expect(plan.initialization_schema_digest).toBe(sha(requiredElement(captures, 0, 'verified schema bytes')));

    const receiptPath = path.join(f.root, '.agent/runtime-initialization.v1.json');
    const receipt = readFileSync(receiptPath);
    let freshReads = 0;

    const changedSchema = spyOn(runtimeConfig, 'runtimePackageAccess').mockImplementation(() => ({
      ...native,
      readVerifiedCaptureBytes(name: string, label: string, maxBytes?: number) {
        const bytes = verifiedRead.call(native, name, label, maxBytes);

        if (name !== schemaPath || label !== 'initialization schema') return bytes;
        freshReads++;

        return Buffer.concat([bytes, Buffer.from('\n')]);
      },
    }));

    try {
      await expectRejection(
        configureProfile(profileEffectArgs(f.root, 'apply', approval)),
        'current selector/schema/global state differs from plan',
      );
    } finally {
      changedSchema.mockRestore();
    }

    expect(freshReads).toBe(1);
    expect(readFileSync(receiptPath)).toEqual(receipt);
    expect(readFileSync(operationPath)).toEqual(operationBytes);
  }

  expect(databaseState(f)).toEqual(before);

  const applied = await applyProfilePlan(f.root, approval, 'profile apply');

  expect(applied.status).toBe('applied');
  const observed = loadRuntimeConfig(f.root);
  expect(observed.projects).toEqual(baseline.projects);
  expect(observed.integrations).toEqual(baseline.integrations);
  expect(observed.workflows).toEqual(baseline.workflows);
  expect(runtimeConfigDigest(observed)).toBe(runtimeConfigDigest(target));
};

export {
  refuseActiveDrift,
  refuseBaseline,
  refuseBytes,
  rebindSource,
  rejectLinks,
  rejectSubstitution,
  preserveMultipleProjects,
};
