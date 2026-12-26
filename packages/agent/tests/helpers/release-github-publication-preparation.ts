import assert from 'node:assert/strict';
import { spyOn } from 'bun:test';
import * as fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import * as releaseArtifacts from '../../bin/local-release-artifacts.ts';
import { getReleaseSourceRoots, releaseState, withReleaseAdmission } from '../../bin/local-release-artifacts.ts';
import { releaseJSON } from '../../src/config/local-release-artifacts-boundary.ts';
import * as releaseBoundary from '../../src/config/local-release-artifacts-boundary.ts';
import {
  publishReleasePreparation,
  readCommittedReleaseRecipe,
  readReleasePreparation,
  resumeReleasePreparation,
} from '../../bin/release-preparation.ts';
import { publishGitHubRelease } from '../../../../tooling/agent/release-github-publication.ts';
import { recordCIDeliveryRequest } from '../../../../tooling/agent/release-ci-evidence.ts';
import { main as releaseMain } from '../../../../tooling/agent/release-local.ts';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { identity, taggerDate, producers, MemoryGitHub } from './github-publication.ts';
import { retirementProvider, retirementWorkflow } from './release-github-publication-retirement.ts';
import { managedAssets } from './release-github-publication-baseline.ts';

const predecessor = {
  schema: 'VidaLocalReleaseState/v1',
  operation_id: identity.operation_id,
  version: identity.version,
  status: 'awaiting_assurance',
} as const;

const manifest = {
  name: 'vida-agent',
  version: predecessor.version,
  bin: { 'vida-agent': './bin/vida-agent.ts' },
  engines: { bun: '1.4.5' },
  packageManager: 'bun@1.4.5',
};

const manifestFile = 'packages/agent/package.json';
const custody = '.agent/work/agent-local-release';

const custodyFiles = ['committed-source.json', 'disposition.json', 'preparation.json', 'release.json'];

function preserve(root: string, additional: string[] = []) {
  const bytes = [...custodyFiles, ...additional].map(
    (name) => [path.join(root, name), fs.readFileSync(path.join(root, name))] as const,
  );

  return () => {
    for (const [file, before] of bytes) assert.deepEqual(fs.readFileSync(file), before);
  };
}

async function interrupted(run: () => Promise<object | null | void>, reason: string, afterFile?: string) {
  const save = releaseArtifacts.saveReleaseState;

  const mock = spyOn(releaseArtifacts, 'saveReleaseState').mockImplementation((file, value) => {
    if (!afterFile && path.basename(file) === 'committed-source.json') throw new Error(reason);
    save(file, value);

    if (file === afterFile) throw new Error(reason);
  });

  try {
    await assert.rejects(run(), new RegExp(reason));
  } finally {
    mock.mockRestore();
  }
}

function workspace(root: string) {
  const write = (relative: string, bytes: string | Buffer) => {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
  };

  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'core.autocrlf=false', '-c', 'user.name=fixture', '-c', 'user.email=fixture@invalid', '-C', root, ...args],
      { encoding: 'utf8', windowsHide: true, timeout: 3000 },
    ).trim();

  const api = new MemoryGitHub();
  let observedRequests = 0;
  let changeJournalDuringRead: (() => void) | undefined;
  let fence: ReturnType<typeof retirementProvider> | undefined;

  const fetcher = async (input: string | URL | Request, init?: RequestInit) => {
    observedRequests++;
    changeJournalDuringRead?.();

    if (fence) return fence.fetcher(input, init);
    const url = new URL(input instanceof Request ? input.url : input);
    const prefix = '/repos/pomazanbohdan/vida-stack-lite';
    assert.equal(url.origin, 'https://api.github.com');
    assert.ok(url.pathname.startsWith(prefix + '/'));
    assert.equal(init?.method ?? 'GET', 'GET');
    const suffix = url.pathname.slice(prefix.length) + url.search;
    const asset = /^\/releases\/assets\/(\d+)$/.exec(suffix);

    if (asset) {
      const bytes = await api.download(Number(asset[1]));

      return new Response(new Uint8Array(bytes), { headers: { 'Content-Length': String(bytes.length) } });
    }

    return Response.json(await api.json('GET', suffix));
  };

  async function duringRead(file: string, bytes: Buffer, restore: Buffer, check: () => Promise<void>) {
    changeJournalDuringRead = () => {
      changeJournalDuringRead = undefined;
      fs.writeFileSync(file, bytes);
    };

    try {
      await check();
    } finally {
      changeJournalDuringRead = undefined;
      fs.writeFileSync(file, restore);
    }
  }

  return {
    root,
    write,
    git,
    api,
    fetcher,
    duringRead,
    reads: () => observedRequests,
    monitor: (value: ReturnType<typeof retirementProvider>) => {
      fence = value;

      return value;
    },
  };
}

type Workspace = ReturnType<typeof workspace>;

async function published({ root, write, git, api }: Workspace) {
  for (const source of getReleaseSourceRoots()) {
    write(source.kind === 'file' ? source.path : source.path + '/fixture.txt', '{}\n');
  }

  write(manifestFile, releaseJSON(manifest));
  write('packages/agent/.bun-version', '1.4.5\n');
  write('AGENTS.md', 'fixture policy\n');
  write(
    'agent-runtime.config.v1.yaml',
    fs.readFileSync(path.resolve(import.meta.dir, '../../../..', 'agent-runtime.config.v1.yaml')),
  );
  git('init', '-qb', 'main');
  git('add', '-A');
  git('commit', '-qm', 'published fixture');
  const publishedCommit = git('rev-parse', 'HEAD');
  await withReleaseAdmission(root, () => publishReleasePreparation(root, predecessor, manifest, null));
  const context = { schema: 'ProjectContext/v1', repository_id: 'vida-agent', project_ids: ['agent'] };

  const issued = producers().map((item) => ({
    ...item,
    request: recordCIDeliveryRequest({
      root,
      operation: predecessor.operation_id,
      context,
      target: item.request.target,
    }),
  }));

  const source_binding = issued[0]?.request.source_binding ?? assert.fail('missing predecessor request');
  await publishGitHubRelease({
    api,
    identity: { ...identity, source_commit: publishedCommit, source_binding },
    tagger_date: taggerDate,
    formAssets: async () => ({ producers: issued, assets: managedAssets }),
  });
  const beforeRemote = [...api.mutations];
  const predecessorRelative = `${custody}/${predecessor.operation_id}/release.json`;
  const predecessorJournal = path.join(root, predecessorRelative);
  const oldJournal = fs.readFileSync(predecessorJournal);
  write('packages/agent/patch.txt', 'reviewed patch\n');
  git('add', '--', 'packages/agent/patch.txt');
  git('commit', '-qm', 'reviewed patch');
  const base = git('rev-parse', 'HEAD');
  const unrelated = git('commit-tree', 'HEAD^{tree}', '-m', 'unrelated root');
  const wip = Buffer.from('working manifest bytes\r\n');
  write(manifestFile, wip);
  await assert.rejects(releaseMain(['--prepare-after-publication', predecessor.operation_id], root), /Usage:/);
  await assert.rejects(releaseMain(['--issue-native-pair', predecessor.operation_id], root), /Usage:/);

  return { publishedCommit, beforeRemote, predecessorRelative, predecessorJournal, oldJournal, base, unrelated, wip };
}

async function successor(
  { root, write, git, duringRead, reads }: Workspace,
  prior: Awaited<ReturnType<typeof published>>,
) {
  const { predecessorRelative, predecessorJournal, oldJournal, base, unrelated, wip } = prior;

  const prepare = (commit: string) =>
    releaseMain(['--prepare-after-publication', predecessor.operation_id, commit], root);

  const originalRead = releaseBoundary.readReleaseBytes;
  const pendingPath = path.join(root, custody, 'pending.json');
  const beforePending = fs.readFileSync(pendingPath);
  let captured = false;

  const journalCapture = spyOn(releaseBoundary, 'readReleaseBytes').mockImplementation((...args) => {
    const bytes = originalRead(...args);

    if (captured || args[0] !== root || args[1] !== predecessorRelative) return bytes;
    captured = true;

    return Buffer.from(releaseJSON({ ...predecessor, status: 'failed' }));
  });

  try {
    await assert.rejects(prepare(base), /not the current uninstalled pending candidate/);
  } finally {
    journalCapture.mockRestore();
  }

  assert.ok(captured);
  assert.equal(reads(), 0);
  assert.deepEqual(fs.readFileSync(pendingPath), beforePending);
  assert.deepEqual(fs.readFileSync(predecessorJournal), oldJournal);
  const changedJournal = Buffer.concat([oldJournal, Buffer.from('\n')]);

  await duringRead(predecessorJournal, changedJournal, oldJournal, async () => {
    await assert.rejects(prepare(base), /Published predecessor changed during observation/);
    assert.deepEqual(fs.readFileSync(pendingPath), beforePending);
    assert.deepEqual(fs.readFileSync(predecessorJournal), changedJournal);
  });
  await assert.rejects(prepare(unrelated), /does not descend/);
  assert.deepEqual(fs.readFileSync(predecessorJournal), oldJournal);
  assert.equal(releaseState(pendingPath).operation_id, predecessor.operation_id);
  await prepare(base);
  const successor = releaseState(pendingPath);
  const recipe = readCommittedReleaseRecipe(root, successor) ?? assert.fail('missing successor recipe');
  assert.equal(successor.version, '0.1.7');
  assert.equal(recipe.commit, base);
  assert.equal(Buffer.from(recipe.manifest_after, 'base64').toString(), releaseJSON({ ...manifest, version: '0.1.7' }));
  const versionedManifest = Buffer.from(recipe.manifest_after, 'base64');
  write(manifestFile, versionedManifest);
  write('packages/agent/patch.txt', 'reviewed corrections\n');
  git('add', '--', manifestFile, 'packages/agent/patch.txt');
  git('commit', '-qm', 'versioned correction');
  const revisedSource = git('rev-parse', 'HEAD');
  write(manifestFile, wip);
  const successorRoot = `${custody}/${successor.operation_id}`;

  const checkSuccessor = preserve(path.join(root, successorRoot));
  const priorPending = fs.readFileSync(pendingPath);
  const issue = (operation: string) => releaseMain(['--issue-native-pair', operation, revisedSource], root);

  const revise = (operation = successor.operation_id, commit = revisedSource) =>
    releaseMain(['--prepare-independent-successor', operation, commit], root);

  write(`${successorRoot}/worker.sqlite`, 'retained worker custody');
  await assert.rejects(revise(), /worker, request, or archive custody/);
  assert.deepEqual(fs.readFileSync(pendingPath), priorPending);
  fs.unlinkSync(path.join(root, successorRoot, 'worker.sqlite'));

  const revised = await revise();
  const current = releaseState(pendingPath);
  const currentRecipe = readCommittedReleaseRecipe(root, current) ?? assert.fail('missing revised recipe');
  assert.notEqual(current.operation_id, successor.operation_id);
  assert.equal(current.version, successor.version);
  assert.equal(currentRecipe.commit, revisedSource);
  assert.equal(currentRecipe.predecessor_operation_id, predecessor.operation_id);
  assert.deepEqual(Buffer.from(currentRecipe.manifest_before, 'base64'), versionedManifest);
  assert.equal(currentRecipe.manifest_after, currentRecipe.manifest_before);
  assert.deepEqual(await revise(), revised);
  await assert.rejects(revise(successor.operation_id, base), /unissued preparation retry differs/);
  await assert.rejects(issue(successor.operation_id), /request operation differs/);
  const requests = await issue(current.operation_id);
  assert.ok(requests !== null && 'windows' in requests && 'linux' in requests);
  assert.ok(isRecord(requests.linux) && isStringValue(requests.linux.request_id));
  await assert.rejects(revise(current.operation_id), /worker, request, or archive custody/);

  return {
    pendingPath,
    revisedSource,
    checkSuccessor,
    current,
    requests,
    linuxId: requests.linux.request_id,
    originalRead,
  };
}

async function inspectPair(
  { root, write, duringRead, monitor }: Workspace,
  selected: Awaited<ReturnType<typeof successor>>,
) {
  const { current, pendingPath, originalRead, linuxId } = selected;
  const inspect = () => releaseMain(['--inspect-native-pair-retirement', current.operation_id, '104'], root);
  const sealedPath = path.join(root, custody, current.operation_id, 'native-pair.json');
  const beforeSeal = fs.readFileSync(sealedPath);
  const pendingAfterIssue = fs.readFileSync(pendingPath);
  const fence = monitor(retirementProvider(current.version));
  let receiptReads = 0;

  const capture = spyOn(releaseBoundary, 'readReleaseBytes').mockImplementation((...args) => {
    if (args[0] === root && args[1] === `${custody}/${current.operation_id}/preparation.json`) receiptReads++;

    return originalRead(...args);
  });

  const proof = await inspect().finally(() => capture.mockRestore());
  assert.ok(proof && 'historical_outcome' in proof);
  assert.equal(proof.historical_outcome, 'UNKNOWN');
  assert.equal(proof.successor_version, '0.1.8');
  assert.equal(receiptReads, 2);
  assert.deepEqual(fs.readFileSync(pendingPath), pendingAfterIssue);
  assert.deepEqual(fs.readFileSync(sealedPath), beforeSeal);

  const previousCalls = fence.calls.length;
  const result = `${custody}/${current.operation_id}/ci/${linuxId}/result.json`;
  write(result, '{}');

  try {
    await assert.rejects(inspect(), /existing CI result or foreign request custody/);
    assert.equal(fence.calls.length, previousCalls);
  } finally {
    fs.unlinkSync(path.join(root, result));
  }

  await duringRead(sealedPath, Buffer.concat([beforeSeal, Buffer.from('\n')]), beforeSeal, async () => {
    await assert.rejects(inspect(), /native pair selection bytes differ/);
    assert.deepEqual(fs.readFileSync(pendingPath), pendingAfterIssue);
  });

  return { proof, pendingAfterIssue };
}

async function retirePair(
  { root, write, git, duringRead, monitor, api }: Workspace,
  prior: Awaited<ReturnType<typeof published>>,
  selected: Awaited<ReturnType<typeof successor>>,
  inspection: Awaited<ReturnType<typeof inspectPair>>,
) {
  const { publishedCommit, wip } = prior;
  const { revisedSource, current, requests, pendingPath, linuxId } = selected;
  const { pendingAfterIssue } = inspection;
  const nextVersion = '0.1.8';
  const nextManifest = releaseJSON({ ...manifest, version: nextVersion });
  write(manifestFile, nextManifest);
  git('add', '--', manifestFile);
  const nextTree = git('write-tree');
  git('reset', '-q', '--', manifestFile);
  write(manifestFile, wip);
  const nextSource = git('commit-tree', nextTree, '-p', publishedCommit, '-m', 'retired-pair successor');
  assert.equal(git('merge-base', nextSource, revisedSource), publishedCommit);
  const foreignSource = git('commit-tree', nextTree, '-m', 'foreign versioned Source');
  let fenceHeld = true;

  const fence = monitor(
    retirementProvider(current.version, (suffix) => {
      if (!fenceHeld && suffix === retirementWorkflow) return Response.json({ state: 'active' });

      if (suffix === `/git/ref/tags/v${predecessor.version}` || suffix.startsWith('/git/tags/'))
        return api.json('GET', suffix).then((value) => Response.json(value));

      return undefined;
    }),
  );

  const retire = (commit = nextSource, rule = '104') =>
    releaseMain(['--prepare-retired-native-pair', current.operation_id, commit, rule], root);

  const resume = () => withReleaseAdmission(root, () => resumeReleasePreparation(root), true);
  const intentPath = path.join(root, custody, 'preparation.json');
  await assert.rejects(retire(foreignSource), /does not descend/);
  assert.equal(fs.existsSync(intentPath), false);
  assert.deepEqual(fs.readFileSync(pendingPath), pendingAfterIssue);

  const custodyEntries = fs.readdirSync(path.join(root, custody)).sort();
  const competingPointer = Buffer.from(releaseJSON({ ...current, operation_id: 'competing-pending' }));

  await duringRead(pendingPath, competingPointer, pendingAfterIssue, async () => {
    await assert.rejects(retire(), /native pair pending changed during GitHub observation/);
    assert.equal(fs.existsSync(intentPath), false);
    assert.deepEqual(fs.readFileSync(pendingPath), competingPointer);
    assert.deepEqual(fs.readdirSync(path.join(root, custody)).sort(), custodyEntries);
  });
  assert.ok(isRecord(requests.windows) && isStringValue(requests.windows.request_id));
  const issuedRoot = path.join(root, custody, current.operation_id);

  const checkIssued = preserve(issuedRoot, [
    'native-pair.json',
    `ci/${linuxId}/request.json`,
    `ci/${requests.windows.request_id}/request.json`,
  ]);

  await interrupted(retire, 'fixture interrupted before target writes');
  const plan = fs.readFileSync(intentPath);
  assert.deepEqual(fs.readFileSync(pendingPath), pendingAfterIssue);
  await assert.rejects(resume(), /requires fresh GitHub observation/);
  const fenceCallsBeforeMismatch = fence.calls.length;
  await assert.rejects(retire(nextSource, '105'), /recorded transition/);
  assert.equal(fence.calls.length, fenceCallsBeforeMismatch);
  assert.deepEqual(fs.readFileSync(intentPath), plan);
  assert.deepEqual(fs.readFileSync(pendingPath), pendingAfterIssue);

  await interrupted(retire, 'fixture interrupted after pointer write', pendingPath);
  const advancedPointer = fs.readFileSync(pendingPath);
  const advanced = releaseState(pendingPath);
  assert.equal(advanced.version, nextVersion);
  assert.notEqual(advanced.operation_id, current.operation_id);
  await assert.rejects(resume(), /requires fresh GitHub observation/);
  fenceHeld = false;
  await assert.rejects(retire(), /workflow must be manually disabled/);
  fenceHeld = true;
  assert.deepEqual(fs.readFileSync(intentPath), plan);
  assert.deepEqual(fs.readFileSync(pendingPath), advancedPointer);
  assert.deepEqual(await retire(), advanced);
  const advancedReceipt = path.join(root, custody, advanced.operation_id, 'preparation.json');
  assert.equal(fs.existsSync(intentPath), false);
  assert.deepEqual(fs.readFileSync(advancedReceipt), plan);
  assert.deepEqual(await retire(), advanced);
  assert.deepEqual(fs.readFileSync(advancedReceipt), plan);
  assert.deepEqual(fs.readFileSync(pendingPath), advancedPointer);

  return { advanced, checkIssued, fence, nextManifest, nextSource, nextVersion, resume };
}

async function correctPair(
  { root, write, git }: Workspace,
  wip: Buffer,
  selected: Awaited<ReturnType<typeof successor>>,
  { proof }: Awaited<ReturnType<typeof inspectPair>>,
  retired: Awaited<ReturnType<typeof retirePair>>,
) {
  const { current, pendingPath } = selected;
  const { advanced, checkIssued, fence, nextManifest, nextSource, nextVersion, resume } = retired;
  write(manifestFile, nextManifest);
  write('packages/agent/patch.txt', 'same-version correction after retirement\n');
  git('add', '--', manifestFile, 'packages/agent/patch.txt');
  const corrected = git('commit-tree', git('write-tree'), '-p', nextSource, '-m', 'same-version correction');
  git('reset', '-q', '--', manifestFile, 'packages/agent/patch.txt');
  write(manifestFile, wip);
  const providerCallsBeforeCorrection = fence.calls.length;
  const correct = () => releaseMain(['--prepare-independent-successor', advanced.operation_id, corrected], root);

  await interrupted(correct, 'fixture interrupted a correction');
  await resume();
  const correctedPending = releaseState(pendingPath);
  assert.equal(correctedPending.version, nextVersion);
  assert.equal(fence.calls.length, providerCallsBeforeCorrection);
  const retirementWitness = readReleasePreparation(root, correctedPending)?.disposition;
  assert.ok(isRecord(retirementWitness));
  assert.deepEqual(retirementWitness.retired_native_pair, {
    operation_id: current.operation_id,
    version: current.version,
    pair_digest: proof.pair_digest,
    ruleset_id: 104,
  });

  checkIssued();
}

export async function preparation() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vida-committed-publication-'));
  const oldToken = process.env.GH_TOKEN;
  let fetchSpy: { mockRestore(): void } | undefined;

  try {
    const context = workspace(root);
    const prior = await published(context);
    const { api, fetcher } = context;
    const { wip, predecessorJournal, oldJournal, beforeRemote } = prior;
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(Object.assign(fetcher, { preconnect: () => undefined }));
    process.env.GH_TOKEN = 'fixture-read-token';

    const selected = await successor(context, prior);
    const inspection = await inspectPair(context, selected);
    const retired = await retirePair(context, prior, selected, inspection);
    await correctPair(context, wip, selected, inspection, retired);
    selected.checkSuccessor();
    assert.deepEqual(fs.readFileSync(path.join(root, manifestFile)), wip);
    assert.deepEqual(fs.readFileSync(predecessorJournal), oldJournal);
    assert.deepEqual(api.mutations, beforeRemote);
  } finally {
    fetchSpy?.mockRestore();

    if (oldToken === undefined) delete process.env.GH_TOKEN;
    else process.env.GH_TOKEN = oldToken;
    assert.ok(path.basename(root).startsWith('vida-committed-publication-'));
    fs.rmSync(root, { recursive: true, force: true });
  }
}
