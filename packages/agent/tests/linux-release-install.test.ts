import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, readdirSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { isLinuxHost } from '../tooling/admission-gate-fixture.js';

const script = join(import.meta.dir, '../../../install/install.sh');
const manifestName = 'vida-agent-bun-linux-x64.manifest.json';
const executableName = 'vida-agent-bun-linux-x64';
const sumsName = 'SHA256SUMS-linux-x64';
const payload = 'a'.repeat(64);
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

function fixture(version = '1.2.3', failVersion = false, homeName = 'home') {
  const root = mkdtempSync('/tmp/vida-linux-installer-');
  const home = join(root, homeName);
  const output = join(root, 'output');
  const tools = join(root, 'tools');
  const temp = join(root, 'tmp');
  const cache = join(root, 'cache');

  for (const path of [home, output, tools, temp, cache]) mkdirSync(path);
  mkdirSync(join(home, '.vida'));
  writeFileSync(join(home, '.vida', 'state'), 'untouched');
  const binary = join(output, executableName);

  const identity = JSON.stringify({
    schema: 'VidaStandaloneIdentity/v1',
    version,
    pin: '1.3.5',
    target: 'linux-x64',
    payloadId: payload,
    resourceIndexDigest: payload,
  });

  const publicVersion = JSON.stringify({ schema: 'VidaAgentPackage/v1', name: 'vida-agent', version });
  const body = `#!/bin/sh\ncase "$1" in\n--vida-internal-native-identity-v1) printf '%s\\n' '${identity}' ;;\nversion) ${failVersion ? 'exit 1' : `printf '%s\\n' '${publicVersion}'`} ;;\n*) exit 1 ;;\nesac\n`;
  writeFileSync(binary, body);
  chmodSync(binary, 0o755);
  const manifestPath = join(output, manifestName);
  writeFileSync(
    manifestPath,
    JSON.stringify({
      schema: 'VidaStandaloneBuild/v1',
      version,
      target: 'bun-linux-x64',
      asset: { file: executableName, bytes: Buffer.byteLength(body), sha256: digest(body) },
    }),
  );
  const command = join(home, '.local/bin/vida-agent');
  const receipt = join(home, '.local/bin/.vida-agent-installation');

  const env = {
    HOME: home,
    TMPDIR: temp,
    XDG_CACHE_HOME: cache,
    PATH: `${tools}:${process.env.PATH ?? ''}`,
    LANG: 'C',
    FIXTURE: output,
    REQUEST_LOG: join(root, 'requests'),
    TAG: `v${version}`,
    MODE: 'success',
  };

  const raw = (args: string[] = [], extra: Record<string, string> = {}) =>
    spawnSync('bash', [script, ...args], { env: { ...env, ...extra }, encoding: 'utf8', timeout: 30000 });

  function run(args: string[] = [], extra: Record<string, string> = {}) {
    const result = raw(args, extra);
    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();

    return result;
  }

  return { root, home, output, tools, binary, body, manifestPath, command, receipt, env, raw, run };
}

function releaseMock(f: ReturnType<typeof fixture>, mode = 'success', target = f) {
  const manifestHash = digest(readFileSync(f.manifestPath, 'utf8'));
  const binaryHash = digest(readFileSync(f.binary, 'utf8'));
  let sums = `${manifestHash}  ${manifestName}\n${binaryHash}  ${executableName}\n`;

  if (mode === 'trailing') sums += 'unexpected';

  if (mode === 'missing-entry') sums = `${manifestHash}  ${manifestName}\n`;

  if (mode === 'duplicate-entry') sums = `${manifestHash}  ${manifestName}\n${manifestHash}  ${manifestName}\n`;

  if (mode === 'traversal') sums = `${manifestHash}  ../${manifestName}\n${binaryHash}  ${executableName}\n`;

  if (mode === 'checksum-mismatch') sums = `${manifestHash}  ${manifestName}\n${'b'.repeat(64)}  ${executableName}\n`;

  if (mode === 'manifest-mismatch') sums = `${'b'.repeat(64)}  ${manifestName}\n${binaryHash}  ${executableName}\n`;
  writeFileSync(join(f.output, sumsName), sums);
  const curl = join(target.tools, 'curl');
  writeFileSync(
    curl,
    `#!/bin/sh
method=GET
while [ "$#" -gt 0 ]; do
  case "$1" in
    https:*) url=$1 ;;
    -fsSIL) method=HEAD ;;
    --max-time) deadline=$2 ;;
    --speed-time) stall=$2 ;;
    --speed-limit) minimum=$2 ;;
  esac
  shift
done
printf '%s\\n' "$url" >> "$REQUEST_LOG"
case "$MODE" in offline) exit 7 ;; timeout) exit 28 ;; esac
case "$url" in
  */releases/latest)
    case "$MODE" in
      bad-tag) printf '%s' 'https://github.com/pomazanbohdan/vida-stack-lite/releases/tag/../bad' ;;
      untrusted-url) printf '%s' 'https://example.com/releases/tag/v1.2.3' ;;
      tag-version) printf '%s' 'https://github.com/pomazanbohdan/vida-stack-lite/releases/tag/v2.0.0' ;;
      *) printf '%s' "https://github.com/pomazanbohdan/vida-stack-lite/releases/tag/$TAG" ;;
    esac ;;
  */${sumsName})
    [ "$MODE" != missing-sums ] || exit 22
    if [ "$MODE" = oversize-sums ]; then head -c 1048576 /dev/zero; else cat "$FIXTURE/${sumsName}"; fi ;;
  */${manifestName})
    [ "$MODE" != missing-manifest ] || exit 22
    if [ "$MODE" = oversize-manifest ]; then head -c 2097152 /dev/zero; else cat "$FIXTURE/${manifestName}"; fi ;;
  */${executableName})
    [ "$MODE" != missing-binary ] || exit 22
    if [ "$method" = HEAD ]; then
      if [ "$MODE" = drift-installed ]; then printf user-drift > "$TARGET"; fi
      exit 0
    fi
    [ "$MODE" != missing-binary-body ] || exit 22
    if [ "$MODE" = slow-transfer ]; then
      [ "$deadline" = 900 ] && [ "$stall" = 120 ] && [ "$minimum" = 1 ] || exit 28
    fi
    cat "$FIXTURE/${executableName}" ;;
  *) exit 1 ;;
esac
`,
  );
  chmodSync(curl, 0o755);

  return { ...target.env, FIXTURE: f.output, TAG: f.env.TAG, MODE: mode };
}

function staged(f: ReturnType<typeof fixture>) {
  const bin = join(f.home, '.local/bin');
  const entry = readdirSync(bin).find((name) => name.startsWith('.vida-agent-install-'));
  expect(entry).toBeDefined();

  return join(bin, entry!);
}

test('rejects local binaries until the build owner can verify them', () => {
  if (!isLinuxHost()) return;

  const f = fixture();
  expect(f.run(['--binary', f.binary]).status).not.toBe(0);
  expect(readdirSync(f.home)).toEqual(['.vida']);
});

test('freezes the release tag and installs the two checksum-bound assets', () => {
  if (!isLinuxHost()) return;

  const f = fixture('1.2.3', false, 'home\\slash"quote');
  const env = releaseMock(f, 'slow-transfer');
  const result = f.run([], env);
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    schema: 'VidaNativeInstallationResult/v1',
    path: f.command,
    version: '1.2.3',
    sha256: digest(f.body),
  });
  expect(readFileSync(f.env.REQUEST_LOG, 'utf8').trim().split('\n')).toEqual([
    'https://github.com/pomazanbohdan/vida-stack-lite/releases/latest',
    `https://github.com/pomazanbohdan/vida-stack-lite/releases/download/v1.2.3/${sumsName}`,
    `https://github.com/pomazanbohdan/vida-stack-lite/releases/download/v1.2.3/${manifestName}`,
    `https://github.com/pomazanbohdan/vida-stack-lite/releases/download/v1.2.3/${executableName}`,
  ]);
  expect(readFileSync(f.command, 'utf8')).toBe(f.body);
  expect(readFileSync(join(f.home, '.vida/state'), 'utf8')).toBe('untouched');
  expect(f.run([], env).status).toBe(0);
  writeFileSync(f.command, 'unrelated');
  expect(f.run([], env).status).not.toBe(0);
  expect(readFileSync(f.command, 'utf8')).toBe('unrelated');
});

test('refuses an unrelated existing executable', () => {
  if (!isLinuxHost()) return;

  const f = fixture();
  mkdirSync(join(f.home, '.local/bin'), { recursive: true });
  writeFileSync(f.command, 'unrelated');
  expect(f.run([], releaseMock(f)).status).not.toBe(0);
  expect(readFileSync(f.command, 'utf8')).toBe('unrelated');
});

test('reuses the exact installed Linux executable without transferring or replacing it', () => {
  if (!isLinuxHost()) return;

  const f = fixture();
  expect(f.run([], releaseMock(f)).status).toBe(0);
  const executableInode = statSync(f.command).ino;
  const receiptInode = statSync(f.receipt).ino;
  const result = f.run([], releaseMock(f, 'missing-binary-body'));
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ action: 'update', sha256: digest(f.body), cleanup_complete: true });
  expect(statSync(f.command).ino).toBe(executableInode);
  expect(statSync(f.receipt).ino).toBe(receiptInode);
  expect(readFileSync(f.receipt, 'utf8')).toBe(`${digest(f.body)}\n`);
  expect(readdirSync(join(f.home, '.local/bin')).sort()).toEqual([
    '.vida-agent-installation',
    '.vida-agent-installation.lock',
    'vida-agent',
  ]);

  chmodSync(f.command, 0o600);
  expect(f.run([], releaseMock(f)).status).toBe(0);
  expect(statSync(f.command).mode & 0o777).toBe(0o700);
  expect(statSync(f.command).ino).not.toBe(executableInode);
});

test('refuses drift during exact-repeat release discovery before running installed bytes', () => {
  if (!isLinuxHost()) return;

  const f = fixture();
  expect(f.run([], releaseMock(f)).status).toBe(0);
  const before = readFileSync(f.receipt, 'utf8');
  const result = f.run([], { ...releaseMock(f, 'drift-installed'), TARGET: f.command });
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain('Installed executable or receipt changed');
  expect(readFileSync(f.command, 'utf8')).toBe('user-drift');
  expect(readFileSync(f.receipt, 'utf8')).toBe(before);
});

test('postcheck failure restores owned bytes and retains a retry fence', () => {
  if (!isLinuxHost()) return;

  const f = fixture();
  const next = fixture('2.0.0', true);
  const env = releaseMock(f);
  expect(f.run([], env).status).toBe(0);
  const prior = readFileSync(f.receipt, 'utf8');
  expect(f.run([], releaseMock(next, 'success', f)).status).not.toBe(0);
  expect(readFileSync(f.command, 'utf8')).toBe(f.body);
  expect(readFileSync(f.receipt, 'utf8')).toBe(prior);
  expect(readFileSync(join(f.home, '.vida/state'), 'utf8')).toBe('untouched');
  expect(f.run([], env).stderr).toContain('Earlier installation requires inspection');
});

test('release and checksum failures preserve installed bytes and retain evidence', () => {
  if (!isLinuxHost()) return;

  for (const mode of [
    'offline',
    'timeout',
    'bad-tag',
    'untrusted-url',
    'tag-version',
    'missing-sums',
    'missing-manifest',
    'missing-binary',
    'trailing',
    'missing-entry',
    'duplicate-entry',
    'traversal',
    'checksum-mismatch',
    'manifest-mismatch',
  ]) {
    const f = fixture();
    expect(f.run([], releaseMock(f)).status).toBe(0);
    const prior = readFileSync(f.receipt, 'utf8');
    expect(f.run([], releaseMock(f, mode)).status, mode).not.toBe(0);
    expect(readFileSync(f.command, 'utf8')).toBe(f.body);
    expect(readFileSync(f.receipt, 'utf8')).toBe(prior);
    expect(readFileSync(join(f.home, '.vida/state'), 'utf8')).toBe('untouched');
    staged(f);
  }
});

test('limits streaming responses before they fill staging', () => {
  if (!isLinuxHost()) return;

  for (const [mode, name, limit] of [
    ['oversize-sums', sumsName, 1024],
    ['oversize-manifest', manifestName, 1048576],
  ] as const) {
    const f = fixture();
    expect(f.run([], releaseMock(f, mode)).status).not.toBe(0);
    expect(statSync(join(staged(f), name)).size).toBeLessThanOrEqual(limit + 1);
  }
});

test('detects executable and receipt drift during backup without replacing them', () => {
  if (!isLinuxHost()) return;

  for (const part of ['command', 'receipt'] as const) {
    const f = fixture();
    const env = releaseMock(f);
    expect(f.run([], env).status).toBe(0);
    const copy = join(f.tools, 'cp');
    writeFileSync(
      copy,
      '#!/bin/sh\nfor arg do last=$arg; done\n/usr/bin/cp "$@" || exit\ncase "$last" in */previous) printf user-drift > "$TARGET" ;; esac\n',
    );
    chmodSync(copy, 0o755);
    const target = part === 'command' ? f.command : f.receipt;
    const update = releaseMock(fixture('2.0.0'), 'success', f);
    expect(f.run([], { ...update, TARGET: target }).status).not.toBe(0);
    expect(readFileSync(target, 'utf8')).toBe('user-drift');

    if (part === 'receipt') expect(readFileSync(f.command, 'utf8')).toBe(f.body);
    staged(f);
  }
});

test('rejects a release with an incompatible native identity', () => {
  if (!isLinuxHost()) return;

  const f = fixture();
  const env = releaseMock(f);
  expect(f.run([], env).status).toBe(0);
  writeFileSync(f.binary, f.body.replace('linux-x64', 'linux-arm64'));
  expect(f.run([], releaseMock(f)).status).not.toBe(0);
  expect(readFileSync(f.command, 'utf8')).toBe(f.body);
  staged(f);
});

test('uncertain publish or receipt effects retain state and block retry', () => {
  if (!isLinuxHost()) return;

  for (const target of ['first-publish', 'update-publish', 'receipt']) {
    const f = fixture();
    const env = releaseMock(f);

    if (target !== 'first-publish') expect(f.run([], env).status).toBe(0);
    const operation = target === 'first-publish' ? 'ln' : 'mv';
    const command = join(f.tools, operation);
    writeFileSync(
      command,
      `#!/bin/sh\nfor arg do last=$arg; done\n/usr/bin/${operation} "$@" || exit\n[ "$last" != "$FAIL_DEST" ] || exit 1\n`,
    );
    chmodSync(command, 0o755);
    const release = target === 'first-publish' ? env : releaseMock(fixture('2.0.0'), 'success', f);
    const result = f.run([], { ...release, FAIL_DEST: target === 'receipt' ? f.receipt : f.command });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('UNKNOWN');
    expect(readFileSync(join(staged(f), 'phase'), 'utf8').trim()).toBe(
      target === 'receipt' ? 'committing' : 'publishing',
    );
    expect(f.run([], env).stderr).toContain('Earlier installation requires inspection');
  }
});

test('a killed installer retains its in-flight marker and refuses a new operation', () => {
  if (!isLinuxHost()) return;

  for (const part of ['publish', 'receipt'] as const) {
    const f = fixture();
    const env = releaseMock(f);
    expect(f.run([], env).status).toBe(0);
    const move = join(f.tools, 'mv');
    writeFileSync(
      move,
      '#!/bin/sh\nfor arg do last=$arg; done\n/usr/bin/mv "$@" || exit\n[ "$last" != "$TARGET" ] || kill -KILL "$PPID"\n',
    );
    chmodSync(move, 0o755);
    const update = releaseMock(fixture('2.0.0'), 'success', f);
    const result = f.raw([], { ...update, TARGET: part === 'publish' ? f.command : f.receipt });
    expect(result.error).toBeUndefined();
    expect(result.signal).toBe('SIGKILL');
    expect(readFileSync(join(staged(f), 'phase'), 'utf8').trim()).toBe(
      part === 'publish' ? 'publishing' : 'committing',
    );
    expect(f.run([], env).stderr).toContain('Earlier installation requires inspection');
  }
});

test('rejects an unsupported architecture before creating installer state', () => {
  if (!isLinuxHost()) return;

  const f = fixture();
  const uname = join(f.tools, 'uname');
  writeFileSync(uname, '#!/bin/sh\n[ "$1" = -s ] && echo Linux || echo aarch64\n');
  chmodSync(uname, 0o755);
  expect(f.run([], releaseMock(f)).stderr).toContain('Only Linux x86_64');
  expect(readdirSync(f.home)).toEqual(['.vida']);
});

test('limits native identity output while the command is running', () => {
  if (!isLinuxHost()) return;

  const f = fixture();
  writeFileSync(f.binary, '#!/bin/sh\nhead -c 1048576 /dev/zero\n');
  const result = f.run([], releaseMock(f));
  expect(result.status).not.toBe(0);
  expect(statSync(join(staged(f), 'probe.out')).size).toBeLessThanOrEqual(4096);
});
