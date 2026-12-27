import { expect, test } from 'bun:test';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { validateClosedConfigTransitionProof } from '../src/orchestration/delivered-work-continuation.ts';
import { requestFixture } from './helpers/delivered-work-continuation-fixture.ts';

test('a matching transition digest cannot authorize a held, malformed or ambiguously scoped fence', () => {
  const proof = requestFixture().sourceTransition;

  if (proof.status !== 'closed_config_transition_proven') throw Error('expected a closed transition');
  const { fence } = proof.transition;
  const projects = ['agent', 'project'];
  const withProjects = (projectIds: string[]) => ({ ...fence, binding: { ...fence.binding, project_ids: projectIds } });

  const check = (candidate: typeof fence) => {
    const transition = { ...proof.transition, fence: candidate };

    return validateClosedConfigTransitionProof({
      ...proof,
      transition,
      transition_digest: canonicalJsonDigest(transition),
    });
  };

  const validated = check(withProjects(projects));
  projects.reverse();
  expect(validated.transition.fence.binding.project_ids).toEqual(['agent', 'project']);

  for (const invalid of [
    { ...fence, status: 'held' as const },
    { ...fence, generation: 0 },
    { ...fence, binding: { ...fence.binding, extra: true } },
    { ...fence, token_digest: 'invalid' },
    withProjects(projects),
    withProjects(['agent', 'agent']),
    withProjects(['agent:foreign']),
  ]) {
    expect(() => check(invalid)).toThrow('closed Source transition binding is invalid');
  }

  const unsafe = { ...proof.transition, fence: { ...fence, generation: Number.MAX_SAFE_INTEGER + 1 } };
  expect(() => validateClosedConfigTransitionProof({ ...proof, transition: unsafe })).toThrow(
    /non-canonical JSON number/,
  );
  const sparse = Array<string>(2);
  sparse[1] = 'project';
  const transition = { ...proof.transition, fence: withProjects(sparse) };
  expect(() => validateClosedConfigTransitionProof({ ...proof, transition })).toThrow(/sparse array/);
});
