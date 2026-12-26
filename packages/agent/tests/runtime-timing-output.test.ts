import { test, expect } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { boundedSpawnSync, executionBudget, requireTerminalCommand } from '../bin/bun.ts';
import { requireSynchronousChildSuccess } from './helpers/synchronous-child-outcome.ts';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';

test('default runtime timing preserves strict public JSON stdout and emits telemetry on stderr', () => {
  const module = new URL('../src/runtime-timing.js', import.meta.url).href;

  const child = boundedSpawnSync(
    spawnSync,
    process.execPath,
    [
      '--eval',
      `import { invokeTimed } from ${JSON.stringify(module)}; await invokeTimed('createRuntimeKernel', () => 7); console.log(JSON.stringify({status:'pass'}));`,
    ],
    { encoding: 'utf8', env: process.env, budget: executionBudget(4_000, 250), timeout: 4_000 },
    'default runtime timing output',
  );

  requireTerminalCommand(child, 'default runtime timing output');
  requireSynchronousChildSuccess(child, '{"status":"pass"}');

  if (!isStringValue(child.stdout) || !isStringValue(child.stderr))
    throw new Error('Runtime timing child UTF-8 output is unavailable.');
  expect(child.stdout.trim()).toBe('{"status":"pass"}');
  const prefix = 'runtime call: ';
  expect(child.stderr.startsWith(prefix)).toBe(true);
  const event: unknown = JSON.parse(child.stderr.slice(prefix.length));
  expect(event).toMatchObject({
    schema: 'RuntimeTiming/v1',
    operation: 'createRuntimeKernel',
    outcome: 'success',
  });

  if (!isRecord(event) || !isStringValue(event.call_id) || !isStringValue(event.elapsed_ns))
    throw new Error('Missing timing identity or elapsed nanoseconds');
  expect(event.call_id).toMatch(/^runtime-call-[1-9]\d*$/u);
  expect(event.elapsed_ns).toMatch(/^\d+$/u);
  expect(event.elapsed_ms).toBeGreaterThanOrEqual(0);
  expect(event.processing_time_ms).toBe(event.elapsed_ms);
});
