import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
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

test('cloud tool archive extraction installs every declared binary and skips undeclared entries', async () => {
  await withStage(async (stage) => {
    const tarGz = await tarGzFixture({ actionlint: '#!/bin/sh\nprintf 1.7.12\n', 'notes.txt': 'not declared' });
    await extractCloudToolArchive(tarGz, stage, 'actionlint', ['actionlint']);
    assert.equal(await Bun.file(path.join(stage, 'actionlint')).text(), '#!/bin/sh\nprintf 1.7.12\n');
    assert.equal(await Bun.file(path.join(stage, 'notes.txt')).exists(), false);

    const zipStage = stage + '-zip';
    const zip = await zipFixture({ 'ast-grep': '#!/bin/sh\nprintf 0.50.0\n', sg: '#!/bin/sh\nprintf sg\n' });
    await extractCloudToolArchive(zip, zipStage, 'ast-grep', ['ast-grep', 'sg']);
    assert.equal(await Bun.file(path.join(zipStage, 'ast-grep')).text(), '#!/bin/sh\nprintf 0.50.0\n');
    assert.equal(await Bun.file(path.join(zipStage, 'sg')).text(), '#!/bin/sh\nprintf sg\n');
  });
});

test('cloud tool archive extraction is fail-closed when the tar archive lacks a declared binary', async () => {
  await withStage(async (stage) => {
    const tarGz = await tarGzFixture({ vex: '#!/bin/sh\nprintf vex\n' });
    await assert.rejects(
      extractCloudToolArchive(tarGz, stage, 'vex', ['vex', 'lean-ctx']),
      /vex: archive did not extract lean-ctx/u,
    );
    assert.equal(await Bun.file(path.join(stage, 'vex')).exists(), true);
    assert.equal(await Bun.file(path.join(stage, 'lean-ctx')).exists(), false);
  });
});

test('cloud tool archive extraction is fail-closed when the zip archive lacks a declared binary', async () => {
  await withStage(async (stage) => {
    const zip = await zipFixture({ 'ast-grep': '#!/bin/sh\nprintf ast-grep\n' });
    await assert.rejects(
      extractCloudToolArchive(zip, stage, 'ast-grep', ['ast-grep', 'sg']),
      /ast-grep: archive did not extract sg/u,
    );
  });
});
