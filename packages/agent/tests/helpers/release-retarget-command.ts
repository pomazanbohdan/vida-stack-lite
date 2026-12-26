import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pinnedEnvironment } from '../../bin/bun.ts';
import { releaseJSON as json } from '../../src/config/local-release-artifacts-boundary.ts';
import * as releaseLocal from '../../../../tooling/agent/release-local.ts';
import { isRecord as isFixtureRecord } from '../../src/contracts/forward-controller-values.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import {
  type CommandReceipt,
  type RetargetCase,
  roots,
  testFile,
  runCommandWithReleaseOptions,
  custody,
} from './release-retarget-core.ts';
import { metadata } from './release-retarget-candidate.ts';
import { typedFixtureIO, fixtureRecord } from './release-retarget-data.ts';

function isCommandReceipt(value: unknown): value is CommandReceipt {
  if (!isFixtureRecord(value)) return false;
  const command: unknown = value.command;
  const args: unknown = value.args;
  const elapsedMs: unknown = value.elapsed_ms;
  const stdout: unknown = value.stdout;
  const stderr: unknown = value.stderr;
  const code: unknown = value.code;
  const signal: unknown = value.signal;

  return (
    isStringValue(command) &&
    Array.isArray(args) &&
    Number.isFinite(elapsedMs) &&
    isStringValue(stdout) &&
    isStringValue(stderr) &&
    ((Number.isInteger(code) && signal === null) || (code === null && isStringValue(signal) && signal.length > 0))
  );
}

// Tiny inert archive members are state-machine fixtures; no build, package command or installation is executed.

const commandCases: RetargetCase[] = [
  [
    'packed source verification rejects a missing or non-file manifest and changed payload',
    async () => {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-'));
      roots.add(root);
      const packageRoot = path.join(root, 'source');
      mkdirSync(packageRoot);
      const manifest = Buffer.from('{"name":"fixture"}');
      const payload = Buffer.from('payload');
      const contents = { 'package/package.json': manifest, 'package/lib.js': payload };
      const bytes = Buffer.from(await new Bun.Archive(contents, { compress: 'gzip' }).bytes());
      const tarball = path.join(root, 'package.tgz');
      const manifestPath = path.join(packageRoot, 'package.json');
      const payloadPath = path.join(packageRoot, 'lib.js');
      writeFileSync(tarball, bytes);
      writeFileSync(manifestPath, manifest);
      writeFileSync(payloadPath, payload);

      const [entry] = metadata(bytes, [
        { path: 'package.json', size: manifest.length },
        { path: 'lib.js', size: payload.length },
      ]);

      assert.ok(entry);
      const pack: Parameters<typeof releaseLocal.verifyPackedSources>[1] = [entry];

      const verify = () => releaseLocal.verifyPackedSources(root, pack, tarball, testFile, manifest, packageRoot);

      await verify();
      writeFileSync(payloadPath, 'changed');
      await assert.rejects(verify(), /Current packaged bytes differ: package\/lib.js/);
      writeFileSync(payloadPath, payload);
      rmSync(manifestPath);
      await assert.rejects(verify(), /Current packaged bytes differ: package\/package.json/);
      mkdirSync(manifestPath);
      await assert.rejects(verify(), /Current packaged bytes differ: package\/package.json/);
    },
  ],
  [
    'ordinary command failures retain bounded stdout and stderr diagnostics with full terminal receipts',
    async () => {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-command-'));
      roots.add(root);

      const successArgs = [
        '--no-env-file',
        '--no-install',
        '-e',
        'process.stdout.write("  result  \\n");process.stderr.write("ordinary warning")',
      ];

      const commands: Array<{ mode: string; args: string[] }> = [
        ...['stdout', 'stderr', 'both'].map((mode) => {
          const script = `const mode=${JSON.stringify(mode)};if(mode!=='stderr')process.stdout.write('x'.repeat(2050)+'stdout diagnostic');if(mode!=='stdout')process.stderr.write('y'.repeat(2050)+'stderr diagnostic');process.exit(2)`;

          return { mode, args: ['--no-env-file', '--no-install', '-e', script] };
        }),
        { mode: 'success', args: successArgs },
      ];

      const started = process.hrtime.bigint();
      let deadlineTimer: ReturnType<typeof setTimeout> | undefined;

      const deadline = new Promise<{ kind: 'deadline' }>((resolve) => {
        deadlineTimer = setTimeout(() => resolve({ kind: 'deadline' }), 4000);
      });

      const observations = Promise.allSettled(
        commands.map(async ({ mode, args }) => {
          let value,
            message = null;

          try {
            value = await runCommandWithReleaseOptions(process.execPath, args, {
              cwd: root,
              env: pinnedEnvironment(process.execPath),
              log: path.resolve(root, mode + '.json'),
            });
          } catch (error) {
            assert.ok(error instanceof Error);
            message = error.message;
          }

          writeFileSync(
            path.resolve(root, mode + '-observed.json'),
            json(mode === 'success' ? { value, message } : { message, args }),
          );
        }),
      );

      let joined: { kind: 'settled'; results: PromiseSettledResult<void>[] } | { kind: 'deadline' };

      try {
        joined = await Promise.race([
          observations.then((results) => ({ kind: 'settled' as const, results })),
          deadline,
        ]);
      } finally {
        if (deadlineTimer) clearTimeout(deadlineTimer);
      }

      const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;

      if (joined.kind !== 'settled' || elapsedMs > 4000) {
        custody.outcomeUnknown = true;
        assert.fail(
          'UNKNOWN ordinary command observations exceeded the 4000ms deadline; retain root and partial streams: ' +
            root,
        );
      }

      const receipts: Record<string, CommandReceipt> = {};

      for (const { mode } of commands) {
        const log = path.resolve(root, mode + '.json');

        if (!existsSync(log)) {
          custody.outcomeUnknown = true;
          assert.fail('UNKNOWN ordinary command close receipt missing; retain root and child state: ' + root);
        }

        let receipt;

        try {
          receipt = typedFixtureIO(readFileSync(log, 'utf8'), isCommandReceipt);
        } catch {
          custody.outcomeUnknown = true;
          assert.fail('UNKNOWN ordinary command close receipt incomplete; retain root and child state: ' + root);
        }

        if (!isCommandReceipt(receipt)) {
          custody.outcomeUnknown = true;
          assert.fail('UNKNOWN ordinary command close receipt partial; retain root and child state: ' + root);
        }

        receipts[mode] = receipt;
      }

      if (joined.results.some((result) => result.status !== 'fulfilled')) {
        assert.fail('Ordinary command observation record could not be saved after terminal receipts: ' + root);
      }

      for (const mode of ['stdout', 'stderr', 'both']) {
        const script = `const mode=${JSON.stringify(mode)};if(mode!=='stderr')process.stdout.write('x'.repeat(2050)+'stdout diagnostic');if(mode!=='stdout')process.stderr.write('y'.repeat(2050)+'stderr diagnostic');process.exit(2)`;
        const args = ['--no-env-file', '--no-install', '-e', script];
        const observed = typedFixtureIO(readFileSync(path.join(root, mode + '-observed.json'), 'utf8'), fixtureRecord);
        assert.ok(isStringValue(observed.message), 'Nonzero command must reject');
        assert.deepEqual(observed.args, args);
        const message = observed.message;
        const body = message.slice(message.indexOf('\n') + 1);
        assert.ok(body.includes('\nstdout:\n'), 'Output must be in the diagnostic body, not literal command arguments');
        assert.ok(body.includes('stderr:\n'));
        assert.ok(body.length <= 4096 + 32, 'Each diagnostic stream tail stays bounded');
        const receipt = receipts[mode];
        assert.ok(receipt);
        assert.equal(receipt.code, 2);
        assert.equal(receipt.signal, null);
        assert.equal(receipt.command, process.execPath);
        assert.deepEqual(receipt.args, args);
        const stdout = mode === 'stderr' ? '' : 'x'.repeat(2050) + 'stdout diagnostic';
        const stderr = mode === 'stdout' ? '' : 'y'.repeat(2050) + 'stderr diagnostic';
        assert.equal(receipt.stdout, stdout, 'Full saved stdout is not truncated');
        assert.equal(receipt.stderr, stderr, 'Full saved stderr is not truncated');
        assert.equal(body, 'stderr:\n' + stderr.slice(-2048) + '\nstdout:\n' + stdout.slice(-2048));
      }

      assert.equal(
        typedFixtureIO(readFileSync(path.join(root, 'success-observed.json'), 'utf8'), fixtureRecord).value,
        'result',
      );
      const success = receipts.success;
      assert.ok(success);
      assert.equal(success.command, process.execPath);
      assert.deepEqual(success.args, successArgs);
      assert.equal(success.code, 0);
      assert.equal(success.signal, null);
      assert.equal(success.stdout, '  result  \n');
      assert.equal(success.stderr, 'ordinary warning');
    },
  ],
];

export { commandCases, isCommandReceipt };
