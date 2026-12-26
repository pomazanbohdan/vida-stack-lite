import { expect } from 'bun:test';
import {
  LifecycleStateError,
  transitionLifecycleState,
  validateLifecycleAggregate,
  validateLifecycleProgress,
  type DocumentationVerificationContext,
} from '../../src/lifecycle/lifecycle-state.ts';
import { expectReturned } from './expect-rejection.ts';
import {
  initialWork,
  advance,
  traced,
  planned,
  seal,
  hash,
  reviewers,
  reference,
  clone,
  current,
  nextRevision,
  samePhase,
  type MutableWork,
} from './lifecycle-state-fixture.ts';
import { executeDocumentationClearOperation, type DocumentationClearInput } from '../../src/documentation/clear.ts';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expectAsyncReturned } from './expect-rejection.ts';
import { isObjectValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

type ClearInput = Omit<DocumentationClearInput, 'phase' | 'baseline' | 'baseline_path'>;

function clearFixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-clear-lifecycle-'));

  const write = (relative: string, content: string | Uint8Array): void => {
    const file = path.join(root, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  };

  mkdirSync(path.join(root, '.git'));

  const templates: readonly (readonly [string, string])[] = [
    ['AGENTS.md', 'AGENTS.template.md'],
    ['AGENT.sidecar.md', 'AGENT.sidecar.template.md'],
    ['agent-runtime.config.v1.yaml', 'agent-runtime.config.template.v1.yaml'],
  ];

  for (const [destination, template] of templates)
    write(
      destination,
      readFileSync(path.join(packageRoot, 'templates', template), 'utf8')
        .replaceAll('{{REPOSITORY}}', 'creatio-sample-repository')
        .replaceAll('{{REPOSITORY_PREFIX}}', 'CREATIOSAMPLEREPOSITORY')
        .replaceAll('{{PROJECTS}}', 'refactoring')
        .replaceAll('{{PROJECT}}', 'refactoring')
        .replaceAll('{{PRODUCT_PREFIX}}', 'REFACTORING')
        .replaceAll('{{BUNDLE}}', 'vida-agent'),
    );
  write(
    'vida-agent/schemas/documentation-policy.v1.schema.json',
    readFileSync(path.join(packageRoot, 'schemas/documentation-policy.v1.schema.json')),
  );
  write('vida-agent/TESTING.md', 'fixture testing\n');
  write('docs/creatio/map.md', 'map\n');
  write('docs/agent-instructions/index.md', 'index\n');
  write('docs/agent-instructions/current.md', 'current\n');
  write(
    'docs/agent-instructions/documentation-policy.v1.json',
    JSON.stringify({
      schema: 'DocumentationPolicy/v1',
      policy_id: 'lifecycle-clear',
      project_id: 'refactoring',
      source_path: 'docs/agent-instructions/documentation-policy.v1.json',
      owner: 'project:refactoring',
      required: true,
      canonical_roots: ['docs/agent-instructions'],
      map_paths: ['docs/agent-instructions/index.md'],
      excluded_roots: ['.agent', '.planning'],
      changelog_required: false,
      changelog_path: null,
      relations: ['owns'],
      updated_at: new Date().toISOString(),
    }) + '\n',
  );
  write(
    '.agent/work/lifecycle-clear/scope.json',
    JSON.stringify({
      schema: 'ImplementationScope/v1',
      work_id: 'lifecycle-clear',
      source_revision: 'source-1',
      allowed_paths: ['src/task.ts'],
    }) + '\n',
  );

  return { root, write };
}

function clearRecordId(serialized: string): string {
  const record: unknown = JSON.parse(serialized);

  if (!isObjectValue(record) || record === null || !('clear_id' in record) || !isStringValue(record.clear_id))
    throw new Error('documentation CLEAR record id missing');

  return record.clear_id;
}

export type Fixture = ReturnType<typeof clearFixture>;

export async function withClearFixture(budget: number, check: (fixture: Fixture) => Promise<void>) {
  const fixture = clearFixture();
  const cleanupDeadline = performance.now() + budget;
  let completed = false;

  try {
    await check(fixture);
    completed = true;
  } catch (error) {
    console.error(`[lifecycle-state] retained failed fixture: ${fixture.root}`);
    throw error;
  } finally {
    if (completed && performance.now() < cleanupDeadline) rmSync(fixture.root, { recursive: true, force: true });
    else if (completed) console.error(`[lifecycle-state] retained expired fixture: ${fixture.root}`);
  }
}

export async function capture(fixture: Fixture) {
  const clearInput: ClearInput = {
    repository_root: fixture.root,
    repository_id: 'creatio-sample-repository',
    project_id: 'refactoring',
    work_id: 'lifecycle-clear',
    source_revision: 'source-1',
    scope_paths: ['src/task.ts'],
  };

  await expectAsyncReturned(() => executeDocumentationClearOperation(clearInput, 'baseline'));
  const clearResult = await expectAsyncReturned(() => executeDocumentationClearOperation(clearInput, 'closeout'));

  const clearContext: DocumentationVerificationContext = {
    repository_root: fixture.root,
    repository_id: clearInput.repository_id,
    project_id: clearInput.project_id,
    work_id: clearInput.work_id,
  };

  const record_id = clearRecordId(readFileSync(path.join(fixture.root, clearResult.path), 'utf8'));

  return { path: clearResult.path, sha256: clearResult.sha256, record_id, clearContext };
}

export type Capture = Awaited<ReturnType<typeof capture>>;

export function review(next: MutableWork, clear: Capture, generation: number, fingerprint: string, suffix = '') {
  const binding = { generation, implementation_fingerprint: fingerprint };
  next.lifecycle.references.push(
    reference(next, 'review_packet', 'review-packet' + suffix, binding),
    reference(next, 'documentation_clear', clear.record_id, {
      ...binding,
      path: clear.path,
      sha256: clear.sha256,
      decision: 'pass',
    }),
  );
}

export function receipts(work: MutableWork, fingerprint: string, delivery_cycle_id: string, suffix = '') {
  const binding = { implementation_fingerprint: fingerprint, delivery_cycle_id };

  return [
    reference(work, 'delivery_receipt', 'delivery' + suffix, { ...binding, decision: 'approved' }),
    reference(work, 'runtime_receipt', 'runtime' + suffix, { ...binding, decision: 'accepted' }),
    reference(work, 'user_testing_receipt', 'user-testing' + suffix, { ...binding, decision: 'accepted' }),
  ];
}

function complete(work: MutableWork, clearContext: DocumentationVerificationContext, fixture: Fixture) {
  fixture.write('docs/agent-instructions/current.md', 'changed after CLEAR capture\n');
  const staleDeliveryProgress = nextRevision(work);
  expect(() => validateLifecycleProgress(work, staleDeliveryProgress, clearContext)).toThrow(
    'documentation CLEAR inventory_digest is stale',
  );
  fixture.write('docs/agent-instructions/current.md', 'current\n');

  work = samePhase(
    work,
    (next) => next.lifecycle.references.push(...receipts(work, hash('e'), 'delivery-1')),
    clearContext,
  );
  const missingDeliveryReceipt = clone(work);
  missingDeliveryReceipt.lifecycle.references = missingDeliveryReceipt.lifecycle.references.filter(
    (item) => item.kind !== 'delivery_receipt',
  );
  expect(() => transitionLifecycleState(missingDeliveryReceipt, 'COMPLETE', 'Complete.', clearContext)).toThrow(
    'current delivery_receipt reference required',
  );
  fixture.write('docs/agent-instructions/current.md', 'changed\n');
  expect(() => transitionLifecycleState(work, 'COMPLETE', 'Complete.', clearContext)).toThrow();
  fixture.write('docs/agent-instructions/current.md', 'current\n');

  work = advance(work, 'COMPLETE', 'Complete.', clearContext);
  expect(work.lifecycle.phase).toBe('COMPLETE');
  const immutableProgress = nextRevision(work);
  expect(() => validateLifecycleProgress(work, immutableProgress)).toThrow('completed lifecycle is immutable');
  expect(() => transitionLifecycleState(work, 'EXECUTE', 'No.')).toThrow(LifecycleStateError);
}

export async function fullLifecycle(fixture: Fixture) {
  const start = initialWork();
  expectReturned(() => validateLifecycleAggregate(start));
  const trace = traced(start, '', 'Freeze the current plan.');
  const plan = planned(trace, '', 'Bind execution authority.');
  const execution = advance(plan, 'EXECUTE', 'Implement the accepted scope.');
  const clear = await capture(fixture);
  const { clearContext } = clear;
  const verified = advance(seal(execution), 'VERIFY', 'Collect independent assurance.');
  const fingerprint = hash('e');

  let work = samePhase(verified, (next) => {
    next.lifecycle.assurance.review_generation = 1;
    next.lifecycle.assurance.delivery_cycle_id = 'delivery-1';
    review(next, clear, 1, fingerprint);
    next.lifecycle.references.push(
      reference(next, 'delivery_manifest', 'manifest', {
        implementation_fingerprint: fingerprint,
        delivery_cycle_id: 'delivery-1',
      }),
    );
    reviewers(next, 1, fingerprint);
  });

  const missingReviewPrincipal = clone(work);
  current(missingReviewPrincipal, 'review_receipt').principal = null;
  expect(() => validateLifecycleAggregate(missingReviewPrincipal)).toThrow(
    'review_receipt is not bound to the current review generation and seal',
  );
  expect(() => transitionLifecycleState(work, 'DELIVERY', 'Wait for current-version testing.')).toThrow(
    'context required',
  );
  fixture.write('docs/agent-instructions/current.md', 'changed\n');
  expect(() => transitionLifecycleState(work, 'DELIVERY', 'Wait for current-version testing.', clearContext)).toThrow();
  fixture.write('docs/agent-instructions/current.md', 'current\n');

  work = advance(work, 'DELIVERY', 'Wait for current-version testing.', clearContext);
  complete(work, clearContext, fixture);
}
