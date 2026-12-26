import { expect, test } from 'bun:test';
import fc from 'fast-check';
import { assertProperty } from '../helpers/assert-property.js';
import {
  LifecycleStateError,
  transitionLifecycleState,
  type LifecycleWorkState,
} from '../../src/lifecycle/lifecycle-state.ts';

const hash = (character: string) => character.repeat(64);

function initialWork(): LifecycleWorkState {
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

test('model: only a valid trace can leave intake before evidence is attached', () => {
  type Model = { traced: boolean };

  type Real = { work: LifecycleWorkState };

  const command = fc
    .tuple(fc.constantFrom('TRACE' as const, 'PLAN' as const, 'EXECUTE' as const, 'COMPLETE' as const), fc.boolean())
    .map(([target, valid]): fc.Command<Model, Real> => ({
      check: () => true,
      toString: () => target + (valid ? '' : '-empty'),
      run(model, real) {
        const before = structuredClone(real.work);
        const move = () => transitionLifecycleState(real.work, target, valid ? ' Continue. ' : '  ');

        if (!model.traced && valid && target === 'TRACE') {
          const next = move();
          expect(real.work).toEqual(before);
          real.work = next;
          model.traced = true;
          expect(real.work.lifecycle.next_action).toBe('Continue.');
        } else {
          expect(move).toThrow(LifecycleStateError);
          expect(real.work).toEqual(before);
        }

        expect(real.work.lifecycle.phase).toBe(model.traced ? 'TRACE' : 'INTAKE');
        expect(real.work.lifecycle.revision).toBe(real.work.revision);
        expect(real.work.revision).toBe(model.traced ? 2 : 1);
      },
    }));

  assertProperty(
    fc.property(fc.commands([command], { maxCommands: 12 }), (commands) => {
      fc.modelRun(() => ({ model: { traced: false }, real: { work: initialWork() } }), commands);
    }),
    { seed: 20261220, numRuns: 64 },
  );
});
