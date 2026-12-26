import assert from 'node:assert/strict';
import { identity } from './github-publication.ts';
import { observeNativePairReplacementFence } from '../../../../tooling/agent/release-github-publication.ts';
import { createPublishedReleaseReadClient } from '../../../../tooling/agent/release-ci-publisher.ts';

export const retirementWorkflow = '/actions/workflows/374583166';
const firstRetirementRunPage = `${retirementWorkflow}/runs?per_page=100&page=1`;
export const lastRetirementRunPage = `${retirementWorkflow}/runs?per_page=100&page=2`;

export const retirementRule = {
  id: 104,
  source_type: 'Repository',
  source: 'pomazanbohdan/vida-stack-lite',
  target: 'tag',
  enforcement: 'active',
  bypass_actors: [],
  conditions: { ref_name: { include: ['refs/tags/v0.1.6'], exclude: [] } },
  rules: [{ type: 'creation' }],
};

function completedRun(id: number) {
  return { id, workflow_id: 374583166, head_sha: identity.source_commit, status: 'completed' };
}

export function retirementProvider(
  version = identity.version,
  override?: (suffix: string) => Response | Promise<Response> | undefined,
) {
  const calls: string[] = [];

  const fetcher = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    const root = 'https://api.github.com/repos/pomazanbohdan/vida-stack-lite';
    assert.ok(url.href === root || url.href.startsWith(root + '/'));
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer fixture-read-token');
    const suffix = url.href.slice(root.length);
    calls.push(suffix);
    const replacement = override?.(suffix);

    if (replacement) return replacement;

    switch (suffix) {
      case '':
        return Response.json({
          id: 1340911900,
          full_name: 'pomazanbohdan/vida-stack-lite',
          default_branch: 'main',
          permissions: { push: true },
        });
      case retirementWorkflow:
        return Response.json({
          id: 374583166,
          path: '.github/workflows/agent-native-delivery.yml',
          state: 'disabled_manually',
        });
      case '/actions/variables/VIDA_NATIVE_CI_ENABLED':
        return Response.json({ name: 'VIDA_NATIVE_CI_ENABLED', value: 'false' });
      case '/rulesets/104':
        return Response.json({
          ...retirementRule,
          conditions: { ref_name: { include: [`refs/tags/v${version}`], exclude: [] } },
        });
      case firstRetirementRunPage: {
        const runs = Array.from({ length: 100 }, (_, offset) => completedRun(offset + 1));

        return Response.json(
          { total_count: 101, workflow_runs: runs },
          { headers: { Link: `<${root}${lastRetirementRunPage}>; rel="next"` } },
        );
      }

      case lastRetirementRunPage:
        return Response.json({
          total_count: 101,
          workflow_runs: [completedRun(101)],
        });
      case '/releases?per_page=100&page=1':
        return Response.json([{ id: 31, tag_name: 'v0.1.5', draft: false }]);
      default:
        assert.match(suffix, /^(?:\/git\/ref\/tags\/v\d+\.\d+\.\d+|\/actions\/variables\/VIDA_NATIVE_CI_ADMISSION)$/);

        return new Response(null, { status: 404 });
    }
  };

  return { calls, fetcher: Object.assign(fetcher, { preconnect: () => undefined }) };
}

const retirement = {
  operation_id: identity.operation_id,
  version: identity.version,
  pair_digest: 'e'.repeat(64),
  ruleset_id: 104,
};

function checkFence(override?: Parameters<typeof retirementProvider>[1]) {
  const { calls, fetcher } = retirementProvider(identity.version, override);
  const api = createPublishedReleaseReadClient('fixture-read-token', fetcher);

  return { calls, api, observe: (version = '0.1.7') => observeNativePairReplacementFence(api, retirement, version) };
}

export async function census() {
  const { calls, api, observe } = checkFence();
  assert.deepEqual(await observe(), {
    workflow_id: 374583166,
    run_count: 101,
    release_count: 1,
  });
  assert.equal(calls.filter((call) => call === firstRetirementRunPage).length, 1);
  assert.equal(calls.filter((call) => call === lastRetirementRunPage).length, 1);
  assert.equal(calls.filter((call) => call === '/rulesets/104').length, 2);
  assert.equal(calls.at(-1), '/rulesets/104');
  await assert.rejects(api.json('GET', firstRetirementRunPage), /GitHub pagination incomplete/);
}

export async function conflict(check: { suffix: string; reply: object; error: RegExp }) {
  const { observe } = checkFence((suffix) => (suffix === check.suffix ? Response.json(check.reply) : undefined));
  await assert.rejects(observe(), check.error);
}

export async function reactivation() {
  let reads = 0;

  const { calls, observe } = checkFence((suffix) =>
    suffix === retirementWorkflow && ++reads === 2 ? Response.json({ state: 'active' }) : undefined,
  );

  await assert.rejects(observe(retirement.version), /next patch version/);
  assert.deepEqual(calls, []);
  await assert.rejects(observe(), /workflow must be manually disabled/);
}
