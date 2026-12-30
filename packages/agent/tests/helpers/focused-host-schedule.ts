import { expect } from 'bun:test';
import { focusedSchedule } from '../../tooling/gate-focused.js';
import { parallelPlan, readShardPlan } from '../../tooling/gate-parallel.js';
import { taskUnits } from '../../tooling/task-shards.js';

export async function checkFocusedHostSchedule(root: string, file: string, expired: string) {
  const plan = readShardPlan(root);
  const host = parallelPlan([file], plan);
  const mixed = parallelPlan([file, expired], plan);
  expect(await focusedSchedule(mixed, 4, {})).toBe(mixed);
  expect(await focusedSchedule(host, 1, {})).toBe(host);
  expect(await focusedSchedule(host, 4, { AGENT_RUNTIME_MUTATION_PART: 'bun' })).toBe(host);
  expect(await focusedSchedule(host, 4, { AGENT_RUNTIME_V8_COVERAGE: '1' })).toBe(host);
  expect(await focusedSchedule(host, 8, {})).toEqual(process.platform === 'linux' ? taskUnits(root, file, 4) : host);
  expect(host).toHaveLength(1);

  for (const jobs of [2, 3]) {
    const expected = process.platform === 'linux' ? taskUnits(root, file, jobs) : host;
    expect(await focusedSchedule(host, jobs, {})).toEqual(expected);
  }
}
