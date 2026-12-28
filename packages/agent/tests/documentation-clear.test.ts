import { documentationEventFor } from './helpers/documentation-event.ts';
import { fixtureSha256 as sha } from './helpers/fixture-sha256.ts';
import { withRetainedRoot } from './helpers/retained-root.ts';
import { expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { z } from 'zod';
import { isUnknownSynchronousChild } from './helpers/synchronous-child-outcome.ts';
import { isPlainRecord } from '../src/contracts/canonical-json-core.ts';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { expectAsyncReturned, expectRejection, rejectionReason } from './helpers/expect-rejection.ts';
import { runDocumentationClear } from '../bin/documentation-clear.ts';
import { cliMetadataResult } from '../bin/cli-metadata.ts';

type Mode = 'baseline' | 'closeout' | 'verify';

const packageRoot = path.resolve(import.meta.dirname, '..');
// Development CLI checks execute package Source; spawned children do not prove native formation or coverage.

const bundle = process.env.VIDA_CLEAR_BUNDLE ?? packageRoot;

if (!path.isAbsolute(bundle)) throw new Error('VIDA_CLEAR_BUNDLE must name an absolute CLI package root');

const unknownFixtureRoots = new Set<string>();

async function withFixture(root: string, check: (root: string) => void | Promise<void>, retainFailed = false) {
  let passed = false;

  try {
    await check(root);
    passed = true;
  } finally {
    if (unknownFixtureRoots.has(root)) console.error(`Preserved UNKNOWN CLEAR fixture at ${root}`);
    else if (!passed && retainFailed) console.error(`Retained failed CLEAR fixture: ${root}`);
    else rmSync(root, { recursive: true, force: true });
  }
}

const write = (root: string, relative: string, content: string): void => {
  const file = path.join(root, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
};

const cliArgs = (root: string, mode: Mode | 'invalid', id = 'doc-clear-test') =>
  Object.entries({
    mode,
    'project-root': root,
    repository: 'creatio-sample-repository',
    project: 'refactoring',
    'work-id': id,
    'source-revision': 'revision-one',
  }).flatMap(([key, value]) => ['--' + key, value]);

const run = (root: string, mode: Mode | 'invalid' | 'help') => {
  const args = mode === 'help' ? ['--help'] : cliArgs(root, mode);

  const result = spawnSync(process.execPath, [path.join(bundle, 'bin/documentation-clear.ts'), ...args], {
    cwd: bundle,
    encoding: 'utf8',
    timeout: 30_000,
  });

  if (isUnknownSynchronousChild(result)) {
    unknownFixtureRoots.add(root);
    throw new Error(
      `UNKNOWN CLEAR child: pid=${result.pid} status=${result.status} signal=${result.signal} error=${String(result.error)}; retained fixture=${root}`,
      { cause: result.error },
    );
  }

  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
};

const clearResultSchema = z.object({
  status: z.string(),
  path: z.string(),
  sha256: z.string(),
  checkpoint_digest: z.string(),
});

const baselineCheckpointSchema = z.object({
  status: z.string(),
  documents: z.array(z.object({ path: z.string() })),
});

const successful = (result: ReturnType<typeof run>) => {
  expect(result.status, result.stderr).toBe(0);

  return clearResultSchema.parse(JSON.parse(result.stdout));
};

const readCheckpoint = (bytes: string) => {
  const checkpoint: unknown = JSON.parse(bytes);

  if (!isPlainRecord(checkpoint)) throw new Error('Expected persisted documentation CLEAR checkpoint object.');

  return checkpoint;
};

const initializeFixture = (root: string, { localSchemas = true }: { localSchemas?: boolean } = {}): void => {
  mkdirSync(path.join(root, '.git'));

  for (const [destination, template] of [
    ['AGENTS.md', 'AGENTS.template.md'],
    ['AGENT.sidecar.md', 'AGENT.sidecar.template.md'],
    ['agent-runtime.config.v1.yaml', 'agent-runtime.config.template.v1.yaml'],
  ] as const)
    write(
      root,
      destination,
      readFileSync(path.join(packageRoot, 'templates', template), 'utf8')
        .replaceAll('{{REPOSITORY}}', 'creatio-sample-repository')
        .replaceAll('{{REPOSITORY_PREFIX}}', 'CREATIOSAMPLEREPOSITORY')
        .replaceAll('{{PROJECTS}}', 'refactoring')
        .replaceAll('{{PROJECT}}', 'refactoring')
        .replaceAll('{{PRODUCT_PREFIX}}', 'REFACTORING')
        .replaceAll('{{BUNDLE}}', 'vida-agent'),
    );

  if (localSchemas) {
    mkdirSync(path.join(root, 'vida-agent/schemas'), { recursive: true });

    for (const name of ['documentation-policy', 'documentation-change-event'])
      cpSync(
        path.join(packageRoot, `schemas/${name}.v1.schema.json`),
        path.join(root, `vida-agent/schemas/${name}.v1.schema.json`),
      );

    write(root, 'vida-agent/TESTING.md', 'fixture testing\n');
  }
};

const docs = 'docs/agent-instructions';
const current = docs + '/current.md';
const mapPath = docs + '/index.md';
const logPath = docs + '/agent-instructions.changelog.jsonl';
const baselinePath = '.agent/work/doc-clear-test/documentation-baseline-0001.v1.json';
const closeoutPath = '.agent/work/doc-clear-test/documentation-closeout-0001.v1.json';
const jsonLine = <T>(value: T) => JSON.stringify(value) + '\n';

function policyFor(root: string, id: string, log: 'none' | 'required' | 'excluded' = 'none') {
  const excluded = ['.agent', '.planning'];

  if (log === 'excluded') excluded.push(logPath);

  const policy = {
    schema: 'DocumentationPolicy/v1',
    policy_id: id,
    project_id: 'refactoring',
    source_path: docs + '/documentation-policy.v1.json',
    owner: 'project:refactoring',
    required: true,
    canonical_roots: [docs],
    map_paths: [mapPath],
    excluded_roots: excluded,
    changelog_required: log !== 'none',
    changelog_path: log === 'none' ? null : logPath,
    relations: ['owns'],
    updated_at: new Date().toISOString(),
  };

  write(root, policy.source_path, jsonLine(policy));

  return policy;
}

function scope(root: string, file = current, work_id = 'doc-clear-test') {
  write(
    root,
    '.agent/work/' + work_id + '/scope.json',
    jsonLine({
      schema: 'ImplementationScope/v1',
      work_id,
      source_revision: 'revision-one',
      allowed_paths: [file],
    }),
  );
}

function writeDocument(root: string, id: string, body = 'Current document\n', work = 'doc-clear-test') {
  initializeFixture(root);
  policyFor(root, id);
  write(root, mapPath, 'Current documentation map\n');
  write(root, current, body);
  scope(root, current, work);
}

const event = documentationEventFor({ work_id: 'doc-clear-test', source_revision: 'revision-one' }, 'test');

async function denied(root: string, mode: Mode, reason?: string, external = false) {
  if (external || process.env.VIDA_CLEAR_BUNDLE) {
    const result = run(root, mode);
    expect(result.status).toBe(1);

    if (reason) expect(result.stderr).toContain(reason);

    return result.stderr.trim();
  }

  const error = await rejectionReason(runDocumentationClear(cliArgs(root, mode)));

  if (!(error instanceof Error)) throw error;

  if (reason) expect(error.message).toContain(reason);

  return error.message;
}

async function command(root: string, mode: Mode) {
  if (process.env.VIDA_CLEAR_BUNDLE) return successful(run(root, mode));

  return clearResultSchema.parse(await runDocumentationClear(cliArgs(root, mode)));
}

async function persisted(root: string, mode: 'baseline' | 'closeout', external = false) {
  const child = external ? run(root, mode) : undefined;
  const result = child ? successful(child) : await command(root, mode);
  expect(result.path).toBe(mode === 'baseline' ? baselinePath : closeoutPath);
  const absolute = path.join(root, result.path);
  const bytes = readFileSync(absolute);
  expect(result.sha256).toBe(sha(bytes.toString('utf8')));
  const record = readCheckpoint(bytes.toString('utf8'));
  expect(record.digest).toBe(result.checkpoint_digest);

  return { absolute, bytes, record, result, stderr: child?.stderr };
}

test('public CLEAR baseline and invalid mode preserve CLI output', async () => {
  const runId = process.env.VIDA_BUN_COVERAGE_RUN_ID;

  if (runId && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(runId))
    throw new Error('Coverage run ID is invalid.');

  const root = runId
    ? path.join(tmpdir(), 'vida-clear-coverage-' + runId)
    : mkdtempSync(path.join(tmpdir(), 'vida-clear-native-'));

  if (runId) mkdirSync(root, { mode: 0o700 });

  await withFixture(
    root,
    async () => {
      writeDocument(root, 'clear-native');
      const { result, stderr } = await persisted(root, 'baseline', true);
      expect(stderr).toBe('');
      expect(result.status).toBe('pass');

      const help = run(root, 'help');
      expect(help.status).toBe(0);
      expect(help.stderr).toBe('');
      expect(JSON.parse(help.stdout)).toEqual(cliMetadataResult(['documentation-clear', '--help'], {}));
      const invalid = run(root, 'invalid');
      expect(invalid.status).toBe(1);
      expect(invalid.stdout).toBe('');
      expect(invalid.stderr).toBe('documentation CLEAR mode invalid\n');
    },
    true,
  );
}, 60_000);

test('public CLEAR uses package policy schema without local assets and rejects consumer schema overrides', async () => {
  await withFixture(mkdtempSync(path.join(tmpdir(), 'vida-clear-package-schema-')), async (root) => {
    initializeFixture(root, { localSchemas: false });
    expect(existsSync(path.join(root, 'vida-agent'))).toBe(false);

    const policy = policyFor(root, 'clear-package-schema');
    write(root, mapPath, 'Current map\n');
    write(root, current, 'Current policy-governed document\n');
    scope(root);
    const accepted = run(root, 'baseline');
    expect(accepted.status, accepted.stderr).toBe(0);
    expect(existsSync(path.join(root, 'vida-agent'))).toBe(false);
    const invalidPolicy = { ...policy, unexpected_contract_override: true };
    write(root, policy.source_path, jsonLine(invalidPolicy));
    await denied(root, 'baseline', 'documentation policy schema invalid', true);
    write(root, 'vida-agent/schemas/documentation-policy.v1.schema.json', '{}\n');
    await denied(root, 'baseline', 'documentation policy schema invalid', true);
    write(root, policy.source_path, jsonLine(policy));
    write(root, 'vida-agent/schemas/documentation-policy.v1.schema.json', 'false\n');
    const denialShadow = run(root, 'baseline');
    expect(denialShadow.status, denialShadow.stderr).toBe(0);
  });
}, 60_000);

test('authorized new document passes baseline but closeout requires existence and typed init lineage', async () => {
  await withFixture(mkdtempSync(path.join(tmpdir(), 'vida-clear-create-')), async (root) => {
    initializeFixture(root);
    const governed = 'docs/agent-instructions/new.md';

    policyFor(root, 'clear-creation', 'required');
    write(root, mapPath, 'Current documentation map\n');
    write(root, logPath, '');
    scope(root, governed);
    const baselineCheckpoint = baselineCheckpointSchema.parse((await persisted(root, 'baseline')).record);

    expect(baselineCheckpoint.status).toBe('pass');
    expect(baselineCheckpoint.documents.some((document) => document.path === governed)).toBe(false);
    await denied(root, 'closeout', 'GAP-DOCUMENTATION-SCOPE-001');
    const body = 'Authorized new document\n';
    write(root, governed, body);
    await denied(root, 'closeout', 'GAP-DOCUMENTATION-CHANGELOG-001');
    write(root, logPath, jsonLine(event('init-1', 'init', governed, '', body)));
    await command(root, 'closeout');
    expect((await command(root, 'verify')).status).toBe('verified');
  });
}, 60_000);

test('public documentation CLEAR command binds baseline and closeout to current project files', async () => {
  await withFixture(
    mkdtempSync(path.join(tmpdir(), 'vida-clear-public-')),
    async (root) => {
      initializeFixture(root);
      write(root, 'docs/creatio/map.md', 'map\n');
      write(root, 'docs/agent-instructions/index.md', '[Change lineage](agent-instructions.changelog.jsonl)\n');
      write(root, 'docs/agent-instructions/current.md', 'current\n');

      const policy = policyFor(root, 'clear-fixture', 'excluded');
      await denied(root, 'baseline');
      write(root, logPath, '');
      scope(root);
      await denied(root, 'verify');
      await denied(root, 'closeout');
      write(root, policy.source_path, jsonLine({ ...policy, project_id: 'foreign-project' }));
      await denied(root, 'baseline');
      write(root, policy.source_path, jsonLine(policy));

      const {
        absolute: baselineFile,
        bytes: baselineBytes,
        record: baselineRecord,
      } = await persisted(root, 'baseline');

      for (const [key, foreign] of [
        ['repository_id', 'foreign-repository'],
        ['project_id', 'foreign-project'],
        ['policy_id', 'foreign-policy'],
      ] as const) {
        const { digest: _digest, ...baselineBody } = baselineRecord;
        const forgedBody = { ...baselineBody, [key]: foreign };
        writeFileSync(
          baselineFile,
          JSON.stringify({ ...forgedBody, digest: canonicalJsonDigest(forgedBody) }, null, 2) + '\n',
        );
        await denied(root, 'closeout', 'GAP-DOCUMENTATION-BASELINE-STALE-001');
        expect(existsSync(path.join(root, closeoutPath))).toBe(false);
        writeFileSync(baselineFile, baselineBytes);
      }

      const { result: closeout, bytes: closeoutBytes } = await persisted(root, 'closeout', true);
      const verified = successful(run(root, 'verify'));
      expect(verified.status).toBe('verified');
      expect(verified.path).toBe(closeout.path);
      expect(verified.sha256).toBe(closeout.sha256);
      const configPath = path.join(root, 'agent-runtime.config.v1.yaml');
      const originalConfig = readFileSync(configPath, 'utf8');
      writeFileSync(
        configPath,
        originalConfig.replace(
          'documentation_policy_path: docs/agent-instructions/documentation-policy.v1.json',
          'documentation_policy_path: docs/agent-instructions/missing-policy.v1.json',
        ),
      );
      await denied(root, 'verify');
      writeFileSync(configPath, originalConfig);
      write(root, 'docs/agent-instructions/current.md', 'changed\n');
      expect(await denied(root, 'verify')).toBe('documentation CLEAR inventory_digest is stale');
      expect(readFileSync(path.join(root, closeoutPath))).toEqual(closeoutBytes);
      write(root, 'docs/agent-instructions/current.md', 'current\n');
      const persistedCloseoutPath = path.join(root, closeout.path);
      const tampered = readCheckpoint(readFileSync(persistedCloseoutPath, 'utf8'));
      tampered.status = 'blocked';
      writeFileSync(persistedCloseoutPath, JSON.stringify(tampered) + '\n');
      expect(await denied(root, 'verify')).toBe('documentation CLEAR checkpoint digest invalid');
    },
    true,
  );
}, 60_000);

test('deletion requires a typed event and removal of stale map links, then a new cycle verifies', async () => {
  await withFixture(mkdtempSync(path.join(tmpdir(), 'vida-clear-delete-')), async (root) => {
    initializeFixture(root);
    const governed = 'docs/agent-instructions/nested/current.md';
    const beforeBody = 'current\n';
    const beforeMap = '[current](nested/current.md)\n';
    write(root, 'docs/creatio/map.md', 'map\n');
    write(root, mapPath, beforeMap);
    write(root, governed, beforeBody);

    policyFor(root, 'clear-deletion', 'required');
    write(root, logPath, '');
    scope(root, mapPath);
    expect((await command(root, 'baseline')).status).toBe('pass');
    const first = await command(root, 'closeout');
    expect((await command(root, 'baseline')).status).toBe('pass');
    rmSync(path.join(root, governed));
    await denied(root, 'closeout');
    const timestamp = new Date().toISOString();
    const deletion = jsonLine(event('delete-1', 'delete', governed, beforeBody, '', timestamp));
    write(root, logPath, deletion);
    await denied(root, 'closeout');
    const afterMap = 'Current document removed.\n';
    write(root, mapPath, afterMap);

    const mapEvent = jsonLine(event('map-1', 'finalize', mapPath, beforeMap, afterMap, timestamp));
    write(root, logPath, deletion + mapEvent);
    const second = await command(root, 'closeout');
    expect(second.path).toContain('documentation-closeout-0002.v1.json');
    expect((await command(root, 'verify')).status).toBe('verified');
    expect(readFileSync(path.join(root, first.path), 'utf8')).toContain(
      'documentation-clear-doc-clear-test-closeout-0001',
    );
  });
}, 60_000);

test('closeout rejects an otherwise current baseline whose status is blocked', async () => {
  await withFixture(
    mkdtempSync(path.join(tmpdir(), 'vida-clear-blocked-baseline-')),
    async (root) => {
      writeDocument(root, 'clear-blocked-baseline', 'Current governed document\n');
      const { absolute: baselineFile, bytes: baselineBytes, record } = await persisted(root, 'baseline');
      const { digest: _oldDigest, ...baselineBody } = record;
      const blockedBody = { ...baselineBody, status: 'blocked' };
      const blockedBaseline = { ...blockedBody, digest: canonicalJsonDigest(blockedBody) };

      expect(blockedBaseline).toMatchObject({
        status: 'blocked',
        phase: 'baseline',
        repository_id: 'creatio-sample-repository',
        project_id: 'refactoring',
        work_id: 'doc-clear-test',
        source_revision: 'revision-one',
      });
      writeFileSync(baselineFile, JSON.stringify(blockedBaseline, null, 2) + '\n');
      const blockedBytes = readFileSync(baselineFile);

      expect(await denied(root, 'closeout')).toBe('documentation CLEAR blocked: GAP-DOCUMENTATION-BASELINE-STALE-001');
      expect(readFileSync(baselineFile)).toEqual(blockedBytes);
      expect(existsSync(path.join(root, '.agent/work/doc-clear-test/documentation-closeout-0001.v1.json'))).toBe(false);
      expect(readFileSync(baselineFile)).not.toEqual(baselineBytes);
    },
    true,
  );
}, 60_000);

test('CLEAR command parser rejects malformed invocations and accepts a complete public baseline request', async () => {
  const required = cliArgs(path.join(tmpdir(), 'vida-clear-parser-project'), 'baseline', 'cli-clear');

  const malformedCases: ReadonlyArray<readonly [readonly string[], string]> = [
    [[], 'documentation CLEAR missing --mode'],
    [['--unknown', 'value'], 'documentation CLEAR arguments invalid'],
    [['--mode'], 'documentation CLEAR arguments invalid'],
    [['--mode', 'baseline', '--mode', 'closeout'], 'documentation CLEAR arguments invalid'],
    [required.map((value, index) => (index === 1 ? 'unknown' : value)), 'documentation CLEAR mode invalid'],
    [required.map((value, index) => (index === 3 ? 'relative' : value)), 'documentation project root must be absolute'],
    [required.map((value, index) => (index === 9 ? '../bad' : value)), 'documentation work id invalid'],
    [required.slice(0, -2), 'documentation CLEAR missing --source-revision'],
    [required.map((value, index) => (index === 9 ? 'a'.repeat(129) : value)), 'documentation work id invalid'],
  ];

  for (const [args, message] of malformedCases) await expectRejection(runDocumentationClear(args), message);

  await withRetainedRoot('vida-clear-cli-direct-', 'Retained failed direct CLEAR command fixture: ', async (root) => {
    writeDocument(root, 'cli-direct', 'Current document\n', 'cli-clear');
    const args = cliArgs(root, 'baseline', 'cli-clear');
    const result = await expectAsyncReturned(() => runDocumentationClear(args));
    expect(result).toMatchObject({
      status: 'pass',
      path: '.agent/work/cli-clear/documentation-baseline-0001.v1.json',
    });
    expect(existsSync(path.join(root, '.agent/work/cli-clear/documentation-baseline-0001.v1.json'))).toBe(true);
  });
});

test('CLEAR rejects copied cycles and matches work IDs literally', async () => {
  const { withClear, baselinePath: clearBaseline } = await import('./helpers/documentation-clear-fixture.ts');

  const clear = await import('../src/documentation/clear.ts');

  await withClear(async (f) => {
    const { result, reference } = await f.closed();
    const baseline = clearBaseline.replace('0001', '0002');
    const closeout = result.path.replace('0001', '0002');
    const original = f.checkpoint(clearBaseline);
    const input = { ...f.input, baseline: original, baseline_path: baseline, phase: 'closeout' as const };
    expect(() => clear.produceDocumentationClearCheckpoint(input)).toThrow(/cycle invalid/);
    f.write(baseline, f.read(clearBaseline));
    await Promise.resolve(expect(f.operation('closeout')).rejects.toThrow(/cycle invalid/));
    expect(f.exists(closeout)).toBe(false);
    f.write(closeout, f.read(result.path));
    await Promise.resolve(expect(f.operation('verify')).rejects.toThrow(/cycle invalid/));
    const alias = { ...reference, work_id: 'clear.zombies' };
    expect(() => clear.verifyDocumentationClearReference(alias)).toThrow(/reference path invalid/);
  });
});
