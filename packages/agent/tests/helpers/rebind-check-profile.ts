import { expect } from 'bun:test';
import { expectRejection } from './expect-rejection.ts';
import { Database } from 'bun:sqlite';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import {
  isExactProfileRebindDelta,
  readClosedSourceConfigTransition,
  runConfigureProfileRebind,
} from '../../bin/runtime-config-rebind.ts';
import { loadRuntimeConfig, parseRuntimeConfigYaml } from '../../src/config/runtime-config.ts';
import { HostStateStore } from '../../src/host-state.ts';
import { sessionHandoffDatabasePath } from '../../src/config/project-paths.ts';
import {
  checkedCliObject,
  configureProfile,
  databaseState,
  defaultProfileConfig,
  fixture,
  fixtureCall,
  json,
  profileEffectArgs,
  profileOperation,
  profilePlanArgs,
  requiredRuntimeAgentProfile,
  withAgentProfileChange,
  withProjectTitle,
  withoutPrewriterTemplateDelta,
} from './runtime-config-rebind-fixture.ts';

async function expectProfilePlanRefusal(root: string, diagnostic: string | RegExp, operation = profileOperation) {
  await expectRejection(configureProfile(profilePlanArgs(root, 'proposed.yaml', operation)), diagnostic);
  expect(existsSync(path.join(root, '.agent/work', operation))).toBe(false);
}

function interruptProfileEffect(root: string, mode: 'apply' | 'resume', approval: string, stop: string) {
  return fixtureCall(
    () =>
      runConfigureProfileRebind(
        { mode, projectRoot: root, operationId: profileOperation, approval },
        {
          onPhase: (phase) => {
            if (phase === stop) throw Error(`fixture interruption at ${stop}`);
          },
        },
      ),
    profileEffectArgs(root, mode, approval),
  );
}

const allowDelta = () => {
  const baseline = withAgentProfileChange(defaultProfileConfig(), 'architect', { reasoning: 'max' });
  const architect = withAgentProfileChange(baseline, 'architect', { reasoning: 'xhigh' });
  const executor = withAgentProfileChange(baseline, 'executor', { reasoning: 'low' });
  const validator = withAgentProfileChange(executor, 'reviewer-correctness', { reasoning: 'low' });
  const bothValidators = withAgentProfileChange(validator, 'reviewer-requirements', { reasoning: 'low' });
  expect(isExactProfileRebindDelta(baseline, baseline)).toBe(false);
  expect(isExactProfileRebindDelta(baseline, executor)).toBe(true);
  expect(isExactProfileRebindDelta(baseline, validator)).toBe(true);
  expect(isExactProfileRebindDelta(baseline, bothValidators)).toBe(true);
  expect(isExactProfileRebindDelta(baseline, architect)).toBe(true);
  expect(isExactProfileRebindDelta(baseline, withAgentProfileChange(architect, 'architect', { model: 'other' }))).toBe(
    false,
  );
  const team = baseline.teams['default-development'];

  if (!team) throw Error('Fixture team is missing');
  expect(team.roles['source-planner']).toBe('architect');

  const changedRole = {
    ...architect,
    teams: {
      ...architect.teams,
      'default-development': { ...team, roles: { ...team.roles, 'source-planner': 'executor' } },
    },
  };

  expect(isExactProfileRebindDelta(baseline, changedRole)).toBe(false);
  const profile = requiredRuntimeAgentProfile(architect, 'architect');
  expect(profile.tools_policy).not.toBe('developer');

  const changedTools = {
    ...architect,
    agents: {
      ...architect.agents,
      profiles: { ...architect.agents.profiles, architect: { ...profile, tools_policy: 'developer' as const } },
    },
  };

  expect(isExactProfileRebindDelta(baseline, changedTools)).toBe(false);
  expect(isExactProfileRebindDelta(baseline, withProjectTitle(architect, 0, 'changed'))).toBe(false);
  expect(isExactProfileRebindDelta(baseline, withProjectTitle(validator, 0, 'changed'))).toBe(false);
};

const preserveOptional = () => {
  const original = withoutPrewriterTemplateDelta(defaultProfileConfig());
  const profiles = Object.fromEntries(Object.entries(original.agents.profiles).filter(([id]) => id !== 'architect'));
  const baseline = parseRuntimeConfigYaml(json({ ...original, agents: { ...original.agents, profiles } }));
  const executor = parseRuntimeConfigYaml(json(withAgentProfileChange(baseline, 'executor', { reasoning: 'low' })));
  const architect = requiredRuntimeAgentProfile(original, 'architect');

  const withArchitect = parseRuntimeConfigYaml(
    json({ ...baseline, agents: { ...baseline.agents, profiles: { ...profiles, architect } } }),
  );

  const executorWithArchitect = parseRuntimeConfigYaml(
    json(withAgentProfileChange(withArchitect, 'executor', { reasoning: 'low' })),
  );

  expect(isExactProfileRebindDelta(baseline, baseline)).toBe(false);
  expect(isExactProfileRebindDelta(baseline, executor)).toBe(true);
  expect(isExactProfileRebindDelta(baseline, executorWithArchitect)).toBe(false);
  expect(isExactProfileRebindDelta(withArchitect, executor)).toBe(false);
};

const profileIntegrationTimeout = 45_000;

const rejectInvalidOperation = async () => {
  const f = fixture();
  const operationPath = '.agent/work/fixture-rebind/runtime-config-delivery-operation.v1.json';
  const invalidOperation = json({ schema: 'SourceDeliveryConfigRebindOperation/v1' });
  f.put(operationPath, invalidOperation);
  const before = databaseState(f);
  const config = loadRuntimeConfig(f.root);
  const database = new Database(sessionHandoffDatabasePath(f.root, config), { readonly: true, strict: true });

  try {
    const store = new HostStateStore(database, f.workspace);
    await expectRejection(
      readClosedSourceConfigTransition(f.root, config, 'fixture-rebind', store),
      /frozen operation invalid or foreign/,
    );
  } finally {
    database.close();
  }

  expect(readFileSync(path.join(f.root, operationPath), 'utf8')).toBe(invalidOperation);
  expect(databaseState(f)).toEqual(before);
};

async function applyProfilePlan(root: string, approval: string, label: string) {
  return checkedCliObject(await configureProfile(profileEffectArgs(root, 'apply', approval)), label);
}

export {
  profileIntegrationTimeout,
  allowDelta,
  preserveOptional,
  rejectInvalidOperation,
  expectProfilePlanRefusal,
  applyProfilePlan,
  interruptProfileEffect,
};
