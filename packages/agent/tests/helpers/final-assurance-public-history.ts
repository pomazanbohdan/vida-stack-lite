import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { finalAssurancePreparationSchema } from '../../src/orchestration/final-assurance.ts';
import type { FailedFinalCorrectionFixture } from './failed-final-correction-fixture.ts';

export function prepareHistory(f: FailedFinalCorrectionFixture) {
  const { identity, args, preparationPath } = f;
  const { work_id: id, run_id: runId, source_scope: source } = f.journal.state;
  assert.ok(source && runId);
  const originalVersion = f.journal.version;

  const clear = {
    path: finalAssurancePreparationSchema.parse(JSON.parse(readFileSync(path.join(f.root, preparationPath), 'utf8')))
      .clear_path,
  };

  writeFileSync(
    path.join(f.root, '.agent/work/' + id + '/delivery.json'),
    JSON.stringify({
      schema: 'FinalAssuranceDelivery/v1',
      work_id: id,
      implementation_fingerprint: source.digest,
      destination: 'synthetic-fixture-only',
      order: ['AGENT.sidecar.md'],
      post_deployment_checks: ['Inspect isolated fixture source'],
      created_files: [],
      modified_files: ['AGENT.sidecar.md'],
      repository_only_files: [],
    }),
  );
  const preparation = path.join(f.root, preparationPath);

  return { f, id, identity, runId, args, originalVersion, preparationPath, preparation, clear };
}
