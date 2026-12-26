import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expectRejection } from './helpers/expect-rejection.ts';
import { test, expect } from 'bun:test';
import { createHash } from 'node:crypto';
import { readBudgetPlan, requireRecomputedCrap } from '../tooling/quality-final.ts';

test('final qualification rejects altered CRAP rows even when the run and source still match', () => {
  const row = { identity: 'recover', rationale: 'denial', complexity: 3, coverage: 1, crap: 3 };

  const report = {
    coverage_run_id: 'run',
    source_fingerprint: 'source',
    budget_plan_sha256: 'frozen',
    functions: [row],
  };

  const original = Buffer.from(JSON.stringify(report));
  const expected = createHash('sha256').update(original).digest('hex');
  expect(requireRecomputedCrap(original, expected)).toBe(expected);

  expect(() => requireRecomputedCrap(Buffer.concat([original, Buffer.from('\n')]), expected)).toThrow(
    'CRAP report differs',
  );

  for (const change of [
    { functions: [{ ...row, coverage: 0 }] },
    { budget_plan_sha256: 'other' },
    { functions: [{ ...row, rationale: 'other' }] },
    { functions: [{ ...row, crap: 2 }] },
    { functions: [{ ...row, complexity: 2, crap: 2 }] },
    { functions: [] },
  ]) {
    const altered = Buffer.from(JSON.stringify({ ...report, ...change }));
    expect(() => requireRecomputedCrap(altered, expected)).toThrow('CRAP report differs');
  }
});

test('a caller-selected plan cannot establish the frozen budget by passing shape checks', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'crap-origin-'));
  const original = process.env.VIDA_CRAP_BUDGET_PLAN;

  try {
    const file = path.join(root, 'plan.json');

    writeFileSync(
      file,
      JSON.stringify({
        schema: 'VidaCrapBudgetPlan/v1',
        baseline_ref: 'b549951',
        baseline_coverage_report_ref: 'packages/agent/coverage/bun-unified/coverage-final.json',
        baseline_coverage_report_sha256: 'a'.repeat(64),
        baseline_functions: [{ identity: 'caller-selected' }],
        new_functions: [],
        removed_functions: [],
        new_sources: [],
        removed_sources: [],
      }),
    );
    process.env.VIDA_CRAP_BUDGET_PLAN = file;
    await expectRejection(readBudgetPlan(), /Committed CRAP budget unavailable|differs from committed frozen budget/u);
  } finally {
    if (original === undefined) delete process.env.VIDA_CRAP_BUDGET_PLAN;
    else process.env.VIDA_CRAP_BUDGET_PLAN = original;
    rmSync(root, { recursive: true, force: true });
  }
});
