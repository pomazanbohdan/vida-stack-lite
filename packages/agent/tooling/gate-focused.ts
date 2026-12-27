import { selectedGateFiles } from './gate-isolation.js';
import { runParallelGate } from './gate-parallel.js';

export function focusedGateFiles(args: readonly string[], available: readonly string[]): readonly string[] {
  const files = selectedGateFiles(args);

  if (!files || files.length !== args.length || files.some((file) => !available.includes(file)))
    throw new Error('test:parallel requires exact scheduled test files without filters or flags.');

  return files;
}

if (import.meta.main) await runParallelGate((available) => focusedGateFiles(process.argv.slice(2), available));
