import { spawnSync } from 'node:child_process';
import { maintainedFuzzSelections } from './mutation-partitions.ts';

const args = process.argv.slice(2);
const option = args.find((arg) => arg.startsWith('--evidence='));

if (option !== undefined) {
  if (args.length !== 1) throw new Error('Fuzz evidence accepts exactly one contour.');
  const contour = option.slice('--evidence='.length);
  const { runBunCoverage } = await import('./run-bun-coverage.ts');
  await runBunCoverage({ args: [], fuzzContour: contour });
} else {
  const env = { ...process.env };
  delete env.VIDA_BUN_FUZZ_RESULT_FILE;
  const tests = maintainedFuzzSelections().flatMap((selection) => selection.tests);

  const result = spawnSync(process.execPath, ['test', '--timeout', '5000', ...tests, ...args], {
    env,
    stdio: 'inherit',
    windowsHide: true,
  });

  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
