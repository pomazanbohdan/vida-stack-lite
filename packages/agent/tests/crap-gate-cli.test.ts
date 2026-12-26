import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { runBoundedSubprocess } from './helpers/bounded-subprocess.ts';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const script = path.join(root, 'tooling/crap-gate.ts');

function expectedSourceBinding(file: string) {
  const bytes = readFileSync(path.join(root, file));

  return { path: file, byte_length: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') };
}

function inventory(files: string[]) {
  const result = spawnSync(process.execPath, [script, '--inventory', ...files], {
    cwd: root,
    encoding: 'utf8',
    timeout: 20_000,
    maxBuffer: 1024 * 1024,
    env: { ...process.env, BUN_OPTIONS: '' },
  });

  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  expect(result.status).toBe(0);
  const output: unknown = JSON.parse(result.stdout);
  expect(output).toMatchObject({
    schema: 'MaintainedFunctionInventory/v1',
    mode: 'static-inventory-only',
    qualification: 'not-performed',
    sources: files,
  });
  expect(output).toHaveProperty('files', files.map(expectedSourceBinding));

  return output;
}

test('native CRAP inventory returns static function identities without numeric qualification', () => {
  const file = 'src/contracts/canonical-json-core.ts';
  const output = inventory([file]);
  expect(output).toHaveProperty(
    'functions',
    expect.arrayContaining([
      expect.objectContaining({
        file,
        name: 'fn:canonicalJson',
        complexity: 1,
        identity: `${file}#fn:canonicalJson#0`,
      }),
      expect.objectContaining({
        file,
        name: 'fn:canonicalJsonDigest',
        complexity: 1,
        identity: `${file}#fn:canonicalJsonDigest#0`,
      }),
    ]),
  );
});

test('native CRAP inventory binds each selected source to its own bytes and function rows', () => {
  const files = ['src/contracts/envelopes.ts', 'src/contracts/canonical-json-core.ts'];
  const output = inventory(files);

  for (const file of files)
    expect(output).toHaveProperty('functions', expect.arrayContaining([expect.objectContaining({ file })]));
});

test('native CRAP inventory completes a large JSON response under pipe backpressure', () => {
  const files = [
    'bin/clean-init.ts',
    'bin/consumer-clean-initialization-capture.ts',
    'bin/consumer-clean-initialization-operation.ts',
    'bin/consumer-clean-initialization-v2.ts',
    'src/config/clean-initialization-admission.ts',
    'bin/init-core.ts',
  ];

  const command = process.platform === 'win32' ? process.execPath : '/bin/sh';

  const args =
    process.platform === 'win32'
      ? [script, '--inventory', ...files]
      : [
          '-c',
          '("$@"; printf "\\nwriter-status:%s\\n" "$?" >&2) | (sleep 1; cat)',
          'inventory-reader',
          process.execPath,
          script,
          '--inventory',
          ...files,
        ];

  const result = spawnSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    timeout: 4000,
    maxBuffer: 1024 * 1024,
    env: { ...process.env, BUN_OPTIONS: '' },
  });

  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  expect(result.status).toBe(0);
  expect(result.stderr).toBe(process.platform === 'win32' ? '' : '\nwriter-status:0\n');
  expect(Buffer.byteLength(result.stdout)).toBeGreaterThan(65_536);
  expect(JSON.parse(result.stdout)).toMatchObject({
    schema: 'MaintainedFunctionInventory/v1',
    qualification: 'not-performed',
    sources: files,
    files: files.map(expectedSourceBinding),
  });

  if (process.platform !== 'win32') {
    const closed = spawnSync(
      '/bin/sh',
      [
        '-c',
        '("$@"; printf "\\nwriter-status:%s\\n" "$?" >&2) | head -c 1',
        'inventory-reader',
        process.execPath,
        script,
        '--inventory',
        ...files,
      ],
      { cwd: root, encoding: 'utf8', timeout: 4000, maxBuffer: 1024 * 1024, env: { ...process.env, BUN_OPTIONS: '' } },
    );

    expect(closed.error).toBeUndefined();
    expect(closed.signal).toBeNull();
    expect(closed.stdout).toBe('{');
    expect(closed.stderr).toMatch(/writer-status:[1-9][0-9]*\n$/u);
  }
});

test('native CRAP inventory denies duplicate or foreign sources and unsupported options', () => {
  for (const args of [
    ['--inventory', 'src/contracts/canonical-json-core.ts', 'src/contracts/canonical-json-core.ts'],
    ['--inventory', 'tests/crap-gate-cli.test.ts'],
    ['--relax-budget'],
  ]) {
    const result = spawnSync(process.execPath, [script, ...args], {
      cwd: root,
      encoding: 'utf8',
      timeout: 20_000,
      maxBuffer: 1024 * 1024,
      env: { ...process.env, BUN_OPTIONS: '' },
    });

    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain(
      args[0] === '--inventory'
        ? 'Function inventory requires unique maintained source paths.'
        : 'Unsupported CRAP budget gate arguments.',
    );
  }
});

// Keep the real CLI boundary and bound simultaneous Git readers even under a high runner concurrency.
const slots = Array.from({ length: 4 }, () => Promise.resolve());
const missingReport = path.join(tmpdir(), randomUUID() + '.json');

async function deniedReview(contour: string, reference: string) {
  const ready = slots.shift()!;
  const next = Promise.withResolvers<void>();
  slots.push(next.promise);

  try {
    await ready;

    const result = await runBoundedSubprocess(
      process.execPath,
      [script, '--contour', contour, '--budget-ref', reference],
      {
        cwd: root,
        timeoutMs: 5000,
        stdoutLimitBytes: 1024 * 1024,
        stderrLimitBytes: 1024 * 1024,
        env: { ...process.env, BUN_OPTIONS: '', VIDA_BUN_COVERAGE_REPORT: missingReport },
      },
    );

    expect(result).toMatchObject({
      childError: null,
      signal: null,
      exitCode: 1,
      closeObserved: true,
      timedOut: false,
      stdoutTruncated: false,
      stderrTruncated: false,
    });
    expect(result.stdout.byteLength).toBe(0);

    return result.stderr.toString();
  } finally {
    next.resolve();
  }
}

const reviewed = 'ebf74615669c6ecdc0d754fdc3ad6eaf6e954c56';
const hostReview = '6f687506464048a0360f3fb8932eb7b77c7fc005';
const timingReview = '6e4655b1db2a32d08ae722940ff50b10d9e56ca6';
const facadeReview = '64f18b3148a80644787a1c2b997ad7a1ff6e5d5d';
const lifecycleReview = 'e9629b3c45cde992ef688af33b2538c7e3a67391';
const contractsReview = '386bf6c9b576e8e43c903155513358b403468179';
const dispositionReview = '892523d2a83edc6e21d7a05d6e9cca902aab6f44';
const cacheDispositionReview = '72c6dc3b29f9ad9f3960d82ab89bbb5d846ea2bd';

test.concurrent.each([
  ['main-cedar', '0'.repeat(40), 'pinned published reviewed budget commit'],
  ['main-config', reviewed, 'outside the pinned independent source-lineage review'],
  ['main-host', reviewed, 'outside the pinned independent source-lineage review'],
  ['main-cedar', hostReview, 'outside the pinned independent source-lineage review'],
  ['main-runtime-timing', hostReview, 'outside the pinned independent source-lineage review'],
  ['main-host', timingReview, 'outside the pinned independent source-lineage review'],
  ['bun-runtime-facade', reviewed, 'outside the pinned independent source-lineage review'],
  ['main-host', facadeReview, 'outside the pinned independent source-lineage review'],
  ['bun-lifecycle-state', facadeReview, 'outside the pinned independent source-lineage review'],
  ['main-host', lifecycleReview, 'outside the pinned independent source-lineage review'],
  ['main-host', contractsReview, 'outside the pinned independent source-lineage review'],
  ['main-host', dispositionReview, 'pinned published reviewed budget commit'],
  ['main-host', cacheDispositionReview, 'pinned published reviewed budget commit'],
  ['unknown', reviewed, 'complete declared executable contour'],
  ['main-contracts', contractsReview, 'complete declared executable contour'],
])(
  'scoped CRAP refuses %s with review %s before numerical admission',
  async (contour, reference, message) => {
    expect(await deniedReview(contour!, reference!)).toContain(message!);
  },
  30_000,
);

test.concurrent.each([
  ['main-host', hostReview],
  ['main-runtime-timing', timingReview],
  ['bun-runtime-facade', facadeReview],
  ['bun-lifecycle-state', lifecycleReview],
  ['main-public-ingress', contractsReview],
  ['main-envelopes', contractsReview],
  ['bun-runtime-initialization', dispositionReview],
  ['bun-cli-toolchain', dispositionReview],
  ['bun-cli-toolchain', cacheDispositionReview],
  ['bun-final-assurance', dispositionReview],
])(
  'published %s lineage review still requires genuine focused numerical evidence',
  async (contour, review) => {
    const stderr = await deniedReview(contour!, review!);
    expect(stderr).toContain('ENOENT');
    expect(stderr).toContain(path.basename(missingReport));
    expect(stderr).not.toContain('outside the pinned independent source-lineage review');
  },
  30_000,
);
