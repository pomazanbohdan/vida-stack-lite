import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { readPin } from '../../bin/bun.ts';
import { dependencyCacheFixture } from './release-retarget-fixtures.ts';
import { releaseDigest as sha, releaseJSON as json } from '../../src/config/local-release-artifacts-boundary.ts';
import { nativeDeliveryChecks } from '../../../../tooling/agent/release-ci-evidence.ts';
import * as ciEvidence from '../../../../tooling/agent/release-ci-evidence.ts';
import {
  validateNativeCIInvocation,
  validateCISourceQualityInvocation,
  validateNativeCIReceipts,
  validateNativeCIDenial,
  validateNativeCIUnadmittedRun,
  nativeCIDenialDiagnostics,
  createNativeCICommandRunner,
  nativeCIUnadmittedWorkflowDenial,
} from '../../../../tooling/agent/native-ci-delivery.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { type RetargetCase, type CIPhaseMutation, type DenialExpectation, version } from './release-retarget-core.ts';
import { fixture } from './release-retarget-fixture.ts';
import { requestForCI, nativeCandidateForRequest } from './release-retarget-candidate.ts';
import { ciContext, nativeBuildEnvironment } from './release-retarget-ci.ts';
import { typedFixtureIO } from './release-retarget-data.ts';
import { isCommandReceipt } from './release-retarget-command.ts';

const admissionCases: RetargetCase[] = [
  [
    'CI invocation binds exact dispatch admission, repository, job, commit and native target',
    async () => {
      const value = await fixture();
      const request = requestForCI({ ...value.input, context: ciContext, target: 'bun-windows-x64' });

      const commit = sha('inert published commit').slice(0, 40),
        executingPin = readPin();

      const env = {
        ...nativeBuildEnvironment(request, commit),
        GITHUB_JOB: 'native-windows-x64',
        GITHUB_RUN_ID: '17',
        GITHUB_RUN_ATTEMPT: '2',
        VIDA_CI_CACHE_ID: '1',
        VIDA_CI_CACHE_KEY: 'vida-bun-install-v1-lock-bun-' + executingPin + '-' + 'a'.repeat(64),
        VIDA_CI_CACHE_REF: 'refs/heads/main',
        VIDA_CI_CACHE_VERSION: 'inert fixture cache version',
        VIDA_CI_CACHE_BYTES: '1',
        VIDA_CI_CACHE_RESTORE: 'miss',
        VIDA_CI_CACHE_MATCHED_KEY: '',
        VIDA_CI_CACHE_SAVE: 'confirmed',
        VIDA_CI_CACHE_SAVE_ACTION: 'success',
      };

      const input = { env, platform: 'win32', arch: 'x64', bun: executingPin };
      assert.deepEqual(validateNativeCIInvocation(input).request, request);
      const linuxRequest = requestForCI({ ...value.input, context: ciContext, target: 'bun-linux-x64' });

      const linux = {
        ...input,
        platform: 'linux',
        env: { ...env, ...nativeBuildEnvironment(linuxRequest, commit), GITHUB_JOB: 'native-linux-x64' },
      };

      assert.deepEqual(validateNativeCIInvocation(linux).request, linuxRequest);

      const quality = {
        ...linux,
        env: {
          ...linux.env,
          GITHUB_JOB: 'release-assurance',
          CI_PUBLICATION: 'true',
          VIDA_NATIVE_CI_ADMISSION: ciEvidence.nativeCIDispatchAdmission(
            'publish',
            commit,
            linux.env.CI_REQUEST,
            linux.env.CI_REQUEST_LINUX,
          ),
        },
      };

      assert.deepEqual(validateCISourceQualityInvocation(quality).request, linuxRequest);
      assert.throws(() => validateNativeCIInvocation(quality), /pinned producer/);
      assert.throws(() => validateCISourceQualityInvocation(linux), /publication intent/);
      assert.throws(
        () =>
          validateCISourceQualityInvocation({ ...quality, env: { ...quality.env, GITHUB_JOB: 'native-linux-x64' } }),
        /pinned producer/,
      );
      assert.throws(() => validateCISourceQualityInvocation({ ...quality, platform: 'win32' }), /pinned producer/);
      assert.throws(() => validateNativeCIInvocation({ ...linux, platform: 'win32' }), /pinned producer/);
      assert.throws(
        () =>
          validateNativeCIInvocation({ ...linux, env: { ...linux.env, CI_REQUEST_LINUX: JSON.stringify(request) } }),
        /dispatch approval differs/,
      );

      for (const [key, bad] of [
        ['VIDA_NATIVE_CI_ENABLED', 'true'],
        ['VIDA_NATIVE_CI_ENABLED', ''],
        ['VIDA_NATIVE_CI_ADMISSION', ''],
        ['VIDA_NATIVE_CI_ADMISSION', env.VIDA_NATIVE_CI_ADMISSION + ':extra'],
        ['VIDA_NATIVE_CI_ADMISSION', linux.env.VIDA_NATIVE_CI_ADMISSION],
        ['CI_REQUEST', JSON.stringify({ ...request, version: '9.1.0' })],
        ['GITHUB_SHA', sha('other commit').slice(0, 40)],
        ['GITHUB_REF', 'refs/tags/v0.1.30'],
        ['GITHUB_REPOSITORY_ID', '18'],
        ['GITHUB_JOB', 'other'],
        ['GITHUB_RUN_ATTEMPT', '0'],
      ] as const)
        assert.throws(
          () => validateNativeCIInvocation({ ...input, env: { ...env, [key]: bad } }),
          /GAP-VIDA-CI-DELIVERY-001/,
        );
      assert.throws(() => validateNativeCIInvocation({ ...input, platform: 'linux' }), /pinned producer/);
      assert.throws(
        () => validateNativeCIInvocation({ ...input, bun: executingPin === '1.4.2' ? '1.4.3' : '1.4.2' }),
        /pinned producer/,
      );
      assert.throws(
        () =>
          validateNativeCIInvocation({
            ...linux,
            env: { ...linux.env, CI_REQUEST: json(linuxRequest), CI_REQUEST_LINUX: json(request) },
          }),
        /dispatch approval differs/,
      );
      const { request_id: _linuxId, ...linuxBody } = linuxRequest;
      const foreignBody = { ...linuxBody, operation_id: 'foreign-operation' };
      const foreignLinux = { ...foreignBody, request_id: sha(json(foreignBody)) };
      assert.throws(
        () =>
          validateNativeCIInvocation({
            ...linux,
            env: {
              ...linux.env,
              CI_REQUEST_LINUX: json(foreignLinux),
              VIDA_NATIVE_CI_ADMISSION: ciEvidence.nativeCIDispatchAdmission(
                'build',
                commit,
                linux.env.CI_REQUEST,
                json(foreignLinux),
              ),
            },
          }),
        /dispatch request pair differs/,
      );
      assert.throws(
        () =>
          validateCISourceQualityInvocation({
            ...quality,
            env: { ...quality.env, VIDA_NATIVE_CI_ADMISSION: linux.env.VIDA_NATIVE_CI_ADMISSION },
          }),
        /dispatch approval differs/,
      );

      const diagnostic = {
        ...linux.env,
        CI_DIAGNOSE_RUNTIME: 'true',
        VIDA_NATIVE_CI_ADMISSION: ciEvidence.nativeCIDispatchAdmission(
          'diagnostic',
          commit,
          linux.env.CI_REQUEST,
          linux.env.CI_REQUEST_LINUX,
        ),
      };

      assert.equal(ciEvidence.readAuthorizedNativeCIDispatch(diagnostic).mode, 'diagnostic');
      assert.throws(() => validateNativeCIInvocation({ ...linux, env: diagnostic }), /requires native build admission/);
      assert.throws(
        () => ciEvidence.readAuthorizedNativeCIDispatch({ ...diagnostic, CI_PUBLICATION: 'true' }),
        /dispatch mode differs/,
      );
      assert.deepEqual(
        validateNativeCIInvocation({ ...linux, env: { ...linux.env, GITHUB_RUN_ATTEMPT: '3' } }).request,
        linuxRequest,
      );
      const linuxOnly = linux.env.CI_REQUEST_LINUX;
      assert.deepEqual(
        validateNativeCIInvocation({
          ...linux,
          env: {
            ...linux.env,
            CI_REQUEST: linuxOnly,
            VIDA_NATIVE_CI_ADMISSION: ciEvidence.nativeCIDispatchAdmission('build', commit, linuxOnly, linuxOnly),
          },
        }).request,
        linuxRequest,
      );
      assert.throws(
        () => validateNativeCIInvocation({ ...linux, env: { ...linux.env, CI_REQUEST_LINUX: linuxOnly + ' ' } }),
        /dispatch approval differs/,
      );
    },
  ],
  [
    'CI emission requires all seven exact ordered terminal receipts and known denials',
    async () => {
      const value = await fixture(),
        request = requestForCI({ ...value.input, context: ciContext, target: 'bun-windows-x64' });

      const identity = { request, run_id: '17', run_attempt: 2, source_commit: sha('fixture commit').slice(0, 40) },
        candidate = nativeCandidateForRequest(request, Buffer.from('inert archive')),
        dependency_cache = dependencyCacheFixture();

      const receipts = nativeDeliveryChecks.map((phase) => ({
        schema: 'VidaCIPhaseResult/v2' as const,
        request_id: request.request_id,
        run_id: '17',
        run_attempt: 2,
        source_binding: request.source_binding,
        archive_sha256: candidate.archive_sha256,
        phase,
        status: 'passed' as const,
        dependency_cache,
      }));

      const receiptIdentity = { ...identity, dependency_cache };
      validateNativeCIReceipts({ identity: receiptIdentity, candidate, receipts });
      assert.throws(
        () => validateNativeCIReceipts({ identity: receiptIdentity, candidate, receipts: receipts.slice(1) }),
        /complete ordered/,
      );

      for (const change of [
        (record) => {
          record.status = 'unknown';
        },
        (record) => {
          record.run_attempt = 1;
        },
        (record) => {
          record.archive_sha256 = sha('other');
        },
        (record) => {
          record.phase = 'other';
        },
        (record) => {
          record.skip = true;
        },
      ] satisfies CIPhaseMutation[]) {
        const changed = structuredClone(receipts);
        const changedReceipt = changed[2];

        if (!changedReceipt) throw new Error('Expected a third CI phase receipt.');
        change(changedReceipt);
        assert.throws(
          () => validateNativeCIReceipts({ identity: receiptIdentity, candidate, receipts: changed }),
          /CI phase observation/,
        );
      }

      const expectedLine: DenialExpectation = { kind: 'line', message: { exact: 'invalid argument' } };
      validateNativeCIDenial({ code: 1, signal: null, stderr: 'invalid argument\n' }, expectedLine);

      const blocked = {
        schema: 'VidaAgentRunResult/v1',
        status: 'blocked',
        code: 'GAP-VIDA-RUN-WORKFLOW-001',
        message:
          'The requested workflow is not configured for this selection. Next action: inspect the exact work and check its issued contract before retrying.',
      };

      const denial = { code: 1, signal: null, stderr: JSON.stringify(blocked) };
      validateNativeCIUnadmittedRun(denial);

      const stdoutText = 'child stdout start:' + 'o'.repeat(3000) + ':stdout end',
        stderrText = 'child stderr start:' + 'e'.repeat(3000) + ':unexpected message',
        originalCommandError = new Error('original-command-error-with-already-expanded-diagnostic-tails');

      const outcomes = [
        {
          code: 1,
          signal: null,
          stdout: '',
          stderr: JSON.stringify(blocked),
          error: new Error('original unadmitted workflow denial'),
        },
        { code: 0, signal: null, stdout: 'unexpected success output', stderr: 'unexpected success stderr' },
        { code: 1, signal: null, stdout: stdoutText, stderr: stderrText, error: originalCommandError },
      ];

      const runDenied = createNativeCICommandRunner(
        {
          root: value.root,
          request,
          run_id: '17',
          run_attempt: 2,
          source_commit: identity.source_commit,
          dependency_cache,
          source: value.root,
          checkout: value.root,
          packageRoot: value.root,
          manifest: { version, engines: { bun: '1.4.2', node: '22' } },
        },
        'ci-denial-contract-runner',
        async (
          command: string,
          args: string[],
          options: {
            cwd?: string | undefined;
            log?: string | undefined;
            env?: NodeJS.ProcessEnv | undefined;
            windowsVerbatimArguments?: boolean | undefined;
          } = {},
        ) => {
          const outcome = outcomes.shift();

          if (!outcome) throw new Error('Unexpected synthetic command.');

          if (options.cwd !== value.root || !isStringValue(options.log))
            throw new Error('Synthetic native CI command options are incomplete.');

          const receipt = {
            command,
            args,
            code: outcome.code,
            signal: outcome.signal,
            elapsed_ms: 0,
            stdout: outcome.stdout,
            stderr: outcome.stderr,
          };

          writeFileSync(options.log, json(receipt), { flag: 'wx' });

          if (outcome.error) throw outcome.error;

          return receipt.stdout.trim();
        },
      );

      const deny = runDenied.denied;

      if (!deny) throw new Error('Native CI denial runner did not expose its denial adapter.');

      const exactWorkflowDenial = await deny(
        'inert-unadmitted-child',
        ['--workflow', 'ci-unadmitted'],
        {},
        nativeCIUnadmittedWorkflowDenial,
      );

      assert.equal(exactWorkflowDenial.code, 1);

      let unexpectedSuccessError: Error | undefined;

      try {
        await deny('inert-success-child', ['--success'], {}, expectedLine);
      } catch (error) {
        if (!(error instanceof Error))
          throw new Error('Unexpected-success denial did not reject with an Error.', { cause: error });
        unexpectedSuccessError = error;
      }

      if (!unexpectedSuccessError) throw new Error('Unexpected success must still be a denial failure.');
      assert.match(unexpectedSuccessError.message, /different integer exit; known FAIL/);
      assert.match(unexpectedSuccessError.message, /exit code: 0\nsignal: null/);
      assert.match(unexpectedSuccessError.message, /command: "inert-success-child"\nargs: \["--success"\]/);
      assert.match(
        unexpectedSuccessError.message,
        /stdout tail:\nunexpected success output\nstderr tail:\nunexpected success stderr/,
      );

      const successReceipt = typedFixtureIO(
        readFileSync(path.join(value.root, 'logs/ci-denial-contract-runner/1.json'), 'utf8'),
        isCommandReceipt,
      );

      assert.equal(successReceipt.command, 'inert-success-child');
      assert.deepEqual(successReceipt.args, ['--success']);
      assert.equal(successReceipt.code, 0, 'unexpected success must preserve its actual close receipt');

      let mismatchError: Error | undefined;

      try {
        await deny('inert-mismatch-child', ['--mismatch'], {}, expectedLine);
      } catch (error) {
        if (!(error instanceof Error))
          throw new Error('Mismatch denial did not reject with an Error.', { cause: error });
        mismatchError = error;
      }

      if (!mismatchError) throw new Error('Unexpected message must fail its denial contract.');
      assert.equal(mismatchError.cause, originalCommandError, 'original command error remains the cause');
      assert.equal(
        mismatchError.message.includes(originalCommandError.message),
        false,
        'already-expanded cause tails are not printed twice',
      );
      assert.match(
        mismatchError.message,
        /command: "inert-mismatch-child"\nargs: \["--mismatch"\]\nexit code: 1\nsignal: null/,
      );
      const tailMatch = mismatchError.message.match(/stdout tail:\n([\s\S]*?)\nstderr tail:\n([\s\S]*)$/);

      const mismatchStdoutTail = tailMatch?.[1],
        mismatchStderrTail = tailMatch?.[2];

      assert.ok(mismatchStdoutTail);
      assert.ok(mismatchStderrTail);
      assert.equal(mismatchStdoutTail.length, 2048);
      assert.equal(mismatchStderrTail.length, 2048);
      assert.equal((mismatchError.message.match(/^stdout tail:/gm) ?? []).length, 1);
      assert.equal((mismatchError.message.match(/^stderr tail:/gm) ?? []).length, 1);

      const mismatchReceipt = typedFixtureIO(
        readFileSync(path.join(value.root, 'logs/ci-denial-contract-runner/2.json'), 'utf8'),
        isCommandReceipt,
      );

      assert.equal(mismatchReceipt.stdout, stdoutText, 'full stdout remains in the saved receipt');
      assert.equal(mismatchReceipt.stderr, stderrText, 'full stderr remains in the saved receipt');
      assert.equal(mismatchReceipt.signal, null);

      for (const change of [
        { code: 'GAP-VIDA-RUN-BUN-001' },
        { code: 'GAP-VIDA-RUN-EXECUTION-001' },
        { message: 'different workflow error' },
        { schema: 'Different/v1' },
        { status: 'passed' },
        { extra: true },
      ])
        assert.throws(() =>
          validateNativeCIUnadmittedRun({ ...denial, stderr: JSON.stringify({ ...blocked, ...change }) }),
        );
      assert.throws(() => validateNativeCIUnadmittedRun({ ...denial, stderr: 'other failure\n' + denial.stderr }));

      for (const record of [
        { code: null, signal: 'SIGTERM', stderr: 'invalid argument' },
        { code: null, signal: null, stderr: 'invalid argument' },
      ])
        assert.throws(() => validateNativeCIDenial(record, expectedLine), /FAIL\/UNKNOWN retained/);
      assert.throws(
        () => validateNativeCIDenial({ code: 0, signal: null, stderr: 'invalid argument' }, expectedLine),
        /different integer exit; known FAIL/,
      );
      assert.throws(
        () => validateNativeCIDenial({ code: 2, signal: null, stderr: 'invalid argument' }, expectedLine),
        /different integer exit; known FAIL/,
      );
      assert.throws(
        () => validateNativeCIDenial({ code: 1, signal: null, stderr: 'different message' }, expectedLine),
        /message or structured contract did not match/,
      );
      assert.throws(
        () =>
          validateNativeCIDenial(
            { code: 1, signal: null, stderr: "  3 | throw new Error('invalid argument')\n    |" },
            expectedLine,
          ),
        /message or structured contract did not match/,
      );

      const structuredExpected: DenialExpectation = {
        kind: 'json',
        keys: ['status', 'code', 'message'],
        fields: { status: 'blocked', code: 'GAP-TEST-001' },
        message: { exact: 'known denial' },
      };

      validateNativeCIDenial(
        {
          code: 1,
          signal: null,
          stderr: JSON.stringify({ status: 'blocked', code: 'GAP-TEST-001', message: 'known denial' }),
        },
        structuredExpected,
      );
      assert.throws(
        () =>
          validateNativeCIDenial(
            {
              code: 1,
              signal: null,
              stderr: JSON.stringify({ status: 'blocked', code: 'GAP-OTHER-001', message: 'known denial' }),
            },
            structuredExpected,
          ),
        /message or structured contract did not match/,
      );
      assert.throws(
        () =>
          validateNativeCIDenial(
            { code: 1, signal: null, stderr: 'invalid argument; Cannot find package native-runtime' },
            expectedLine,
          ),
        /prerequisite failure/,
      );

      const diagnostics = nativeCIDenialDiagnostics({
        command: 'inert-diagnostic-child',
        args: ['--diagnostic'],
        code: 1,
        signal: null,
        stdout: 'start' + 'o'.repeat(3000) + 'stdout-end',
        stderr: 'start' + 'e'.repeat(3000) + 'stderr-end',
      });

      assert.match(
        diagnostics,
        /^command: "inert-diagnostic-child"\nargs: \["--diagnostic"\]\nexit code: 1\nsignal: null/,
      );
      const tails = diagnostics.match(/stdout tail:\n([\s\S]*?)\nstderr tail:\n([\s\S]*)$/);

      if (!tails || !isStringValue(tails[1]) || !isStringValue(tails[2]))
        throw new Error('Native CI diagnostic tails are missing.');
      const stdoutTail = tails[1];
      const stderrTail = tails[2];
      assert.equal(stdoutTail.length, 2048);
      assert.equal(stderrTail.length, 2048);
      assert.ok(stdoutTail.endsWith('stdout-end'));
      assert.ok(stderrTail.endsWith('stderr-end'));
    },
  ],
];

export { admissionCases };
