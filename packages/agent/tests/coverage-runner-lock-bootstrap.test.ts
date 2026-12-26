import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { coverageToolInputs, sha256 } from '../tooling/bun-coverage-evidence.ts';
import { instrumentedArtifactPath } from '../tooling/coverage-instrumented-sources.ts';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const livePreload = fileURLToPath(new URL('../tooling/bun-coverage-preload.ts', import.meta.url));

test('captured preload accepts bootstrap dependencies held as measured sources', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'coverage-preload-source-custody-'));
  let passed = false;

  try {
    const binFiles = coverageToolInputs.filter((file) => file.startsWith('bin/'));
    const toolFiles = coverageToolInputs.filter((file) => !file.startsWith('bin/'));

    const digests = (files: readonly string[]) =>
      files.map((file) => ({ path: file, sha256: sha256(readFileSync(path.join(packageRoot, file))) }));

    const sources = digests(binFiles);
    const toolInputs = digests(toolFiles);
    const runId = 'preload-source-custody-fixture';
    const activeArgv = ['test'];

    const manifest = {
      schema: 'VidaBunCoverageRun/v2',
      run_id: runId,
      snapshot_directory: '.',
      source_fingerprint: sha256('source'),
      test_fingerprint: sha256('test'),
      tool_fingerprint: sha256('tool'),
      runtime_executable_sha256: sha256(readFileSync(process.execPath)),
      sources,
      tests: ['tests/placeholder.test.ts'],
      test_inputs: [],
      tool_inputs: toolInputs,
      module_inputs: [],
      test_selection: { mode: 'full-current-test-set', tests: ['tests/placeholder.test.ts'] },
      active_argv: activeArgv,
      execution_scope: {},
      instrumented_sources: sources.map(({ path: sourcePath, sha256: sourceDigest }) => ({
        path: sourcePath,
        source_sha256: sourceDigest,
        artifact_path: instrumentedArtifactPath(sourcePath),
        artifact_sha256: 'a'.repeat(64),
      })),
      source_maps: {},
    };

    const manifestPath = path.join(root, 'manifest.json');
    const scriptPath = path.join(root, 'noop.mjs');

    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(scriptPath, 'process.exit(0);\n');

    const child = Bun.spawn([process.execPath, '--preload', livePreload, scriptPath], {
      cwd: root,
      env: {
        ...process.env,
        BUN_OPTIONS: '',
        VIDA_BUN_COVERAGE_ROOT: packageRoot,
        VIDA_BUN_COVERAGE_MANIFEST: manifestPath,
        VIDA_BUN_COVERAGE_REPORT_DIRECTORY: path.join(root, 'reports'),
        VIDA_BUN_COVERAGE_SNAPSHOT_DIRECTORY: packageRoot,
        VIDA_BUN_COVERAGE_RUN_ID: manifest.run_id,
        VIDA_BUN_COVERAGE_SOURCE_FINGERPRINT: manifest.source_fingerprint,
        VIDA_BUN_COVERAGE_TEST_FINGERPRINT: manifest.test_fingerprint,
        VIDA_BUN_COVERAGE_TOOL_FINGERPRINT: manifest.tool_fingerprint,
        VIDA_BUN_COVERAGE_TEST_SELECTION_MODE: manifest.test_selection.mode,
        VIDA_BUN_COVERAGE_ACTIVE_ARGV: JSON.stringify(manifest.active_argv),
      },
      stdout: 'ignore',
      stderr: 'pipe',
    });

    const [status, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);

    expect(child.signalCode).toBeNull();
    expect(status).toBe(1);
    expect(stderr).toContain('Captured module input closure differs from manifest inputs.');
    expect(stderr).not.toContain('Coverage bootstrap dependency is absent');
    passed = true;
  } finally {
    if (passed) rmSync(root, { recursive: true, force: true });
    else console.error('Preserved failed preload source-custody fixture at ' + root);
  }
});
