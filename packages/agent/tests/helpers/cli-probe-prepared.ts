import { expect } from 'bun:test';
import assert from 'node:assert/strict';
import {
  constants as fsConstants,
  closeSync,
  mkdtempSync,
  openSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openRootFileSync, readFileDescriptorBoundedSync } from '@openclaw/fs-safe/advanced';
import {
  assertRunOperationModulesLoaded,
  preparedCliInputRoles,
  preparedCliOutputHasRepositorySourceWriter,
} from '../../tooling/coverage-cli-child.ts';
import { createPreparedReadCapture } from '../../tooling/coverage-cli-prepared-inputs.ts';
import { z } from 'zod';
import { preparedInputFiles, writePreparedInputs } from './cli-probe-collector.ts';

const classifyWriter = () => {
  assert.equal(
    preparedCliOutputHasRepositorySourceWriter({ next_actions: [{ action: { mutation_scope: 'none' } }] }),
    false,
  );
  assert.equal(
    preparedCliOutputHasRepositorySourceWriter({ next_actions: [{ action: { mutation_scope: 'repository_source' } }] }),
    true,
  );
  assert.throws(
    () =>
      preparedCliOutputHasRepositorySourceWriter({
        next_actions: [{ action: { mutation_scope: 'repository_source' } }, { action: { mutation_scope: 'unknown' } }],
      }),
    /Prepared CLI action mutation scope is invalid/u,
  );
};

const issueWave = () => {
  const noWriter = { next_actions: [{ action: { mutation_scope: 'none' } }] };
  const writer = { next_actions: [{ action: { mutation_scope: 'repository_source' } }] };
  const databaseOnly = new Set(['bin/workspace-database-cli.ts']);
  const writerModules = new Set([...databaseOnly, 'src/orchestration/local-work-admission.ts']);

  assertRunOperationModulesLoaded('run-issue-wave', noWriter, databaseOnly);
  expect(() => assertRunOperationModulesLoaded('run-issue-wave', writer, databaseOnly)).toThrow(
    'Prepared run operation module was not loaded (run-issue-wave): src/orchestration/local-work-admission.ts',
  );
  assertRunOperationModulesLoaded('run-issue-wave', writer, writerModules);
  expect(() => assertRunOperationModulesLoaded('run-admission-prepared', noWriter, databaseOnly)).toThrow(
    'Prepared run operation module was not loaded (run-admission-prepared): src/orchestration/local-work-admission.ts',
  );
};

const captureInput = () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vida-prepared-read-capture-'));
  const intake = path.join(root, '.agent/work/prepared/intake.json');

  const inputFiles = preparedInputFiles(root, intake);

  const captureInput = (role: 'intake' | 'runtime-config' = 'intake') =>
    createPreparedReadCapture(root, intake, [], undefined, [role], preparedCliInputRoles);

  try {
    writePreparedInputs(inputFiles);

    const expected = inputFiles.get(intake)!;

    for (const method of ['path', 'descriptor'] as const) {
      const capture = captureInput();
      let actual: unknown;

      if (method === 'path') {
        actual = capture.apis.readFileSync(intake, 'utf8');
      } else {
        const fd = capture.apis.openSync(intake, 'r');
        actual = capture.apis.readFileSync(fd);
        capture.apis.closeSync(fd);
      }

      const bytes =
        method === 'path'
          ? Buffer.from(String(actual), 'utf8')
          : Buffer.isBuffer(actual)
            ? actual
            : assert.fail('Descriptor read did not return a Buffer.');

      assert.deepEqual(bytes, Buffer.from(expected));
      const evidence = capture.finish();
      assert.equal(evidence.complete, true, JSON.stringify(evidence.issues));
      assert.deepEqual(evidence.issues, []);
      assert.equal(evidence.streams.length, 1);
      assert.equal(evidence.streams[0]!.read_method, 'readFileSync');
      assert.equal(evidence.operations.length, 1);
      assert.equal(evidence.operations[0]!.read_method, 'readFileSync');
      assert.equal(evidence.operations[0]!.eof, true);
    }

    const rootFileCapture = captureInput('runtime-config');

    const runtimeConfig = path.join(root, 'agent-runtime.config.v1.yaml');

    const opened = openRootFileSync({
      absolutePath: runtimeConfig,
      rootPath: root,
      boundaryLabel: 'prepared input test',
      maxBytes: 1024,
    });

    assert.equal(opened.ok, true);

    if (!opened.ok) throw new Error('Root-bounded prepared input open failed.');
    rootFileCapture.observeRootFileOpen(opened.path, opened.fd);
    const rootFileBytes = rootFileCapture.wrapBoundedDescriptorRead(readFileDescriptorBoundedSync)(opened.fd, 1024);
    rootFileCapture.apis.closeSync(opened.fd);
    assert.equal(rootFileBytes.toString(), inputFiles.get(runtimeConfig));
    const rootFileEvidence = rootFileCapture.finish();
    assert.equal(rootFileEvidence.complete, true, JSON.stringify(rootFileEvidence.issues));
    assert.equal(rootFileEvidence.streams[0]!.read_method, 'readFileDescriptorBoundedSync');
    assert.equal(rootFileEvidence.operations[0]!.bytes_read, rootFileBytes.length);
    assert.equal(rootFileEvidence.operations[0]!.eof, false);
    assert.equal(rootFileEvidence.operations[0]!.complete_result, true);

    if (process.platform === 'linux') {
      const parentFd = openSync(root, fsConstants.O_RDONLY | fsConstants.O_DIRECTORY);

      const descriptorCapture = captureInput('runtime-config');

      const descriptorPath = `/proc/self/fd/${parentFd}/agent-runtime.config.v1.yaml`;

      const descriptorFd = descriptorCapture.apis.openSync(
        descriptorPath,
        fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW,
      );

      const descriptorBuffer = Buffer.alloc(Buffer.byteLength(inputFiles.get(runtimeConfig)!));

      const descriptorBytes = descriptorCapture.apis.readSync(
        descriptorFd,
        descriptorBuffer,
        0,
        descriptorBuffer.length,
        null,
      );

      assert.equal(descriptorCapture.apis.readSync(descriptorFd, Buffer.alloc(1), 0, 1, null), 0);
      descriptorCapture.apis.closeSync(descriptorFd);
      closeSync(parentFd);
      assert.equal(descriptorBytes, descriptorBuffer.length);
      assert.equal(descriptorBuffer.toString(), inputFiles.get(runtimeConfig));
      const descriptorEvidence = descriptorCapture.finish();
      assert.equal(descriptorEvidence.complete, true, JSON.stringify(descriptorEvidence.issues));
      assert.equal(descriptorEvidence.streams[0]!.path, runtimeConfig);
      assert.equal(descriptorEvidence.operations.length, 2);
      assert.equal(descriptorEvidence.operations[1]!.eof, true);
    }

    const transient = path.join(root, 'unprepared-transient.txt');
    writeFileSync(transient, 'not a prepared input');
    const unrelatedCapture = createPreparedReadCapture(root, intake, [], undefined, [], []);
    const transientFd = unrelatedCapture.apis.openSync(transient, 'r');
    unlinkSync(transient);
    unrelatedCapture.observeRootFileOpen(transient, transientFd);
    unrelatedCapture.apis.closeSync(transientFd);
    assert.deepEqual(unrelatedCapture.finish().issues, []);

    const missingUnrelatedCapture = captureInput();

    assert.throws(() => missingUnrelatedCapture.apis.readFileSync(transient, 'utf8'), { code: 'ENOENT' });
    assert.equal(missingUnrelatedCapture.apis.readFileSync(intake, 'utf8'), expected);
    const missingUnrelatedEvidence = missingUnrelatedCapture.finish();
    assert.equal(missingUnrelatedEvidence.complete, true);
    assert.deepEqual(missingUnrelatedEvidence.issues, []);
    assert.equal(missingUnrelatedEvidence.streams.length, 1);

    const acceptance = path.join(root, 'acceptance.json');
    writeFileSync(acceptance, Buffer.from([0xff]));

    const byteCapture = createPreparedReadCapture(
      root,
      intake,
      [{ path: acceptance, role: 'acceptance' }],
      undefined,
      ['acceptance'],
      preparedCliInputRoles,
    );

    assert.equal(byteCapture.apis.readFileSync(acceptance, 'utf8'), '\ufffd');
    const byteEvidence = byteCapture.finish();
    assert.equal(byteEvidence.complete, true, JSON.stringify(byteEvidence.issues));
    assert.deepEqual(Buffer.from(String(byteEvidence.payloads[0]!.bytes), 'base64'), Buffer.from([0xff]));

    const unsupportedCapture = captureInput();

    unsupportedCapture.apis.readFileSync(intake, 'latin1');
    const unsupportedEvidence = unsupportedCapture.finish();
    assert.equal(unsupportedEvidence.complete, false);
    assert.ok(unsupportedEvidence.issues.includes('Prepared readFileSync options are unsupported.'));

    const failedCapture = createPreparedReadCapture(root, intake, [], () => false, ['intake'], preparedCliInputRoles);
    const failedResult = failedCapture.apis.readFileSync(intake, 'utf8');
    assert.equal(z.string().parse(failedResult), expected);
    assert.equal(failedCapture.finish().complete, false);

    let alias = path.join(root, 'intake-alias.json');

    if (process.platform === 'win32') {
      const linkedParent = path.join(root, 'intake-alias');
      symlinkSync(path.dirname(intake), linkedParent, 'junction');
      alias = path.join(linkedParent, path.basename(intake));
    } else {
      symlinkSync(intake, alias, 'file');
    }

    const aliasCapture = captureInput();
    assert.deepEqual(aliasCapture.apis.readFileSync(alias), Buffer.from(expected));
    const aliasEvidence = aliasCapture.finish();
    assert.equal(aliasEvidence.complete, false);
    assert.ok(aliasEvidence.issues.includes('Prepared readFileSync path is not canonical.'));

    const aliasOpenCapture = captureInput();
    const aliasFd = aliasOpenCapture.apis.openSync(alias, 'r');
    assert.deepEqual(aliasOpenCapture.apis.readFileSync(aliasFd), Buffer.from(expected));
    aliasOpenCapture.apis.closeSync(aliasFd);
    const aliasOpenEvidence = aliasOpenCapture.finish();
    assert.equal(aliasOpenEvidence.complete, false);
    assert.ok(aliasOpenEvidence.issues.includes('Prepared input open path is not canonical.'));

    const missingRequiredCapture = captureInput();

    unlinkSync(intake);
    assert.throws(() => missingRequiredCapture.apis.readFileSync(intake, 'utf8'), { code: 'ENOENT' });
    const missingRequiredEvidence = missingRequiredCapture.finish();
    assert.equal(missingRequiredEvidence.complete, false);
    assert.ok(missingRequiredEvidence.issues.includes('Prepared readFileSync input identity could not be observed.'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

export { classifyWriter, issueWave, captureInput };
