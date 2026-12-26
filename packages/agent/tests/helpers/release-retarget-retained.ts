import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Database } from 'bun:sqlite';
import { spyOn } from 'bun:test';
import * as serviceCustody from '../../src/config/service-operation-custody.ts';
import { releaseState } from '../../bin/local-release-artifacts.ts';
import { releaseDigest as sha } from '../../src/config/local-release-artifacts-boundary.ts';
import * as releaseLocal from '../../../../tooling/agent/release-local.ts';
import { isRecord as isFixtureRecord } from '../../src/contracts/forward-controller-values.ts';
import * as ciEvidence from '../../../../tooling/agent/release-ci-evidence.ts';
import { readBunPackMetadata } from '../../tooling/bun-pack-metadata.ts';
import { isFunctionValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { testFile } from './release-retarget-core.ts';
import { read, invokeFixtureFunction } from './release-retarget-data.ts';
import { withPairProvider } from './release-retarget-provider.ts';
import { verifyWithoutMaterializingSource } from './release-retarget-terminal.ts';

const checkRetainedTerminalProof = async () => {
  const fixtureRoot = process.env.VIDA_RETAINED_PAIR_ROOT;
  const operation = process.env.VIDA_RETAINED_PAIR_OPERATION;
  const workspace = process.env.VIDA_RETAINED_PAIR_WORKSPACE;
  assert.ok(fixtureRoot && operation && workspace);
  const root = path.resolve(fixtureRoot);
  const folder = `.agent/work/agent-local-release/${operation}`;
  const journal = read(root, `${folder}/release.json`);
  assert.equal(sha(journal), process.env.VIDA_RETAINED_PAIR_JOURNAL_SHA);
  assert.equal(sha(read(root, `${folder}/ci-sdk-intake.json`)), process.env.VIDA_RETAINED_PAIR_INTAKE_SHA);
  assert.equal(sha(read(root, `${folder}/retarget/plan.json`)), process.env.VIDA_RETAINED_PAIR_PLAN_SHA);
  assert.equal(
    sha(read(root, `${folder}/publication-qualification/123-2/qualification.json`)),
    process.env.VIDA_RETAINED_PAIR_MARKER_SHA,
  );
  const database = serviceCustody.openServiceOperationDatabase(root, '.vida/work/workspace.v1.sqlite', workspace);

  try {
    const row = serviceCustody.readServiceOperationCustodyForOperation(database, workspace, operation);
    assert.ok(row && row.phase === 'terminal' && row.owner_kind === 'release-pack-worker');
    assert.equal(row.evidence_digest, process.env.VIDA_RETAINED_PAIR_CUSTODY_SHA);
    assert.deepEqual(await releaseLocal.verifyRetargetedPackTerminalProof(root, operation, row), {
      phase: 'terminal',
      evidence_digest: row.evidence_digest,
    });
    await assert.rejects(
      releaseLocal.verifyRetargetedPackTerminalProof(root, operation, { ...row, evidence_digest: '0'.repeat(64) }),
      /Terminal npm pack custody differs/,
    );
    assert.deepEqual(serviceCustody.readServiceOperationCustodyForOperation(database, workspace, operation), row);
    assert.deepEqual(read(root, `${folder}/release.json`), journal);
  } finally {
    serviceCustody.closeServiceOperationDatabase(database);
  }
};

const checkRetainedQualifiedRetry = async () => {
  const fixtureRoot = process.env.VIDA_RETAINED_PAIR_ROOT;
  const operation = process.env.VIDA_RETAINED_PAIR_OPERATION;
  assert.ok(fixtureRoot && operation);
  const root = path.resolve(fixtureRoot);
  const folder = `.agent/work/agent-local-release/${operation}`;
  const marker = `${folder}/publication-qualification/123-2/qualification.json`;
  const paths = [`${folder}/release.json`, `${folder}/ci-sdk-intake.json`, `${folder}/retarget/plan.json`, marker];
  const before = paths.map((file) => read(root, file));
  assert.deepEqual(before.map(sha), [
    process.env.VIDA_RETAINED_PAIR_JOURNAL_SHA,
    process.env.VIDA_RETAINED_PAIR_INTAKE_SHA,
    process.env.VIDA_RETAINED_PAIR_PLAN_SHA,
    process.env.VIDA_RETAINED_PAIR_MARKER_SHA,
  ]);
  const context = ciEvidence.readNativePairSelection(root, operation, 'historical');
  assert.ok(context);
  await withPairProvider(
    { root, commit: context.selection.commit, pair: { linux: context.linux, windows: context.windows } },
    operation,
    context.selection.version,
    folder,
    '.agent/work/agent-local-release/pending.json',
    undefined,
    true,
  );
  assert.deepEqual(
    paths.map((file) => read(root, file)),
    before,
  );
};

const checkRetainedProof = async () => {
  const fixtureRoot = process.env.VIDA_RETAINED_PAIR_ROOT;
  const operation = process.env.VIDA_RETAINED_PAIR_OPERATION;
  const workspace = process.env.VIDA_RETAINED_PAIR_WORKSPACE;
  assert.ok(fixtureRoot && operation && workspace);
  const root = path.resolve(fixtureRoot);
  const folder = `.agent/work/agent-local-release/${operation}`;
  assert.equal(existsSync(path.join(root, 'packages/agent/dist/standalone/manifest.json')), false);
  const executableName = process.platform === 'win32' ? 'vida-agent-bun-windows-x64.exe' : 'vida-agent-bun-linux-x64';
  assert.equal(existsSync(path.join(root, 'packages/agent/dist/standalone', executableName)), false);
  const journal = read(root, `${folder}/release.json`);
  assert.equal(sha(journal), process.env.VIDA_RETAINED_PAIR_JOURNAL_SHA);
  assert.equal(sha(read(root, `${folder}/ci-sdk-intake.json`)), process.env.VIDA_RETAINED_PAIR_INTAKE_SHA);
  assert.equal(sha(read(root, `${folder}/retarget/plan.json`)), process.env.VIDA_RETAINED_PAIR_PLAN_SHA);
  assert.equal(
    sha(read(root, `${folder}/publication-qualification/123-2/qualification.json`)),
    process.env.VIDA_RETAINED_PAIR_MARKER_SHA,
  );
  const database = serviceCustody.openServiceOperationDatabase(root, '.vida/work/workspace.v1.sqlite', workspace);

  try {
    const row = serviceCustody.readServiceOperationCustodyForOperation(database, workspace, operation);
    assert.ok(row && row.phase === 'terminal' && row.owner_kind === 'release-pack-worker');
    assert.equal(row.evidence_digest, process.env.VIDA_RETAINED_PAIR_CUSTODY_SHA);

    const proof = await verifyWithoutMaterializingSource(() =>
      releaseLocal.verifyRetargetHandoffProof(root, operation, row),
    );

    assert.ok(proof);
    assert.equal(proof.phase, 'prepared');
    assert.equal(proof.previous_evidence_digest, row.evidence_digest);

    const terminal = await verifyWithoutMaterializingSource(() =>
      releaseLocal.verifyRetargetedPackTerminalProof(root, operation, row),
    );

    assert.deepEqual(terminal, { phase: 'terminal', evidence_digest: row.evidence_digest });
    await assert.rejects(
      releaseLocal.verifyRetargetHandoffProof(root, operation, { ...row, evidence_digest: '0'.repeat(64) }),
      /Terminal npm pack custody differs/,
    );
    assert.deepEqual(serviceCustody.readServiceOperationCustodyForOperation(database, workspace, operation), row);
    assert.deepEqual(read(root, `${folder}/release.json`), journal);
  } finally {
    serviceCustody.closeServiceOperationDatabase(database);
  }
};

const checkRetainedHandoff = async () => {
  const fixtureRoot = process.env.VIDA_RETAINED_PAIR_ROOT;
  const operation = process.env.VIDA_RETAINED_PAIR_OPERATION;
  assert.ok(fixtureRoot && operation);
  const root = path.resolve(fixtureRoot);
  const folder = `.agent/work/agent-local-release/${operation}`;
  const journal = read(root, `${folder}/release.json`);
  assert.equal(sha(journal), process.env.VIDA_RETAINED_PAIR_JOURNAL_SHA);
  assert.equal(sha(read(root, `${folder}/ci-sdk-intake.json`)), process.env.VIDA_RETAINED_PAIR_INTAKE_SHA);
  assert.equal(sha(read(root, `${folder}/retarget/plan.json`)), process.env.VIDA_RETAINED_PAIR_PLAN_SHA);
  assert.equal(
    sha(read(root, `${folder}/publication-qualification/123-2/qualification.json`)),
    process.env.VIDA_RETAINED_PAIR_MARKER_SHA,
  );
  assert.equal(existsSync(path.join(root, '.agent/work/agent-local-release/successful.json')), false);
  const custody = new Database(path.join(root, '.vida/work/workspace.v1.sqlite'), { readonly: true });
  let beforeCustody: unknown;

  try {
    beforeCustody = custody
      .query('SELECT * FROM agent_host_service_operation_custody WHERE operation_id=?')
      .get(operation);
  } finally {
    custody.close();
  }

  const fixtureSource = read(root, 'tooling/agent/release-local.ts').toString('utf8');

  const activeSource = read(
    path.resolve(path.dirname(testFile), '../../..'),
    'tooling/agent/release-local.ts',
  ).toString('utf8');

  for (const name of [
    'releaseEvidenceDigest',
    'verifyRetargetHandoffProof',
    'assertRetargetHandoffIdentity',
    'assertRetargetHandoffLineage',
    'assertRetargetPackOwnerEvidence',
    'verifyRetargetedPackTerminalProof',
    'advancePackCustodyToRelease',
    'readPreparedInitializedReleaseImage',
    'reserveInitializedReleaseWorker',
  ]) {
    const extract = (source: string) => {
      const start = source.indexOf(`function ${name}(`);
      assert.ok(start >= 0, name);
      const end = source.indexOf('\n}', start);
      assert.ok(end > start, name);

      return source.slice(start, end + 2);
    };

    assert.equal(extract(fixtureSource), extract(activeSource), name + ' differs from the active owner');
  }

  const childProcess = await import('node:child_process');
  let spawns = 0;

  const adapter = spyOn(childProcess, 'spawn').mockImplementation(() => {
    spawns++;
    throw Error('fixture spawn stopped');
  });

  try {
    const ownerValue: unknown = await import(pathToFileURL(path.join(root, 'tooling/agent/release-local.ts')).href);

    if (!isFixtureRecord(ownerValue)) throw new Error('fixture release owner module is malformed');
    const ownerMain: unknown = ownerValue.main;

    if (!isFunctionValue(ownerMain)) throw new Error('fixture release owner has no main entrypoint');

    await assert.rejects(async () => {
      await invokeFixtureFunction(ownerMain, ownerValue, [['--operation', operation]]);
    }, /Terminal npm pack custody differs from the retargeted beforeimage/);
    assert.equal(spawns, 0);
    assert.deepEqual(read(root, `${folder}/release.json`), journal);
    const after = new Database(path.join(root, '.vida/work/workspace.v1.sqlite'), { readonly: true });

    try {
      assert.deepEqual(
        after.query('SELECT * FROM agent_host_service_operation_custody WHERE operation_id=?').get(operation),
        beforeCustody,
      );
    } finally {
      after.close();
    }
  } finally {
    adapter.mockRestore();
  }
};

const checkRetainedNegative = async () => {
  const fixtureRoot = process.env.VIDA_RETAINED_PAIR_ROOT;
  const operation = process.env.VIDA_RETAINED_PAIR_OPERATION;
  assert.ok(fixtureRoot && operation);
  const root = path.resolve(fixtureRoot);
  const folder = `.agent/work/agent-local-release/${operation}`;
  const base = `${folder}/publication-qualification/123-2`;
  const journal = read(root, `${folder}/release.json`);
  const pendingBytes = read(root, '.agent/work/agent-local-release/pending.json');
  assert.equal(sha(journal), process.env.VIDA_RETAINED_PAIR_JOURNAL_SHA);
  assert.equal(sha(read(root, `${base}/intent.json`)), process.env.VIDA_RETAINED_PAIR_INTENT_SHA);
  assert.equal(sha(read(root, `${base}/before-journal.json`)), process.env.VIDA_RETAINED_PAIR_BEFORE_SHA);
  const context = ciEvidence.readNativePairSelection(root, operation);
  assert.ok(context);
  const archivePath = path.join(root, '.tmp/releases', operation, `vida-agent-${context.selection.version}.tgz`);
  const bytes = readFileSync(archivePath);
  assert.equal(sha(bytes), process.env.VIDA_RETAINED_PAIR_ARCHIVE_SHA);
  const intent: unknown = JSON.parse(read(root, `${base}/intent.json`).toString('utf8'));
  assert.ok(isFixtureRecord(intent) && isFixtureRecord(intent.binding) && Array.isArray(intent.binding.producers));

  const pair = intent.binding.producers.map((entry, index: number) => {
    assert.ok(isFixtureRecord(entry) && isStringValue(entry.request_id) && isStringValue(entry.transport_sha256));

    return {
      request_id: entry.request_id,
      artifact_id: String(index + 1),
      transport_sha256: index === 0 ? '0'.repeat(64) : entry.transport_sha256,
    };
  });

  const receipt = `${folder}/ci-sdk-intake.json`;
  assert.equal(existsSync(path.join(root, receipt)), false);
  await assert.rejects(
    releaseLocal.recordCISdkBeforeimage({
      root,
      operation,
      version: context.selection.version,
      sourceBinding: context.selection.source_binding,
      runId: '123',
      runAttempt: 1,
      pair,
      sdk: {
        archive_bytes: bytes,
        receipt_bytes: read(root, `${base}/sdk-receipt.json`),
        pack_metadata: await readBunPackMetadata({
          archive: archivePath,
          name: 'vida-agent',
          version: context.selection.version,
          filename: path.basename(archivePath),
        }),
      },
      expectedJournal: journal,
      expectedPending: pendingBytes,
      recheck: () => undefined,
    }),
    /Terminal SDK qualification beforeimage differs/,
  );
  assert.equal(existsSync(path.join(root, receipt)), false);
  assert.deepEqual(read(root, `${folder}/release.json`), journal);
  assert.deepEqual(read(root, '.agent/work/agent-local-release/pending.json'), pendingBytes);
};

const checkRetainedResume = async () => {
  const fixtureRoot = process.env.VIDA_RETAINED_PAIR_ROOT;
  const operation = process.env.VIDA_RETAINED_PAIR_OPERATION;
  assert.ok(fixtureRoot && operation);
  const root = path.resolve(fixtureRoot);
  const folder = `.agent/work/agent-local-release/${operation}`;
  const base = `${folder}/publication-qualification/123-2`;
  const context = ciEvidence.readNativePairSelection(root, operation);
  assert.ok(context);
  assert.equal(sha(read(root, `${folder}/release.json`)), process.env.VIDA_RETAINED_PAIR_JOURNAL_SHA);
  assert.equal(sha(read(root, `${base}/intent.json`)), process.env.VIDA_RETAINED_PAIR_INTENT_SHA);
  assert.equal(sha(read(root, `${base}/before-journal.json`)), process.env.VIDA_RETAINED_PAIR_BEFORE_SHA);
  assert.equal(
    sha(read(root, `.tmp/releases/${operation}/vida-agent-${context.selection.version}.tgz`)),
    process.env.VIDA_RETAINED_PAIR_ARCHIVE_SHA,
  );
  assert.equal(existsSync(path.join(root, folder, 'ci-sdk-intake.json')), false);
  assert.equal(existsSync(path.join(root, folder, 'retarget')), false);
  assert.equal(existsSync(path.join(root, base, 'qualification.json')), false);
  await withPairProvider(
    { root, commit: context.selection.commit, pair: { linux: context.linux, windows: context.windows } },
    operation,
    context.selection.version,
    folder,
    '.agent/work/agent-local-release/pending.json',
    undefined,
    true,
  );
};

const checkRetainedPair = async () => {
  const fixtureRoot = process.env.VIDA_RETAINED_PAIR_ROOT;
  const operation = process.env.VIDA_RETAINED_PAIR_OPERATION;
  assert.ok(fixtureRoot && operation);
  const root = path.resolve(fixtureRoot);
  const folder = `.agent/work/agent-local-release/${operation}`;
  assert.equal(sha(read(root, `${folder}/release.json`)), process.env.VIDA_RETAINED_PAIR_JOURNAL_SHA);
  assert.equal(sha(read(root, `${folder}/native-pair.json`)), process.env.VIDA_RETAINED_PAIR_SELECTION_SHA);
  assert.equal(sha(read(root, `${folder}/tests.json`)), process.env.VIDA_RETAINED_PAIR_TESTS_SHA);
  assert.equal(
    sha(read(root, '.agent/work/agent-local-release/pending.json')),
    process.env.VIDA_RETAINED_PAIR_PENDING_SHA,
  );
  const state = releaseState(path.join(root, folder, 'release.json'));
  assert.equal(
    sha(read(root, `.tmp/releases/${operation}/vida-agent-${state.version}.tgz`)),
    process.env.VIDA_RETAINED_PAIR_ARCHIVE_SHA,
  );
  assert.equal(existsSync(path.join(root, folder, 'publication-qualification')), false);
  assert.equal(existsSync(path.join(root, folder, 'retarget')), false);
  const context = ciEvidence.readNativePairSelection(root, operation);
  assert.ok(context);
  const db = new Database(path.join(root, '.vida/work/workspace.v1.sqlite'), { readonly: true });

  try {
    const row = db
      .query<{ phase: string; owner_kind: string; revision: number; evidence_digest: string }, [string]>(
        'SELECT phase,owner_kind,revision,evidence_digest FROM agent_host_service_operation_custody WHERE operation_id=?',
      )
      .get(operation);

    assert.deepEqual(row, {
      phase: 'terminal',
      owner_kind: 'release-pack-worker',
      revision: 4,
      evidence_digest: process.env.VIDA_RETAINED_PAIR_CUSTODY_SHA,
    });
  } finally {
    db.close();
  }

  await withPairProvider(
    { root, commit: context.selection.commit, pair: { linux: context.linux, windows: context.windows } },
    operation,
    context.selection.version,
    folder,
    '.agent/work/agent-local-release/pending.json',
    undefined,
    true,
  );
};

export {
  checkRetainedTerminalProof,
  checkRetainedQualifiedRetry,
  checkRetainedProof,
  checkRetainedHandoff,
  checkRetainedNegative,
  checkRetainedResume,
  checkRetainedPair,
};
