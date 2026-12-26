import { expect } from 'bun:test';
import { sessionHandoffDatabasePath } from '../../src/orchestration/persistent-session-handoff.ts';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AgentRuntimeConfig } from '../../src/config/runtime-config.ts';
import { snapshotAuthorityFixture } from './run-entrypoint-shared.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';

async function withDecoderRoot(prefix: string, retained: string, exercise: (root: string) => Promise<void>) {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  let complete = false;

  try {
    await exercise(root);
    complete = true;
  } finally {
    if (complete) rmSync(root, { recursive: true, force: true });
    else process.stderr.write(`${retained}: ${root}\n`);
  }
}

function expectNoDecoderWorkspace(root: string, config: AgentRuntimeConfig, checkFixtureDatabase = false) {
  expect(existsSync(sessionHandoffDatabasePath(root, config))).toBe(false);

  if (checkFixtureDatabase) expect(existsSync(path.join(root, 'fixture.sqlite'))).toBe(false);
  expect(existsSync(path.join(root, '.agent', 'work'))).toBe(false);
}

function decoderIdentity(
  config: AgentRuntimeConfig,
  work_id: string,
  integrations_digest = canonicalJsonDigest(config.integrations),
) {
  return {
    repository_id: config.repository.repository_id,
    project_ids: config.projects.map((project) => project.project_id),
    integrations_digest,
    work_id,
  };
}

function decoderAuthority(root: string, config: AgentRuntimeConfig) {
  const requestPath = path.join(root, 'request.json');
  writeFileSync(requestPath, '');
  const fixtureBefore = snapshotAuthorityFixture(root);

  return (requestBytes: Buffer) => {
    writeFileSync(requestPath, requestBytes);

    const before = fixtureBefore.map((item) =>
      item.path === 'request.json' ? { ...item, bytes: requestBytes.toString('base64') } : item,
    );

    return () => {
      expect(snapshotAuthorityFixture(root)).toEqual(before);
      expectNoDecoderWorkspace(root, config);
    };
  };
}

function decoderFiles(root: string, initializationPath: string) {
  const configPath = path.join(root, 'agent-runtime.config.v1.yaml');
  const configBefore = readFileSync(configPath);
  const initializationBefore = readFileSync(initializationPath);

  return (requestBytes: Buffer) => {
    expect(readFileSync(configPath)).toEqual(configBefore);
    expect(readFileSync(initializationPath)).toEqual(initializationBefore);
    expect<Buffer>(readFileSync(path.join(root, 'request.json'))).toEqual(requestBytes);
  };
}

function retiredDecoderArgs(root: string, ownerHandle: string) {
  return [
    '--capture-retired-source',
    'true',
    '--project-root',
    root,
    '--native-session-handle',
    ownerHandle,
    '--request',
    'request.json',
  ];
}

function stoppedDecoderArgs(root: string, mode: 'inspect' | 'apply' = 'inspect') {
  return ['--capture-stopped-source', 'true', '--mode', mode, '--project-root', root, '--request', 'request.json'];
}

export {
  withDecoderRoot,
  decoderFiles,
  stoppedDecoderArgs,
  expectNoDecoderWorkspace,
  decoderAuthority,
  decoderIdentity,
  retiredDecoderArgs,
};
