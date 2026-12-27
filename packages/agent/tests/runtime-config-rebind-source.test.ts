import { expect, spyOn, test } from 'bun:test';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import * as repositoryAccess from '../src/config/safe-repository-access.ts';
import { expectRejection } from './helpers/expect-rejection.ts';
import {
  checkedCliObject,
  databaseState,
  fixture,
  configureProfile,
  json,
  profileEffectArgs,
  profileOperation,
  profilePlanArgs,
  recoveryFixture,
  registerRuntimeConfigFixtureCleanup,
  requiredCliString,
  sha,
  withRuntimeConfigFixtureCase,
} from './helpers/runtime-config-rebind-fixture.ts';

registerRuntimeConfigFixtureCleanup();

const configPath = 'agent-runtime.config.v1.yaml';
const receiptPath = '.agent/runtime-initialization.v1.json';
const selectorPath = '.agent/active-runtime-selector.v1.json';

const foreignSelector = json({
  schema: 'ActiveRuntimeSelector/v1',
  generation: 'foreign-selector',
  runtime: 'vida-agent',
  bundle_root: 'vida-agent',
  config_path: configPath,
  payload_manifest_sha256: sha('foreign'),
});

const timeout = 30_000;

test(
  'historical recovery rejects byte-only schema drift before beginning the reserved review',
  () =>
    withRuntimeConfigFixtureCase(async () => {
      const { f, input, call } = recoveryFixture();
      const { request } = await call('prepare');
      const before = databaseState(f);
      const schema = f.bundle + '/schemas/agent-runtime-config.v1.schema.json';
      f.put(schema, readFileSync(path.join(f.root, schema), 'utf8') + '\n');

      await expectRejection(call('begin', { ...input, request }), /request changed/);
      expect(databaseState(f)).toEqual(before);
    }, timeout),
  timeout,
);

const driftCases = [
  ['source bytes', 'packages/agent/bin/run.ts', '// changed Source', /bundle differs from the approved profile plan/],
  [
    'inventory addition',
    'packages/agent/src/config/new-feature.ts',
    '// added Source',
    /bundle differs from the approved profile plan/,
  ],
  ['selector appearance', selectorPath, foreignSelector, /Source configuration rejects an active selector/],
  [
    'workspace identity',
    'package.json',
    json({ private: false, workspaces: ['packages/agent'] }),
    /Source workspace or package identity differs/,
  ],
] as const;

test(
  'Source profile apply rejects bundle, inventory, selector and workspace drift before acquiring maintenance',
  async () => {
    await withRuntimeConfigFixtureCase(async () => {
      const f = fixture({ sourceMode: true });

      const plan = checkedCliObject(
        await configureProfile(profilePlanArgs(f.root, 'proposed.yaml')),
        'Source profile plan',
      );

      expect(plan.status).toBe('planned');
      const approval = requiredCliString(plan, 'plan_digest', 'Source profile approval');
      const operationPath = path.join(f.root, requiredCliString(plan, 'operation_path', 'Source profile operation'));
      const operation = readFileSync(operationPath);
      const receipt = readFileSync(path.join(f.root, receiptPath));
      const before = databaseState(f);

      for (const [change, relative, replacement, diagnostic] of driftCases) {
        const file = path.join(f.root, relative);
        const original = existsSync(file) ? readFileSync(file) : null;
        f.put(relative, replacement);
        await expectRejection(configureProfile(profileEffectArgs(f.root, 'apply', approval)), diagnostic);
        expect(databaseState(f)).toEqual(before);
        expect(readFileSync(path.join(f.root, configPath), 'utf8')).toBe(f.oldYaml);
        expect(readFileSync(path.join(f.root, receiptPath))).toEqual(receipt);
        expect(readFileSync(operationPath), change).toEqual(operation);
        expect(readFileSync(file, 'utf8'), change).toBe(replacement);

        if (original === null) rmSync(file);
        else f.put(relative, original);
      }
    }, timeout);
  },
  timeout,
);

test.each(['package.json', 'packages/agent/package.json'])(
  'Source profile plan rejects %s drift during capture',
  async (relative) => {
    await withRuntimeConfigFixtureCase(async () => {
      const f = fixture({ sourceMode: true });
      const packageRoot = path.join(f.root, f.bundle);
      const file = path.join(f.root, relative);
      const changed = readFileSync(file, 'utf8') + '\n';
      const receipt = readFileSync(path.join(f.root, receiptPath));
      const before = databaseState(f);
      const open = repositoryAccess.requireSafeRepositoryAccess;
      let injected = false;

      const hook = spyOn(repositoryAccess, 'requireSafeRepositoryAccess').mockImplementation((root) => {
        if (
          !injected &&
          root === packageRoot &&
          /\b(?:captureSourceRuntimeBinding|runtimeBinding)\b/.test(new Error().stack ?? '')
        ) {
          injected = true;
          f.put(relative, changed);
        }

        return open(root);
      });

      try {
        await expectRejection(
          configureProfile(profilePlanArgs(f.root, 'proposed.yaml')),
          /Source workspace or package manifest changed during capture/,
        );
      } finally {
        hook.mockRestore();
      }

      expect(injected).toBe(true);
      expect(readFileSync(file, 'utf8')).toBe(changed);
      expect(readFileSync(path.join(f.root, configPath), 'utf8')).toBe(f.oldYaml);
      expect(readFileSync(path.join(f.root, receiptPath))).toEqual(receipt);
      expect(databaseState(f)).toEqual(before);
      expect(existsSync(path.join(f.root, selectorPath))).toBe(false);
      expect(existsSync(path.join(f.root, '.agent/work', profileOperation))).toBe(false);
    }, timeout);
  },
  timeout,
);

test(
  'a consumer without a selector needs native attestation for profile configure',
  async () => {
    await withRuntimeConfigFixtureCase(async () => {
      const f = fixture();
      const selector = path.join(f.root, selectorPath);
      rmSync(selector);
      const before = databaseState(f);
      await expectRejection(
        configureProfile(profilePlanArgs(f.root, 'proposed.yaml')),
        /initialized consumer profile rebind requires the executing standalone runtime/,
      );
      expect(databaseState(f)).toEqual(before);
      expect(existsSync(path.join(f.root, selectorPath))).toBe(false);
      expect(existsSync(path.join(f.root, '.agent/work', profileOperation))).toBe(false);
    }, timeout);
  },
  timeout,
);

test(
  'Source profile planning rejects a preexisting selector without state changes',
  async () => {
    await withRuntimeConfigFixtureCase(async () => {
      const f = fixture({ sourceMode: true });
      f.put(selectorPath, foreignSelector);
      const before = databaseState(f);
      const receipt = readFileSync(path.join(f.root, receiptPath));
      await expectRejection(configureProfile(profilePlanArgs(f.root, 'proposed.yaml')), /Source configuration rejects/);
      expect(databaseState(f)).toEqual(before);
      expect(readFileSync(path.join(f.root, configPath), 'utf8')).toBe(f.oldYaml);
      expect(readFileSync(path.join(f.root, receiptPath))).toEqual(receipt);
      expect(readFileSync(path.join(f.root, selectorPath), 'utf8')).toBe(foreignSelector);
      expect(existsSync(path.join(f.root, '.agent/work', profileOperation))).toBe(false);
    }, timeout);
  },
  timeout,
);
