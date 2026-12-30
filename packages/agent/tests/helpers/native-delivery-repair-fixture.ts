import { releaseSourceBinding } from '../../bin/local-release-artifacts.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import { releaseJSON as json } from '../../src/config/local-release-artifacts-boundary.ts';
import {
  inspectNativeDeliveryEvidenceRepair,
  planNativeDeliveryEvidenceRepair,
  applyNativeDeliveryEvidenceRepair,
} from '../../bin/repair-native-delivery-evidence.ts';
import {
  recordLocalAssurance,
  recordLocalTestEvidence,
  writeLocalSourceSeal,
  testInputBinding,
} from '../../../../tooling/agent/release-assurance.ts';

function treeSnapshot(directory: string) {
  const files: Array<[string, string]> = [];
  const directories: string[] = [];

  const visit = (current: string, relative = ''): void => {
    directories.push(relative);

    for (const entry of readdirSync(current, { withFileTypes: true }).sort((left, right) =>
      left.name.localeCompare(right.name),
    )) {
      const child = relative ? relative + '/' + entry.name : entry.name;

      if (entry.isDirectory()) visit(path.join(current, entry.name), child);
      else if (!/^worker\.sqlite(?:-wal|-shm|-journal)?$/.test(entry.name))
        files.push([child, readFileSync(path.join(current, entry.name)).toString('base64')]);
    }
  };

  visit(directory);

  return { files, directories };
}

export const sha = (bytes: string | Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const roots: string[] = [];
export const op = 'native-repair-fixture';
export const base = '.agent/work/agent-local-release/' + op;
const packageRoot = path.resolve(import.meta.dirname, '../..');

export const write = (root: string, relative: string, value: string | Uint8Array): void => {
  const file = path.join(root, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, value);
};

export const save = (root: string, relative: string, value: z.infer<typeof record>): void =>
  write(root, relative, json(value));

const record = z.looseObject({});
export const parseRecord = (value: string | Buffer) => record.parse(JSON.parse(value.toString()));
export const stringField = (row: z.infer<typeof record>, field: string) => z.string().parse(row[field]);

const closure = z.object({
  files: z.array(z.looseObject({ path: z.string(), exists: z.boolean(), sha256: z.string().nullable() })),
  directories: z.array(z.looseObject({ path: z.string(), members: z.array(z.string()) })),
});

export const repairRoot = base + '/native-delivery-evidence';
export const input = (root: string) => ({ root, operation: op });

export const plan = (root: string) =>
  planNativeDeliveryEvidenceRepair({ ...input(root), actor: 'synthetic repair operator' });

export async function inspectRepair(root: string) {
  const result = await inspectNativeDeliveryEvidenceRepair(input(root));
  const status = z.string().parse(result.status);

  return { status, blockers: status === 'blocked' ? z.array(z.string()).parse(result.blockers) : [] };
}

export const apply = (root: string) => applyNativeDeliveryEvidenceRepair(input(root));
export const present = (root: string, file = repairRoot) => existsSync(path.join(root, file));
export const read = (root: string, file: string) => readFileSync(path.join(root, file));
export const load = (root: string, file: string) => parseRecord(read(root, file));

export async function blocked(root: string) {
  const result = await inspectRepair(root);
  assert.equal(result.status, 'blocked');

  return z.string().parse(result.blockers[0]);
}

export async function denied(root: string, reason: RegExp) {
  const first = await blocked(root);
  assert.match(first, reason);
  assert.equal(present(root), false);
  await Promise.resolve(assert.rejects(() => plan(root), reason));
  assert.equal(present(root), false);

  return first;
}

export async function freeze(root: string) {
  assert.equal((await inspectRepair(root)).status, 'stale_qualification_repairable');
  assert.equal((await plan(root)).status, 'planned');

  return closure.parse(load(root, repairRoot + '/plan.json').closure);
}

export function overflow(root: string, relative: string) {
  const folder = path.join(root, relative);
  mkdirSync(folder, { recursive: true });

  for (let i = 0; i < 8192; i++) writeFileSync(path.join(folder, String(i).padStart(5, '0')), '');
}

export function linkOutside(root: string, relative: string) {
  const outside = mkdtempSync(path.join(tmpdir(), 'native-repair-linked-'));
  roots.push(outside);
  symlinkSync(outside, path.join(root, relative), process.platform === 'win32' ? 'junction' : 'dir');
}

export function cleanup() {
  for (const root of roots.splice(0)) if (existsSync(root)) rmSync(root, { recursive: true, force: true });
}

export function fixture({
  tests = true,
  assurance = true,
  receiptRoot = '.agent/release-assurance',
}: {
  tests?: boolean;
  assurance?: boolean;
  receiptRoot?: string;
} = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'native-delivery-repair-'));
  roots.push(root);

  const sourceFiles = {
    'package.json': JSON.stringify({ name: 'fixture-root', version: '1.0.0' }) + '\n',
    'AGENT.sidecar.md': '# Fixture source\n',
    'agent-runtime.config.v1.yaml': 'version: 1\n',
    'tooling/agent/release-local.ts': 'export const fixture = true;\n',
    'tooling/agent/release-assurance.ts': 'export const fixture = true;\n',
    'tooling/agent/release-ci-evidence.ts': 'export const fixture = true;\n',
    'tooling/agent/native-ci-delivery.ts': 'export const fixture = true;\n',
    'tooling/agent/controllers/forward-review-proof.ts': 'export const fixture = true;\n',
    'packages/agent/package.json': JSON.stringify({ name: 'vida-agent', version: '0.1.2', private: true }) + '\n',
    'packages/codex/fixture.ts': 'export const fixture = true;\n',
    'tests/agent/fixture.ts': 'export const fixture = true;\n',
    '.githooks/fixture.ts': 'export const fixture = true;\n',
    '.github/workflows/agent-native-delivery.yml': 'name: Synthetic repair fixture\n',
  };

  for (const [file, contents] of Object.entries(sourceFiles)) write(root, file, contents);
  const archive = Buffer.from('synthetic original release archive');

  const metadata = [
    {
      name: 'vida-agent',
      version: '0.1.2',
      filename: 'vida-agent-0.1.2.tgz',
      integrity: 'sha512-' + createHash('sha512').update(archive).digest('base64'),
      files: [{ path: 'package/package.json', size: Buffer.byteLength(sourceFiles['packages/agent/package.json']) }],
    },
  ];

  write(root, '.tmp/releases/' + op + '/vida-agent-0.1.2.tgz', archive);
  const oldEntries = [{ path: 'AGENT.sidecar.md', sha256: sha('prior-source') }];
  const oldBinding = sha(JSON.stringify(oldEntries));

  const release = {
    schema: 'VidaLocalReleaseState/v1',
    operation_id: op,
    version: '0.1.2',
    status: 'awaiting_assurance',
    pid: 42,
    elapsed_ms: 1,
    source_binding: oldBinding,
    pack_metadata: metadata,
    tarball_sha256: sha(archive),
  };

  save(root, '.agent/work/agent-local-release/pending.json', release);
  save(root, base + '/release.json', release);
  const fingerprint = sha(JSON.stringify([oldBinding, sha(archive)]));
  save(root, base + '/source-seal.json', {
    operation_id: op,
    version: '0.1.2',
    source_binding: oldBinding,
    entries: oldEntries,
    tarball_sha256: sha(archive),
    sealed_fingerprint: fingerprint,
  });
  const laneLogs = [];

  for (const lane of ['retained-behavior', 'static', 'release-local']) {
    const logPath = base + '/logs/' + lane + '.json';

    const bytes = json({
      exit_code: 0,
      command: 'bun test fixture',
      started_at: '2026-10-06T00:00:00Z',
      completed_at: '2026-10-06T00:00:01Z',
    });

    write(root, logPath, bytes);
    const inputs = ['AGENT.sidecar.md'];
    laneLogs.push({
      lane,
      path: logPath,
      inputs,
      input_binding: testInputBinding(root, inputs),
      sha256: sha(readFileSync(path.join(root, logPath))),
    });
  }

  if (tests)
    save(root, base + '/tests.json', {
      schema: 'VidaLocalReleaseTests/v1',
      operation_id: op,
      version: '0.1.2',
      tests: laneLogs,
    });
  const reviews = [];
  const kinds = ['assurance', 'correctness', 'security'];

  for (const kind of kinds) {
    const receiptPath = `${receiptRoot}/${op}/reviews/${kind}.json`;
    const reversePath = `${receiptRoot}/${op}/reverse/${kind}.json`;

    const review = {
      schema: 'VidaForwardReviewReceipt/v1',
      operation_id: op,
      kind,
      actor: 'reviewer-' + kind,
      history_id: 'history-' + kind,
      native_tool_ref: 'tool-' + kind,
      sealed_fingerprint: fingerprint,
      fresh_blind: true,
      verdict: 'pass',
      scope_reviewed: 'complete',
    };

    const reviewBytes = json(review);

    const reverse = {
      schema: 'VidaForwardReverseValidation/v1',
      operation_id: op,
      kind,
      actor: review.actor,
      history_id: review.history_id,
      sealed_fingerprint: fingerprint,
      review_sha256: sha(reviewBytes),
      result: 'pass',
    };

    const reverseBytes = json(reverse);
    write(root, receiptPath, reviewBytes);
    write(root, reversePath, reverseBytes);
    reviews.push({
      kind,
      path: receiptPath,
      sha256: sha(reviewBytes),
      reverse_path: reversePath,
      reverse_sha256: sha(reverseBytes),
      status: 'passed' as const,
    });
  }

  const scopePath = '.agent/work/native-repair-fixture/scope.json';
  const clearPath = '.agent/work/native-repair-fixture/documentation-clear-native-repair-fixture-closeout-0001.json';
  save(root, scopePath, {
    schema: 'ImplementationScope/v1',
    work_id: 'native-repair-fixture',
    attribution: { pointer: 'synthetic fixture' },
    allowed_paths: ['packages/agent/docs/system-specification.md'],
    clear_path: clearPath,
  });
  save(root, clearPath, {
    schema: 'DocumentationClearCheckpoint/v1',
    work_id: 'native-repair-fixture',
    status: 'pass',
    documents: [
      { path: 'packages/agent/docs/system-specification.md', sha256: sha('synthetic approved documentation') },
    ],
  });

  if (assurance)
    save(root, base + '/assurance.json', {
      schema: 'VidaLocalReleaseAssurance/v1',
      operation_id: op,
      sealed_fingerprint: fingerprint,
      scope_path: scopePath,
      clear_work_id: 'native-repair-fixture',
      repository_id: 'vida-agent',
      project_id: 'agent',
      reviews,
    });
  const protectedFiles = [scopePath, clearPath, ...reviews.flatMap(({ path, reverse_path }) => [path, reverse_path])];

  return {
    root,
    fingerprint,
    releaseBytes: readFileSync(path.join(root, base + '/release.json')),
    pendingBytes: readFileSync(path.join(root, '.agent/work/agent-local-release/pending.json')),
    archiveBytes: archive,
    laneLogs,
    reviews,
    protectedBytes: new Map(protectedFiles.map((file) => [file, readFileSync(path.join(root, file))])),
    protectedDirectories: [
      '.agent/work/native-repair-fixture',
      receiptRoot + '/' + op + '/reviews',
      receiptRoot + '/' + op + '/reverse',
    ].map((directory) => [directory, readdirSync(path.join(root, directory)).sort()] as const),
  };
}

type RepairFixture = ReturnType<typeof fixture>;

export function checkProtected(f: RepairFixture) {
  assert.deepEqual(read(f.root, base + '/release.json'), f.releaseBytes);
  assert.deepEqual(read(f.root, '.agent/work/agent-local-release/pending.json'), f.pendingBytes);
  assert.deepEqual(read(f.root, '.tmp/releases/' + op + '/vida-agent-0.1.2.tgz'), f.archiveBytes);

  for (const [file, bytes] of f.protectedBytes) assert.deepEqual(read(f.root, file), bytes);

  for (const [directory, members] of f.protectedDirectories)
    assert.deepEqual(readdirSync(path.join(f.root, directory)).sort(), members);
}

type StandaloneInput = { path: string; bytes: number; sha256?: string; extra?: boolean };

export function addOperationInputReference(f: RepairFixture, reference: string | StandaloneInput) {
  const file = base + '/tests.json';
  const tests = load(f.root, file);
  const rows = z.array(record).parse(tests.tests);
  const first = record.parse(rows[0]);
  first.inputs = [...z.array(z.unknown()).parse(first.inputs), reference];
  save(f.root, file, { ...tests, tests: [first, ...rows.slice(1)] });
}

export const sourceBytes = Buffer.from('export const input = true;\n');

export function addStandaloneManifest(f: RepairFixture, entry?: StandaloneInput) {
  const sourceInput = 'packages/agent/tooling/native-input.mjs';
  write(f.root, sourceInput, sourceBytes);

  const manifest = {
    schema: 'VidaStandaloneBuild/v1',
    version: '0.1.2',
    pin: '1.4.2',
    target: 'bun-windows-x64',
    asset: { file: 'vida-agent-bun-windows-x64.exe', bytes: 1, sha256: 'a'.repeat(64) },
  };

  save(f.root, base + '/native-manifest.json', entry ? { ...manifest, inputs: [entry] } : manifest);

  return sourceInput;
}

export function resumeInFreshProcess(root: string) {
  return spawnSync(
    process.execPath,
    [
      path.join(packageRoot, 'bin/reconcile-artifacts.ts'),
      '--kind',
      'native-delivery-evidence',
      '--mode',
      'resume',
      '--project-root',
      root,
      '--operation',
      op,
    ],
    { cwd: packageRoot, encoding: 'utf8', windowsHide: true, timeout: 4_000 },
  );
}

export function retainRoot(root: string, label: string): void {
  const index = roots.indexOf(root);

  if (index >= 0) roots.splice(index, 1);
  console.error(`${label}; retained root: ${root}`);
}

export async function verifyPendingReplacement() {
  const changed = fixture();
  await plan(changed.root);
  const target = base + '/tests.json';
  const replacement = json({ status: 'replacement' });
  await assert.rejects(
    applyNativeDeliveryEvidenceRepair(input(changed.root), {
      onPhase(phase) {
        if (phase === 'tests_pending') write(changed.root, target, replacement);
      },
    }),
    /evidence changed before removal/,
  );
  assert.equal(load(changed.root, target).status, 'replacement');
  assert.equal(load(changed.root, repairRoot + '/state.json').phase, 'tests_pending');
  await assert.rejects(apply(changed.root), /in-progress evidence/);
  assert.equal(load(changed.root, target).status, 'replacement');
}

export async function interrupt(root: string, stoppedAt: string) {
  await plan(root);
  await Promise.resolve(
    assert.rejects(
      () =>
        applyNativeDeliveryEvidenceRepair(input(root), {
          onPhase(phase) {
            if (phase === stoppedAt) throw new Error('lost acknowledgement');
          },
        }),
      /lost acknowledgement/,
    ),
  );
}

export function currentReviews(f: RepairFixture) {
  const currentFingerprint = stringField(load(f.root, base + '/source-seal.json'), 'sealed_fingerprint');

  return f.reviews.map(({ kind, path: reviewPath, reverse_path }) => {
    const review = load(f.root, reviewPath);
    review.sealed_fingerprint = currentFingerprint;
    const reviewBytes = json(review);
    write(f.root, reviewPath, reviewBytes);
    const reverse = load(f.root, reverse_path);
    reverse.sealed_fingerprint = currentFingerprint;
    reverse.review_sha256 = sha(reviewBytes);
    write(f.root, reverse_path, json(reverse));

    return { kind, path: reviewPath, reverse_path };
  });
}

export function writers(root: string) {
  return {
    'test-evidence': () => recordLocalTestEvidence({ ...input(root), tests: [] }),
    'source-seal': () => writeLocalSourceSeal(input(root)),
    assurance: () =>
      recordLocalAssurance({
        ...input(root),
        scope_path: 'x',
        clear_work_id: 'x',
        repository_id: 'vida-agent',
        project_id: 'agent',
        reviews: [],
      }),
  };
}

export async function reset(f: ReturnType<typeof fixture>) {
  assert.equal((await plan(f.root)).status, 'planned');
  assert.equal((await apply(f.root)).status, 'awaiting_new_qualification');
}

export function snapshot(root: string) {
  return {
    phase: stringField(load(root, repairRoot + '/state.json'), 'phase'),
    operation: treeSnapshot(path.join(root, base)),
    pending: read(root, '.agent/work/agent-local-release/pending.json'),
    archive: read(root, '.tmp/releases/' + op + '/vida-agent-0.1.2.tgz'),
  };
}

export function installCurrentSeal(f: RepairFixture) {
  const current = releaseSourceBinding(f.root);
  const release = load(f.root, base + '/release.json');
  release.source_binding = current.source_binding;
  save(f.root, base + '/release.json', release);
  save(f.root, '.agent/work/agent-local-release/pending.json', release);
  const originalSeal = load(f.root, base + '/source-seal.json');
  save(f.root, base + '/source-seal.json', {
    ...originalSeal,
    source_binding: current.source_binding,
    entries: current.entries,
    sealed_fingerprint: sha(JSON.stringify([current.source_binding, stringField(originalSeal, 'tarball_sha256')])),
  });
}
