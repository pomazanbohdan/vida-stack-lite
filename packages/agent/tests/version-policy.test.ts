import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'bun:test';
import {
  candidateVersion,
  confirmedVersionBaseline,
  main as releaseMain,
  parseDispositionPreparationArgs,
  parseVersionSelection,
  prepareRelease,
  readDispositionProposal,
} from '../../../tooling/agent/release-local.ts';
import { releaseSourceBinding } from '../bin/local-release-artifacts.ts';
import { isRecord } from '../src/contracts/forward-controller-values.ts';

import { isStringValue } from '../src/contracts/predicate-primitives.ts';
import {
  checkRetention,
  checkRequests,
  checkResume,
  checkRefusals,
  checkChain,
} from './helpers/version-policy-successors.ts';
import { seedPackage, writeFixture, json } from './helpers/version-policy-fixtures.ts';
import { checkPending, checkFormation } from './helpers/version-policy-formation.ts';
import { checkNativeDelivery } from './helpers/version-policy-workflow.ts';
import {
  checkDisposition,
  checkUnique,
  checkPrior,
  checkDuplicate,
  checkLegacy,
} from './helpers/version-policy-dispatch.ts';

test(
  'native delivery isolates tracked Source and binds reuse to the exact package dependency cache',
  checkNativeDelivery,
);

test('release Source binding covers every maintained gate root', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-release-source-roots-'));

  try {
    const files = [
      'package.json',
      'agent-runtime.config.v1.yaml',
      'AGENT.sidecar.md',
      'packages/agent/fixture.ts',
      'packages/codex/fixture.ts',
      'tests/agent/fixture.ts',
      'tooling/agent/fixture.ts',
      '.githooks/fixture.ts',
      '.github/workflows/agent-native-delivery.yml',
    ];

    for (const file of files) writeFixture(root, file, Buffer.from('original'));
    const original = releaseSourceBinding(root).source_binding;

    for (const file of files.slice(3, 8)) {
      writeFixture(root, file, Buffer.from('changed'));
      assert.notEqual(releaseSourceBinding(root).source_binding, original, file);
      writeFixture(root, file, Buffer.from('original'));
    }

    assert.equal(releaseSourceBinding(root).source_binding, original);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('explicit disposition preparation accepts one safe proposal path and at most one version selector', () => {
  assert.deepEqual(parseDispositionPreparationArgs(['--proposal', '.tmp/disposition.json']), {
    proposalPath: '.tmp/disposition.json',
    selection: { mode: 'patch', explicit: false },
  });
  assert.deepEqual(parseDispositionPreparationArgs(['--proposal', '.tmp/disposition.json', '--minor']), {
    proposalPath: '.tmp/disposition.json',
    selection: { mode: 'minor', explicit: true },
  });
  assert.deepEqual(parseDispositionPreparationArgs(['--proposal', '.tmp/disposition.json', '--version', '0.1.3']), {
    proposalPath: '.tmp/disposition.json',
    selection: { mode: 'exact', version: '0.1.3', explicit: true },
  });

  for (const args of [
    [],
    ['--minor'],
    ['--proposal'],
    ['--proposal', '--minor'],
    ['--proposal', '../disposition.json'],
    ['--proposal', '.tmp/disposition.json', '--prepare'],
    ['--proposal', '.tmp/disposition.json', '--minor', '--major'],
    ['--proposal', '.tmp/disposition.json', '--version', '0.1.3', '--proposal', '.tmp/other.json'],
  ])
    assert.throws(() => parseDispositionPreparationArgs(args));
});

test('disposition proposal reads stay inside the repository and require a bounded single-link regular file', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-release-disposition-'));

  try {
    const directory = path.join(root, '.tmp');
    mkdirSync(directory);
    const proposalPath = path.join(directory, 'proposal.json');
    const proposal = { status: 'eligible', census: { requestCensus: [], runObservations: [] } };
    writeFileSync(proposalPath, JSON.stringify(proposal), { flag: 'wx' });
    assert.deepEqual(readDispositionProposal(root, '.tmp/proposal.json'), proposal);
    assert.throws(() => readDispositionProposal(root, '../proposal.json'), /invalid relative path/);
    assert.throws(() => readDispositionProposal(root, '.tmp'), /unsafe/);

    const aliasPath = path.join(directory, 'proposal-alias.json');
    linkSync(proposalPath, aliasPath);
    assert.throws(() => readDispositionProposal(root, '.tmp/proposal-alias.json'), /linked or non-regular path/);

    const oversizedPath = path.join(directory, 'oversized.json');
    writeFileSync(oversizedPath, Buffer.alloc(8 * 1024 * 1024 + 1), {
      flag: 'wx',
    });
    assert.throws(() => readDispositionProposal(root, '.tmp/oversized.json'), /unsafe/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('release status reads the selected journal without provisioning scratch', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-release-status-'));

  try {
    const operation = 'status-pending';

    const journal = {
      schema: 'VidaLocalReleaseState/v1',
      operation_id: operation,
      version: '0.1.29',
      status: 'awaiting_assurance',
    };

    const relative = `.agent/work/agent-local-release/${operation}/release.json`;
    const scratch = path.join(root, '.tmp');
    writeFixture(root, relative, journal);
    const status: unknown = await releaseMain(['--status', operation], root);
    assert.ok(isRecord(status));
    const { custody_prerequisite, ...journalStatus } = status;
    assert.deepEqual(journalStatus, journal);
    assert.ok(isRecord(custody_prerequisite));
    assert.ok(isStringValue(custody_prerequisite.prerequisite));
    await assert.rejects(releaseMain(['--status', 'status-missing'], root), /ENOENT/);
    assert.equal(existsSync(scratch), false);

    writeFileSync(scratch, 'unrelated scratch entry', { flag: 'wx' });
    assert.deepEqual(await releaseMain(['--status', operation], root), status);
    assert.equal(readFileSync(scratch, 'utf8'), 'unrelated scratch entry');
    assert.equal(readFileSync(path.join(root, relative), 'utf8'), json(journal));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('patch is the default and increments from the confirmed version', () => {
  assert.equal(candidateVersion('0.1.2', '0.1.2'), '0.1.3');
  assert.equal(candidateVersion('2.4.9', '2.4.9'), '2.4.10');
  assert.equal(candidateVersion('0.1.0', null), '0.1.1');
  assert.equal(candidateVersion('2.4.9', undefined), '2.4.10');
});

test('first release preparation advances the fixture manifest and retries its pending version', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-first-release-version-'));
  let complete = false;

  try {
    const packageManifest = seedPackage(root, '0.1.2');
    const prepared = await prepareRelease(root);
    assert.ok(prepared);
    assert.equal(prepared.version, '0.1.3');
    assert.deepEqual(JSON.parse(readFileSync(path.join(root, 'packages/agent/package.json'), 'utf8')), {
      ...packageManifest,
      version: '0.1.3',
    });
    assert.deepEqual(await prepareRelease(root), prepared);
    complete = true;
  } finally {
    if (complete) rmSync(root, { recursive: true, force: true });
  }
});

test.each([
  ['independent successor retains the first candidate version and predecessor bytes', checkRetention],
  ['successive independent operations issue distinct Source-bound requests and retain earlier bytes', checkRequests],
  ['interrupted successor preparation resumes without rewriting predecessor evidence', checkResume],
] as const)('%s', async (_title, check) => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-independent-successor-'));

  try {
    seedPackage(root);
    await check(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('independent successor refuses missing, changed, foreign and active predecessor state', checkRefusals);

test.each([
  { scenario: 'cycle', reason: /preparation chain is cyclic/ },
  { scenario: 'foreign', reason: /ENOENT|path missing/ },
  { scenario: 'missing', reason: /preparation chain is invalid/ },
  { scenario: 'version', reason: /predecessor differs/ },
  { scenario: 'journal', reason: /predecessor journal differs/ },
])('successor chain rejects $scenario', async ({ scenario, reason }) => {
  await checkChain(scenario, reason);
});

test('minor and major selections apply SemVer reset semantics', () => {
  assert.equal(candidateVersion('0.1.3', '0.1.3', { mode: 'minor' }), '0.2.0');
  assert.equal(candidateVersion('2.4.9', '2.4.9', { mode: 'minor' }), '2.5.0');
  assert.equal(candidateVersion('0.5.7', '0.5.7', { mode: 'major' }), '1.0.0');
  assert.equal(candidateVersion('2.4.9', '2.4.9', { mode: 'major' }), '3.0.0');
  assert.equal(candidateVersion('2.4.9', null, parseVersionSelection(['--minor'])), '2.5.0');
  assert.equal(candidateVersion('2.4.9', null, parseVersionSelection(['--major'])), '3.0.0');
});

test('an exact version must be canonical and higher than the confirmed baseline', () => {
  assert.equal(candidateVersion('0.1.3', '0.1.3', { mode: 'exact', version: '0.5.7' }), '0.5.7');
  assert.equal(candidateVersion('0.9.99', '0.9.99', { mode: 'exact', version: '0.10.0' }), '0.10.0');

  for (const version of ['0.1.3', '0.1.2', '01.2.3', '1.02.3', '1.2.03', '1.2.3-alpha', '1.2.3+build']) {
    assert.throws(() => candidateVersion('0.1.3', '0.1.3', { mode: 'exact', version }), /higher|valid/);
  }
});

test('component overflow and competing CLI overrides fail closed', () => {
  const maximum = Number.MAX_SAFE_INTEGER;
  assert.throws(() => candidateVersion(`${maximum}.0.0`, `${maximum}.0.0`, { mode: 'major' }), /integer bound/);
  assert.throws(() => candidateVersion(`0.0.${maximum}`, `0.0.${maximum}`), /integer bound/);
  assert.throws(() => candidateVersion(`0.0.${maximum}`, null), /integer bound/);
  assert.throws(() => candidateVersion('01.2.3', null), /valid/);
  assert.throws(() => candidateVersion('1.2.3', 'invalid'), /valid/);
  assert.deepEqual(parseVersionSelection([]), { mode: 'patch', explicit: false });
  assert.deepEqual(parseVersionSelection(['--minor']), { mode: 'minor', explicit: true });
  assert.deepEqual(parseVersionSelection(['--major']), { mode: 'major', explicit: true });
  assert.deepEqual(parseVersionSelection(['--version', '0.5.7']), { mode: 'exact', version: '0.5.7', explicit: true });
  assert.throws(() => parseVersionSelection(['--minor', '--major']), /at most one/);
  assert.throws(() => parseVersionSelection(['--version', '0.5.7', '--minor']), /at most one/);
  assert.throws(() => parseVersionSelection(['--version', '01.5.7']), /valid/);
});

test('formed build baseline advances independently from the installed pointer', () => {
  const installed = { operation_id: 'installed', version: '0.1.2' };
  const formed = { operation_id: 'formed', version: '0.1.3' };
  assert.equal(confirmedVersionBaseline(installed, formed), formed);
  const baseline = confirmedVersionBaseline(installed, formed);
  assert.ok(baseline);
  assert.equal(candidateVersion('0.1.3', baseline.version), '0.1.4');
  const retainedBaseline = confirmedVersionBaseline({ version: '2.0.0' }, formed);
  assert.ok(retainedBaseline);
  assert.equal(retainedBaseline.version, '2.0.0');
  assert.equal(confirmedVersionBaseline(installed, null), installed);
});

test('a confirmed pending build keeps its operation and version on default and exact retries', checkPending);

test('fresh formation derives the canonical result from actual native artifact members', checkFormation);

test('one-time pending disposition requires exact terminal or explicit no-issue outcomes', checkDisposition);

test.each([
  ['issued dispatch intents join only to a unique run after issue time and outside prior runs', checkUnique],
  ['dispatch join excludes prior runs and leaves a distinct unmatched source unresolved', checkPrior],
  ['a run cannot close two issued intents, even when request and source match', checkDuplicate],
] as const)('%s', (_title, check) => check());

test('legacy one-shot dispatch evidence normalizes only with an exact retained request profile', checkLegacy);
