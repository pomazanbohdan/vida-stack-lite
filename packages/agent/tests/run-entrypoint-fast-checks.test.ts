import assert from 'node:assert/strict';
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { boundedSpawnSync, executionBudget } from '../bin/bun.ts';
import { assertNoActiveCutoverMaintenance, run } from '../bin/run.ts';
import { runOptionDetails } from '../bin/run-cli-options.ts';
import { cliCommandContracts } from '../bin/cli-command-contracts.ts';
import { cliMetadataResult } from '../bin/cli-metadata.ts';
import { initializeProject } from '../bin/init.ts';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';
import { parseJsonUnknown, requireRecord } from './helpers/run-entrypoint-test-support.ts';
import {
  closeUninitializedRunFixture,
  common,
  invoke,
  launcher,
  packageRoot,
  repositoryRoot,
  type ActiveSelectorState,
} from './helpers/run-entrypoint-shared.ts';

describe('vida-agent run entrypoint fast checks', () => {
  test('run help completes through the captured canonical CLI without loading operations', () => {
    const result = spawnSync(
      process.execPath,
      ['--no-env-file', '--no-install', '--config=' + path.join(packageRoot, 'bunfig.toml'), launcher, '--help'],
      { encoding: 'utf8', windowsHide: true, timeout: 4000 },
    );

    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toBe(
      JSON.stringify(cliMetadataResult(['run', '--help'], { name: 'vida-agent', version: '0.0.0' })) + '\n',
    );
    const help = requireRecord(parseJsonUnknown(result.stdout), 'run help result');
    expect(help).toMatchObject({
      schema: 'VidaAgentCommandResult/v1',
      status: 'help',
      command: 'run',
      syntax: cliCommandContracts.run.syntax,
    });
    expect(help.options).toEqual(runOptionDetails());
  });

  test('unknown public child result retains the shared uninitialized fixture at cleanup', () => {
    const program = path.join(repositoryRoot, 'inert-timeout-fixture.ts');
    const configFile = path.join(repositoryRoot, 'agent-runtime.config.v1.yaml');
    const before = readFileSync(configFile);
    const stdout = 'full-stdout-before-tail\n' + 'x'.repeat(8192) + '\ninert-child-started\n';
    const stderr = 'full-stderr-before-tail\n' + 'y'.repeat(8192) + '\n';
    writeFileSync(
      program,
      `process.stdout.write(${JSON.stringify(stdout)}); process.stderr.write(${JSON.stringify(stderr)}); setInterval(() => {}, 1000);\n`,
    );
    const callbackFailure = new Error('fixture UNKNOWN callback failed');
    let observed: ReturnType<typeof boundedSpawnSync> | undefined;
    let failure: unknown;

    try {
      invoke(['--project-root', repositoryRoot], {}, program, {
        budget: executionBudget(1_000, 250),
        childTimeout: 1_000,
        onUnknown(result) {
          observed = result;
          throw callbackFailure;
        },
      });
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeInstanceOf(Error);

    if (!(failure instanceof Error)) throw Error('inert child did not produce an UNKNOWN error');
    expect(failure.message).toContain('Public run child outcome is unknown');
    expect(failure.message).toContain('inert-child-started');
    expect(failure.message).not.toContain('full-stdout-before-tail');
    expect(failure.message).not.toContain('full-stderr-before-tail');
    expect(failure).toBeInstanceOf(AggregateError);

    if (!(failure instanceof AggregateError) || !(failure.cause instanceof Error))
      throw Error('UNKNOWN callback failure lost the primary operation error');
    const primary = failure.cause;
    expect(failure.errors).toEqual([primary, callbackFailure]);
    expect(primary.cause).toBe(observed?.error);

    if (!('evidenceRoot' in primary) || !isStringValue(primary.evidenceRoot))
      throw Error('UNKNOWN child capture directory was not retained');
    const evidence = primary.evidenceRoot;
    expect(requireRecord(parseJsonUnknown(readFileSync(path.join(evidence, 'launch.json'), 'utf8')), 'launch')).toEqual(
      {
        executable: process.execPath,
        args: [program, '--project-root', repositoryRoot],
        cwd: packageRoot,
        requested_timeout_ms: 1000,
        encoding: 'utf8',
      },
    );
    expect(readFileSync(path.join(evidence, 'stdout.log'), 'utf8')).toBe(stdout);
    expect(readFileSync(path.join(evidence, 'stderr.log'), 'utf8')).toBe(stderr);

    const terminal = requireRecord(
      parseJsonUnknown(readFileSync(path.join(evidence, 'terminal.json'), 'utf8')),
      'timeout terminal',
    );

    expect(observed).toBeDefined();

    if (observed === undefined) throw Error('native timeout observation was not retained');
    expect(terminal).toMatchObject({
      pid: observed.pid ?? null,
      status: observed.status,
      signal: observed.signal ?? null,
      timeout_ms: observed.timeoutMs ?? null,
      cleanup_attempted: observed.cleanupAttempted ?? false,
      cleanup_outcome: observed.cleanupOutcome ?? null,
      cleanup_status: observed.cleanupStatus ?? null,
      unknown: true,
      capture_complete: false,
      capture_encoding: 'utf8',
      timed_out: true,
    });
    expect(requireRecord(terminal.error, 'timeout spawn error').code).toBe('ETIMEDOUT');
    closeUninitializedRunFixture();
    expect(existsSync(repositoryRoot)).toBe(true);
    expect(readFileSync(configFile)).toEqual(before);
    expect(readFileSync(program, 'utf8')).toContain('inert-child-started');
  });

  test('blocks admission while the selected cutover still holds maintenance', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'vida-run-maintenance-'));

    const selectedGeneration: ActiveSelectorState = {
      generationRoot: root,
      generation: 'fixture-generation',
      selectorSha: 'a'.repeat(64),
      planSha256: 'b'.repeat(64),
      archiveManifestSha256: 'c'.repeat(64),
      payloadManifestSha256: 'd'.repeat(64),
      activationDecisionSha256: 'e'.repeat(64),
      repaired: false,
      forward: false,
      currentMutableOutput: null,
    };

    const record = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
    const recordDigest = (value: unknown) => createHash('sha256').update(record(value)).digest('hex');

    try {
      writeFileSync(path.join(root, 'maintenance-lock.v1.json'), '{}\n');
      let blocked: unknown;

      try {
        assertNoActiveCutoverMaintenance(selectedGeneration);
      } catch (error) {
        blocked = error;
      }

      expect(blocked).toMatchObject({
        code: 'GAP-VIDA-RUN-SELECTOR-001',
        message: 'Cutover maintenance is still active.',
      });
      unlinkSync(path.join(root, 'maintenance-lock.v1.json'));
      expect(() => assertNoActiveCutoverMaintenance(selectedGeneration)).toThrow('Cutover authority is missing.');

      const releasedLock = {
        schema: 'VidaCutoverMaintenanceLock/v1',
        cutover_id: selectedGeneration.generation,
        operator: 'fixture-owner',
        attestation: 'old_runtime_quiesced',
        archive_manifest_sha256: selectedGeneration.archiveManifestSha256,
        plan_sha256: selectedGeneration.planSha256,
        payload_manifest_sha256: selectedGeneration.payloadManifestSha256,
        expected_file_count: 0,
        archive_manifest: { manifest_sha256: selectedGeneration.archiveManifestSha256 },
        plan: {
          schema: 'VidaPreparedInstallPlan/v1',
          plan_sha256: selectedGeneration.planSha256,
        },
        state_policy: 'clean_start_no_ticket_transfer',
        activation_decision_path: `.agent/cutover/${selectedGeneration.generation}/activation-decision.v1.json`,
        activation_decision_sha256: selectedGeneration.activationDecisionSha256,
      };

      const release = {
        schema: 'VidaCutoverMaintenanceRelease/v1',
        cutover_id: selectedGeneration.generation,
        operator: releasedLock.operator,
        lock_sha256: recordDigest(releasedLock),
        status: 'released_by_explicit_operator_action',
      };

      const lockPath = path.join(root, 'maintenance-lock.released.v1.json');
      const releasePath = path.join(root, 'maintenance-release.v1.json');

      const writeProof = (lock: unknown) => {
        writeFileSync(lockPath, record(lock));
        writeFileSync(releasePath, record({ ...release, lock_sha256: recordDigest(lock) }));
      };

      writeProof(releasedLock);
      expect(() => assertNoActiveCutoverMaintenance(selectedGeneration)).not.toThrow();

      const invalidBindings: readonly unknown[] = [
        { ...releasedLock, attestation: 'runtime_not_quiesced' },
        { ...releasedLock, activation_decision_path: '.agent/other/decision.json' },
        { ...releasedLock, plan: null },
        { ...releasedLock, plan: { ...releasedLock.plan, schema: 'OtherPlan/v1' } },
        { ...releasedLock, plan: { ...releasedLock.plan, plan_sha256: 'f'.repeat(64) } },
        { ...releasedLock, archive_manifest: null },
        { ...releasedLock, archive_manifest: { manifest_sha256: 'f'.repeat(64) } },
      ];

      for (const lock of invalidBindings) {
        writeProof(lock);
        expect(() => assertNoActiveCutoverMaintenance(selectedGeneration)).toThrow(
          'Cutover maintenance release proof is invalid.',
        );
      }

      writeProof({ ...releasedLock, activation_decision_sha256: 'f'.repeat(64) });
      expect(() => assertNoActiveCutoverMaintenance(selectedGeneration)).toThrow(
        'Cutover maintenance release proof is invalid.',
      );

      const activeMaintenancePath = path.join(root, 'maintenance-lock.v1.json');
      const activeMaintenanceBytes = Buffer.from('{"fixture":"forward authority already validated"}\n');
      writeFileSync(activeMaintenancePath, activeMaintenanceBytes);
      const forwardSelector = { ...selectedGeneration, forward: true };
      expect(() => assertNoActiveCutoverMaintenance(forwardSelector)).not.toThrow();
      expect(readFileSync(activeMaintenancePath)).toEqual(activeMaintenanceBytes);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('validates operation and lease options before accepting a project root', async () => {
    const args = [...common, '--workflow', 'information_research_light'].map((value, index) =>
      common[index - 1] === '--project-root' ? 'relative-root' : value,
    );

    const state = ['--expected-revision', '2', '--expected-digest', 'a'.repeat(64)];
    const recovery = ['--recover-expired-lease', 'true', '--rebind-current-bundle', 'true'];
    const renewal = ['--renew-lease', 'true'];
    const intakePath = path.join(repositoryRoot, 'unused-intake.json');
    const owner = ['--native-session-handle', 'fixture-owner', '--lease-generation', '1'];

    for (const extra of [
      ['--issue-wave', 'true'],
      ['--issue-wave', 'true', '--expected-revision', '0', '--expected-digest', 'a'.repeat(64)],
      ['--issue-wave', 'true', '--expected-revision', '2', '--expected-digest', 'not-a-digest'],
      ['--report', 'relative.json', '--expected-revision', '2', '--expected-digest', 'a'.repeat(64)],
      ['--issue-wave', 'false', ...state],
      ['--issue-wave', 'true', '--expected-revision', '9007199254740992', '--expected-digest', 'a'.repeat(64)],
      ['--expected-revision', '2'],
      ['--expected-digest', 'a'.repeat(64)],
      [...recovery, ...state, '--native-session-handle', 'fixture-owner'],
      [...recovery, ...state, '--native-session-handle', 'fixture-owner', '--lease-generation', '9007199254740992'],
      [...recovery, ...state, '--native-session-handle', 'owner\n', '--lease-generation', '1'],
      [...recovery, ...state, '--native-session-handle', 'a'.repeat(257), '--lease-generation', '1'],
      [...renewal, ...state, '--native-session-handle', 'fixture-owner'],
      [...renewal, ...state, '--native-session-handle', 'fixture-owner', '--lease-generation', '9007199254740992'],
      [...renewal, ...state, '--native-session-handle', 'owner\n', '--lease-generation', '1'],
      [...renewal, ...state, '--native-session-handle', 'a'.repeat(257), '--lease-generation', '1'],
      ['--native-session-handle', 'fixture-owner'],
      ['--lease-generation', '1'],
      ['--rebind-current-bundle', 'true'],
      ['--export-staged-witness', 'unsafe/id', '--payload-manifest-sha256', 'a'.repeat(64)],
      ['--export-staged-witness', 'fixture-witness', '--payload-manifest-sha256', 'not-a-digest'],
      ['--export-staged-witness', 'fixture-witness'],
      ['--payload-manifest-sha256', 'a'.repeat(64)],
      ['--intake', 'relative.json'],
      ['--intake', intakePath, '--continuation', 'relative.json'],
      ['--continuation', intakePath],
      ['--inspect', 'false'],
      ['--inspect', 'true', '--scope-path', 'source.ts'],
    ]) {
      await Promise.resolve(
        expect(run([...args, ...extra])).rejects.toMatchObject({
          code: 'GAP-VIDA-RUN-CLI-001',
          message:
            'Mutation modes require one mode and an exact expected state version; renewal also requires the current owner and lease generation.',
        }),
      );
    }

    for (const valid of [
      [],
      ['--issue-wave', 'true', ...state],
      [...recovery, ...state, ...owner],
      [...renewal, ...state, ...owner],
      ['--export-staged-witness', 'fixture-witness', '--payload-manifest-sha256', 'a'.repeat(64)],
      ['--intake', intakePath, '--continuation', intakePath],
    ]) {
      await Promise.resolve(
        expect(run([...args, ...valid])).rejects.toMatchObject({
          code: 'GAP-VIDA-RUN-CLI-002',
          message: 'The project root must be one canonical absolute path.',
        }),
      );
    }
  });

  test('requires exact special-run signals and rejects selectors that conflict with normal operations', async () => {
    const invalidDispatches = [
      {
        args: ['--continue-initial-source', 'false'],
        message: 'Initial source continuation requires its exact separate signal',
      },
      {
        args: ['--recover-completed-source-report', 'true', '--report', 'report.json'],
        message: 'Completed Source report recovery requires its exact separate signal',
      },
      {
        args: ['--resume-historical-normalization', 'true', '--issue-wave', 'true'],
        message: 'Historical normalization resume requires its exact separate signal',
      },
    ] as const;

    for (const { args, message } of invalidDispatches) {
      await assert.rejects(run([...args]), (error: unknown) => error instanceof Error && error.message === message);
    }
  });

  test('selects an equal-root work path from one explicit project and fails closed on ambiguous or foreign roots', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'vida-run-project-membership-'));
    let preserveRoot = false;
    const childBudget = executionBudget(60_000, 250);

    try {
      for (const directory of ['products/shared', 'products/foreign'])
        mkdirSync(path.join(root, directory), { recursive: true });
      await initializeProject({
        projectRoot: root,
        repository: 'shared-run-fixture',
        projectMappings: [
          'alpha=products/shared',
          'peer=products/shared',
          'broad=products',
          'foreign=products/foreign',
        ],
      });

      const base = [
        '--project-root',
        root,
        '--repository',
        'shared-run-fixture',
        '--work-id',
        'membership-work',
        '--attempt',
        '1',
        '--scope-digest',
        'a'.repeat(64),
        '--team',
        'default-development',
        '--kind',
        'research',
        '--intent',
        'information_research',
        '--workflow',
        'unsupported-for-membership-check',
      ];

      const invokeRoot = (args: readonly string[]) => {
        if (preserveRoot) throw new Error('Equal-root fixture is retained after an uncertain CLI outcome.');

        return invoke(args, {}, launcher, {
          budget: childBudget,
          childTimeout: 60_000,
          onUnknown: () => (preserveRoot = true),
        });
      };

      const chosenEqualMember = invokeRoot([
        ...base,
        '--project',
        'alpha',
        '--work-path',
        'products/shared/src/probe.ts',
      ]);

      expect(chosenEqualMember.status).toBe(1);
      expect(requireRecord(parseJsonUnknown(chosenEqualMember.stderr), 'CLI result').code).toBe(
        'GAP-VIDA-RUN-WORKFLOW-001',
      );
      const outsideRoot = invokeRoot([...base, '--project', 'alpha', '--work-path', 'wiki/skills/guide.md']);
      expect(outsideRoot.status).toBe(1);
      expect(requireRecord(parseJsonUnknown(outsideRoot.stderr), 'CLI result').code).toBe('GAP-VIDA-RUN-WORKFLOW-001');

      const ambiguous = invokeRoot([
        ...base,
        '--project',
        'alpha',
        '--project',
        'peer',
        '--work-path',
        'products/shared/src/probe.ts',
      ]);

      expect(ambiguous.status).toBe(1);
      expect(requireRecord(parseJsonUnknown(ambiguous.stderr), 'CLI result').code).toBe('GAP-VIDA-RUN-CONTEXT-001');
      const nestedForeign = invokeRoot([...base, '--project', 'broad', '--work-path', 'products/foreign/src/probe.ts']);
      expect(nestedForeign.status).toBe(1);
      expect(requireRecord(parseJsonUnknown(nestedForeign.stderr), 'CLI result').code).toBe('GAP-VIDA-RUN-CONTEXT-001');
    } finally {
      if (preserveRoot) process.stderr.write(`Retained uncertain public run fixture: ${root}\n`);
      else rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});
