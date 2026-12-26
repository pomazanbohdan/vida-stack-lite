import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'bun:test';
import { extractCloudToolArchive } from '../../tooling/agent/cloud-tooling-setup.ts';

async function tarGzFixture(files: Record<string, string>): Promise<Uint8Array> {
  return new Bun.Archive(files, { compress: 'gzip' }).bytes();
}

async function zipFixture(files: Record<string, string>): Promise<Uint8Array> {
  return new Bun.Archive(files, { format: 'zip' }).bytes();
}

async function withStage(run: (stage: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), 'vida-cloud-archive-'));
  try {
    await run(path.join(root, 'stage'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function assertStage(stage: string, files: Record<string, string>) {
  assert.deepEqual((await readdir(stage)).sort(), Object.keys(files).sort());
  for (const [binary, contents] of Object.entries(files))
    assert.deepEqual(await readFile(path.join(stage, binary)), Buffer.from(contents));
}

test('cloud tool archive extraction installs every declared binary and skips undeclared entries', async () => {
  await withStage(async (stage) => {
    const actionlint = { actionlint: '#!/bin/sh\nprintf 1.7.12\n' };
    const tarGz = await tarGzFixture({ ...actionlint, 'notes.txt': 'not declared' });
    await extractCloudToolArchive(tarGz, stage, 'actionlint', ['actionlint']);
    await assertStage(stage, actionlint);

    const zipStage = stage + '-zip';
    const tools = { 'ast-grep': '#!/bin/sh\nprintf 0.50.0\n', sg: '#!/bin/sh\nprintf sg\n' };
    const zip = await zipFixture({ ...tools, 'notes.txt': 'not declared' });
    await extractCloudToolArchive(zip, zipStage, 'ast-grep', ['ast-grep', 'sg']);
    await assertStage(zipStage, tools);
  });
});

test('cloud tool archive extraction is fail-closed when the tar archive lacks a declared binary', async () => {
  await withStage(async (stage) => {
    const tools = { vex: '#!/bin/sh\nprintf vex\n' };
    await assert.rejects(
      extractCloudToolArchive(await tarGzFixture(tools), stage, 'vex', ['vex', 'lean-ctx']),
      /vex: archive did not extract lean-ctx/u,
    );
    await assertStage(stage, tools);
  });
});

test('cloud tool archive extraction is fail-closed when the zip archive lacks a declared binary', async () => {
  await withStage(async (stage) => {
    const tools = { 'ast-grep': '#!/bin/sh\nprintf ast-grep\n' };
    await assert.rejects(
      extractCloudToolArchive(await zipFixture(tools), stage, 'ast-grep', ['ast-grep', 'sg']),
      /ast-grep: archive did not extract sg/u,
    );
    await assertStage(stage, tools);
  });
});
