import { expect, test } from 'bun:test';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { restoreOwnedCoverageDirectoryWrites } from './helpers/coverage-fixture.ts';
import { createRunnerCandidate, launchRunner, write, writeCaptureProbe } from './helpers/coverage-runner-fixture.ts';
import { requireSynchronousChildSuccess } from './helpers/synchronous-child-outcome.ts';

test('focused runner retains both canonical implicit-else branch arms', async () => {
  const root = await createRunnerCandidate();
  let passed = false;

  try {
    write(
      root,
      'src/runtime-kernel.ts',
      'export function compute(flag: boolean): number { if (flag) return 1; return 2; }\n',
    );
    write(
      root,
      'tests/fixture.test.mjs',
      `import { expect, test } from 'bun:test';
import { compute } from '../src/runtime-kernel.ts';
test('both implicit-else arms execute', () => {
  expect(compute(true)).toBe(1);
  expect(compute(false)).toBe(2);
});\n`,
    );
    const entrypoint = 'tooling/focused-implicit-else-probe.ts';
    const completion = 'focused implicit-else report completed';
    write(
      root,
      entrypoint,
      `import { runBunCoverage } from './run-bun-coverage.ts';
await runBunCoverage({ focusedDiagnostic: {
  mode: 'focused-diagnostic', contour: 'implicit-else-regression',
  sources: ['src/runtime-kernel.ts'], tests: ['tests/fixture.test.mjs'],
} });
console.log(${JSON.stringify(completion)});\n`,
    );
    const result = launchRunner(root, undefined, {}, [], { entrypoint, timeoutMs: 4_000 });
    requireSynchronousChildSuccess(result, completion);
    const outputRoot = path.join(root, 'coverage/bun-unified');
    const diagnostics = path.join(outputRoot, 'diagnostics');
    const reports = readdirSync(diagnostics).filter((file) => file.endsWith('.focused-coverage.json'));
    expect(reports).toHaveLength(1);
    const report: unknown = JSON.parse(readFileSync(path.join(diagnostics, reports[0]!), 'utf8'));
    expect(report).toMatchObject({
      schema: 'VidaBunFocusedCoverageDiagnostic/v1',
      qualification_scope: 'focused-diagnostic',
      full_qualification: false,
      frozen_budget_qualification: 'pending',
      metrics: [{ file: 'src/runtime-kernel.ts', coverage: { branches: { total: 2, covered: 2, pct: 100 } } }],
    });
    expect(existsSync(path.join(outputRoot, 'coverage-final.json'))).toBe(false);
    expect(existsSync(path.join(outputRoot, 'coverage-run.lock'))).toBe(false);
    passed = true;
  } finally {
    if (passed) {
      restoreOwnedCoverageDirectoryWrites(root);
      rmSync(root, { recursive: true, force: true });
    } else console.error(`Retained failed focused implicit-else fixture: ${root}`);
  }
});

test.each(['sdk', 'launcher-sdk', 'no-sdk', 'review'] as const)(
  'focused SDK preparation follows test selection: %s',
  async (mode) => {
    const root = await createRunnerCandidate();
    let passed = false;

    try {
      const prepared = path.join(root, 'sdk-preparation.json');
      const capture = path.join(root, 'coverage-capture-probe.json');
      const typecheck = path.join(root, 'typecheck.marker');
      write(root, 'tests/sdk-package-compatibility.test.ts', 'export const inert = true;\n');
      write(root, 'tests/paused-replacement-entrypoint.test.ts', 'export const launcher = true;\n');
      write(root, 'tests/configured-workflow.test.ts', 'export const sourceOnly = true;\n');

      const captureSdkGuard =
        mode === 'no-sdk'
          ? ''
          : `
            if (!prepareSdkInputs) throw new Error('SDK preparation callback is missing');
            await prepareSdkInputs({ root: capturedRoot, tests: selection.tests,
              selectedInputs: new Map([['src/probe.ts', Buffer.from('captured-source')]]) });
            if (!existsSync(${JSON.stringify(prepared)})) throw new Error('SDK preparation did not complete');
          `;

      const preload = writeCaptureProbe(root, `${captureSdkGuard}\nthrow new Error('focused SDK capture stop');\n`);
      const entrypoint = 'tooling/focused-sdk-options-probe.ts';
      write(
        root,
        entrypoint,
        `
      import { existsSync, writeFileSync } from 'node:fs';
      import { runBunCoverage } from './run-bun-coverage.ts';
      await runBunCoverage({
        focusedDiagnostic: {
          mode: 'focused-diagnostic', contour: 'sdk-policy-fixture',
          sources: ['src/runtime-kernel.ts'],
          tests: [${JSON.stringify(mode === 'no-sdk' ? 'tests/configured-workflow.test.ts' : mode === 'launcher-sdk' ? 'tests/paused-replacement-entrypoint.test.ts' : 'tests/sdk-package-compatibility.test.ts')}],
        },
        prepareSdkInputs: async ({ root: preparedRoot, selectedInputs }) => {
          writeFileSync(${JSON.stringify(prepared)}, JSON.stringify({
            root: preparedRoot, typecheck_seen: existsSync(${JSON.stringify(typecheck)}),
            capture_seen: existsSync(${JSON.stringify(capture)}),
            captured_source: selectedInputs.get('src/probe.ts')?.toString(),
          }));
        },
        ${mode === 'review' ? 'reviewCurrentInputs: async () => { throw new Error("review must not run"); },' : ''}
      });
    `,
      );
      const result = launchRunner(root, preload, {}, [], { entrypoint, timeoutMs: 4_000 });
      expect(result.error).toBeUndefined();
      expect(result.signal).toBeNull();
      expect(result.status).toBe(1);

      if (mode === 'sdk' || mode === 'launcher-sdk') {
        expect(result.stderr).toContain('focused SDK capture stop');
        const preparation: unknown = JSON.parse(readFileSync(prepared, 'utf8'));
        expect(preparation).toEqual({
          root,
          typecheck_seen: true,
          capture_seen: true,
          captured_source: 'captured-source',
        });
        expect(existsSync(typecheck)).toBe(true);
        const captured: unknown = JSON.parse(readFileSync(capture, 'utf8'));
        expect(captured).toMatchObject({ calls: 1 });
      } else if (mode === 'no-sdk') {
        expect(result.stderr).toContain('focused SDK capture stop');
        expect(existsSync(prepared)).toBe(false);
        expect(existsSync(typecheck)).toBe(true);
        const captured: unknown = JSON.parse(readFileSync(capture, 'utf8'));
        expect(captured).toMatchObject({ calls: 1 });
      } else {
        expect(result.stderr).toContain(
          'Focused coverage diagnostics cannot use historical selection or input review callbacks.',
        );
        expect(existsSync(prepared)).toBe(false);
        expect(existsSync(typecheck)).toBe(false);
        expect(existsSync(capture)).toBe(false);
      }

      expect(existsSync(path.join(root, 'coverage/bun-unified/coverage-final.json'))).toBe(false);
      passed = true;
    } finally {
      if (passed) rmSync(root, { recursive: true, force: true });
      else console.error(`Retained failed focused SDK preparation fixture: ${root}`);
    }
  },
);
