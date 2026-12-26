import { expect } from 'bun:test';
import {
  transitionLifecycleState,
  validateLifecycleProgress,
  type DocumentationVerificationContext,
  type LifecycleArtifactKind,
  type LifecycleArtifactReference,
  type LifecycleWorkState,
} from '../../src/lifecycle/lifecycle-state.ts';
import { expectReturned } from './expect-rejection.ts';

type Mutable<T> = T extends readonly (infer Item)[]
  ? Mutable<Item>[]
  : T extends object
    ? { -readonly [Key in keyof T]: Mutable<T[Key]> }
    : T;

export type MutableWork = Mutable<LifecycleWorkState>;

export type MutableReference = Mutable<LifecycleArtifactReference>;

export const hash = (character: string): string => character.repeat(64);
export const clone = <T>(value: T): T => structuredClone(value);

export function initialWork(): MutableWork {
  const binding = {
    work_source_revision: 'source-1',
    scope_id: 'scope-1',
    ac_ids: ['AC-1'],
    implementation_paths: ['src/task.ts'],
    allowed_resources: ['file:src/task.ts'],
    config_digest: hash('a'),
    schema_digest: hash('b'),
    runtime_code_digest: hash('c'),
  };

  return {
    revision: 1,
    binding,
    lifecycle: {
      schema: 'LifecycleState/v1',
      revision: 1,
      phase: 'INTAKE',
      source_revision: binding.work_source_revision,
      next_action: 'Trace the accepted request.',
      route: 'R3',
      risk: 'high',
      change_kind: 'migration',
      config_binding: {
        config_digest: binding.config_digest,
        schema_digest: binding.schema_digest,
        runtime_code_digest: binding.runtime_code_digest,
      },
      scope: {
        scope_id: binding.scope_id,
        allowed_paths: ['src/task.ts'],
        fingerprint_paths: ['src/task.ts'],
        implementation_paths: ['src/task.ts'],
        documentation_paths: [],
      },
      seal: null,
      assurance: {
        epoch: 'epoch-1',
        review_generation: 0,
        correction_count: 0,
        review_failure_count: 0,
        delivery_cycle_id: null,
      },
      references: [],
    },
  };
}

export function reference(
  work: LifecycleWorkState,
  kind: LifecycleArtifactKind,
  id: string,
  extra: Partial<MutableReference> = {},
): MutableReference {
  return {
    schema: 'LifecycleArtifactReference/v1',
    kind,
    artifact_schema: 'Evidence/v1',
    record_id: id,
    path: `.agent/${id}.json`,
    sha256: hash('d'),
    source_revision: work.lifecycle.source_revision,
    scope_id: work.lifecycle.scope.scope_id,
    ac_ids: ['AC-1'],
    generation: null,
    implementation_fingerprint: null,
    delivery_cycle_id: null,
    principal: null,
    decision: null,
    disposition: 'current',
    ...extra,
  };
}

export function samePhase(
  work: MutableWork,
  mutate: (next: MutableWork) => void,
  context?: DocumentationVerificationContext,
): MutableWork {
  const next = nextRevision(work);
  mutate(next);
  expectReturned(() => validateLifecycleProgress(work, next, context));

  return next;
}

export function add(work: MutableWork, ...references: MutableReference[]): MutableWork {
  return samePhase(work, (next) => next.lifecycle.references.push(...references));
}

export function nextRevision(work: MutableWork) {
  const copy = clone(work);
  copy.revision += 1;
  copy.lifecycle.revision += 1;

  return copy;
}

export function advance(
  work: MutableWork,
  phase: MutableWork['lifecycle']['phase'],
  action: string,
  context?: DocumentationVerificationContext,
) {
  const result = expectReturned(() => transitionLifecycleState(work, phase, action, context));
  expect(result).not.toBeNull();
  expect(result).toBeTypeOf('object');

  return result;
}

export function traced(work: MutableWork, prefix: string, action: string, scope = 'scope', includeSnapshot = false) {
  const trace = advance(work, 'TRACE', action);

  return add(
    trace,
    reference(trace, 'source_plan', prefix + 'source-plan'),
    reference(trace, 'acceptance_manifest', prefix + 'acceptance'),
    reference(trace, 'implementation_scope', prefix + scope),
    ...(includeSnapshot ? [reference(trace, 'scope_snapshot', prefix + 'scope-snapshot')] : []),
  );
}

export function planned(trace: MutableWork, prefix: string, action: string) {
  const plan = advance(trace, 'PLAN', action);

  return add(
    plan,
    reference(plan, 'execution_approval', prefix + 'approval', { decision: 'approved' }),
    reference(plan, 'platform_knowledge', prefix + 'knowledge'),
    reference(plan, 'implementation_policy', prefix + 'policy'),
    reference(plan, 'change_impact_pre', prefix + 'impact-pre'),
    reference(plan, 'documentation_validation', prefix ? prefix + 'docs' : 'docs-pre', { decision: 'pass' }),
  );
}

export function seal(
  work: MutableWork,
  prefix = '',
  implementation: string | null = 'implementation',
  impact = true,
  fingerprint = hash('e'),
  at = '2026-09-18T18:00:00.000Z',
) {
  return samePhase(work, (next) => {
    const binding = { implementation_fingerprint: fingerprint };
    next.lifecycle.seal = { sealed_revision: next.revision, sealed_at: at, ...binding };

    if (implementation)
      next.lifecycle.references.push(reference(next, 'implementation_result', prefix + implementation, binding));

    if (impact) next.lifecycle.references.push(reference(next, 'change_impact_post', prefix + 'impact-post', binding));
  });
}

export function reviewers(next: MutableWork, generation: number, fingerprint: string, prefix = '') {
  const suffix = generation === 2 ? '-2' : '';
  const extra = { generation, implementation_fingerprint: fingerprint, decision: 'pass' } as const;

  for (let index = 1; index <= 3; index++) {
    const reverse = prefix + 'reverse' + suffix + '-' + index;
    next.lifecycle.references.push(
      reference(next, 'review_receipt', prefix + 'review' + suffix + '-' + index, {
        ...extra,
        principal: prefix + 'reviewer' + suffix + '-' + index,
      }),
      reference(next, 'reverse_validation', reverse, {
        ...extra,
        principal: generation === 2 ? reverse : prefix + 'reverse-reviewer-' + index,
      }),
    );
  }
}

export function current(work: MutableWork, kind: LifecycleArtifactKind) {
  const item = work.lifecycle.references.find((entry) => entry.kind === kind && entry.disposition === 'current');
  expect(item).toBeDefined();

  if (!item) throw new Error('Missing current ' + kind);

  return item;
}
