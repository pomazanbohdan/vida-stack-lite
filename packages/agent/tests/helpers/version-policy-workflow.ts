import { assertCacheReceipts } from './cache-receipts.ts';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { selectedBunPin } from './version-policy-fixtures.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { z } from 'zod';

const strings = z
  .record(z.string(), z.unknown())
  .transform((record) =>
    Object.fromEntries(Object.entries(record).filter((entry): entry is [string, string] => isStringValue(entry[1]))),
  );

const text = z.string().optional();

const step = z.object({
  uses: text,
  id: text,
  name: text,
  run: text,
  env: strings.optional(),
  with: strings.optional(),
});

const jobSchema = z.object({ if: text, env: strings.optional(), steps: z.array(step) });
const workflowSchema = z.object({ env: strings, jobs: z.record(z.string(), jobSchema) });

export function checkNativeDelivery() {
  const sourceRoot = path.resolve(import.meta.dirname, '../../../..');

  const workflow = workflowSchema.parse(
    Bun.YAML.parse(readFileSync(path.join(sourceRoot, '.github/workflows/agent-native-delivery.yml'), 'utf8')),
  );

  for (const stem of ['tooling/agent/release-assurance', 'tooling/agent/controllers/forward-review-proof']) {
    assert.ok(lstatSync(path.join(sourceRoot, stem + '.ts')).isFile());
    assert.ok(!existsSync(path.join(sourceRoot, stem + '.mjs')));
  }

  for (const [key, input] of [
    ['CI_REQUEST', 'request'],
    ['CI_REQUEST_LINUX', 'request_linux'],
    ['CI_SOURCE_COMMIT', 'source_commit'],
    ['CI_PUBLICATION', 'publish'],
    ['CI_DIAGNOSE_RUNTIME', 'diagnose_runtime'],
  ] as const) {
    assert.equal(workflow.env[key], '${{ inputs.' + input + ' }}');

    for (const job of Object.values(workflow.jobs)) assert.equal(job.env?.[key], undefined);
  }

  assert.equal(workflow.env.VIDA_NATIVE_CI_ADMISSION, '${{ vars.VIDA_NATIVE_CI_ADMISSION }}');

  for (const [name, job] of Object.entries(workflow.jobs)) {
    if (name === 'external-linux-install') {
      assert.match(job.if ?? '', /needs\.publish\.result == 'success'/);
      continue;
    }

    assert.match(job.if ?? '', /vars\.VIDA_NATIVE_CI_ENABLED == 'false'/);
    assert.match(job.if ?? '', /vars\.VIDA_NATIVE_CI_ADMISSION != ''/);
    const selection = job.steps.find((step) => step.name === 'selected-source')?.run ?? '';
    const approval = selection.indexOf("throw 'Dispatch approval differs'");
    assert.ok(approval >= 0 && approval < selection.indexOf('Out-File'));
  }

  checkCaches(workflow.jobs);
}

function checkPublisher(jobs: z.infer<typeof workflowSchema>['jobs']) {
  const publisher = jobs.publish?.steps;
  assert.ok(publisher);
  const restored = publisher.find((step) => step.id === 'bun-dependency-cache');
  const deps = publisher.find((step) => step.name === 'publisher-dependencies');
  const checked = publisher.find((step) => step.name === 'validate-dependency-cache');
  assert.ok(restored?.with && deps?.run && checked?.run);
  assert.ok(
    publisher.indexOf(restored) >= 0 &&
      publisher.indexOf(restored) < publisher.indexOf(checked) &&
      publisher.indexOf(checked) < publisher.indexOf(deps),
  );
  assert.match(deps.run, /bun install --frozen-lockfile --ignore-scripts/);
  assert.ok(!publisher.some((step) => step.id === 'save-bun-dependency-cache'));
  assert.equal(restored.with['restore-keys'], undefined);
  assert.equal(restored.uses, 'actions/cache/restore@55cc8345863c7cc4c66a329aec7e433d2d1c52a9');
  assert.ok(
    checked.run.includes(
      "$env:GITHUB_JOB -ceq 'publish' -and $env:CACHE_MATCHED_KEY -and $env:CACHE_MATCHED_KEY -cne $env:CACHE_PRIMARY_KEY",
    ),
  );

  return { checked, restored, cacheInputs: restored.with };
}

function checkCaches(jobs: z.infer<typeof workflowSchema>['jobs']) {
  const { checked, restored, cacheInputs } = checkPublisher(jobs);

  for (const job of ['native-windows-x64', 'native-linux-x64', 'release-assurance', 'diagnose-public-cli-runtime']) {
    const steps = jobs[job]?.steps;
    assert.ok(steps);
    const cache = steps.find((step) => step.id === 'bun-dependency-cache');
    const install = steps.find((step) => step.name === 'isolated-source');
    const save = steps.find((step) => step.id === 'save-bun-dependency-cache');
    const evidence = steps.find((step) => step.name === 'require-bun-dependency-cache-evidence');
    const check = steps.find((step) => step.name === 'validate-dependency-cache');
    assert.ok(cache?.with && install?.run && save?.with && evidence?.run && check?.run);
    assert.deepEqual(check, checked);
    assert.equal(cache.uses, restored.uses);
    assert.ok(
      steps.indexOf(cache) < steps.indexOf(check) &&
        steps.indexOf(check) < steps.indexOf(install) &&
        steps.indexOf(install) < steps.indexOf(save),
    );
    assert.equal(cacheInputs.key, cache.with.key);
    assert.equal(cacheInputs.path, cache.with.path);
    const keyTemplate = cache.with.key;
    assert.ok(keyTemplate && cache.with['restore-keys']);
    const restoreTemplate = cache.with['restore-keys'].trim();

    const hashExpression =
      "${{ hashFiles('packages/agent/.bun-version', 'packages/agent/bun.lock', 'packages/agent/bunfig.toml') }}";

    assert.equal(keyTemplate, `${restoreTemplate}${hashExpression}`);
    assert.equal(cache.with.path, '${{ runner.temp }}/vida-bun-install-cache');
    assert.equal(save.with.path, cache.with.path);
    assert.equal(save.with.key, '${{ steps.bun-dependency-cache.outputs.cache-primary-key }}');
    assert.ok(check.env, 'guard must receive cache restore outputs');
    assert.equal(check.env.CACHE_PRIMARY_KEY, '${{ steps.bun-dependency-cache.outputs.cache-primary-key }}');
    assert.equal(check.env.CACHE_MATCHED_KEY, '${{ steps.bun-dependency-cache.outputs.cache-matched-key }}');
    assert.equal(check.env.CACHE_HIT, '${{ steps.bun-dependency-cache.outputs.cache-hit }}');
    const guard = check.run.indexOf("throw 'Restored dependency cache key is invalid'");
    const lockInstall = install.run.indexOf('bun install --frozen-lockfile');
    const trackedSource = install.run.indexOf('git -C $env:GITHUB_WORKSPACE ls-files -z');
    assert.ok(guard >= 0 && lockInstall >= 0 && lockInstall < trackedSource);
    const copy = install.run.slice(trackedSource);
    assert.match(copy, /foreach \(\$file in \$tracked\.Split\(\[char\[\]\]@\(\[char\]0\)/u);
    const copyFile = copy.indexOf('[IO.File]::Copy($source, $target, $false)');

    for (const refusal of [
      'Tracked Source inventory unavailable',
      'Unsafe tracked Source path',
      'Non-regular declared Source',
    ]) {
      const refusalIndex = copy.indexOf(`throw '${refusal}'`);
      assert.ok(refusalIndex >= 0 && refusalIndex < copyFile);
    }

    assert.doesNotMatch(install.run, /(?:release-assurance|forward-review-proof)\.mjs/u);
    assert.match(check.run, /\$env:CACHE_PRIMARY_KEY -cnotmatch \$cacheKeyPattern/);
    assert.match(check.run, /\$env:CACHE_MATCHED_KEY -cnotmatch \$cacheKeyPattern/);
    assert.ok(
      check.run.includes(
        "$cacheNamespace = 'vida-bun-install-v1-' + $env:RUNNER_OS + '-' + $env:RUNNER_ARCH + '-release4-bun-' + $pin + '-'",
      ),
    );
    assert.ok(check.run.includes("$cacheKeyPattern = '^' + [regex]::Escape($cacheNamespace) + '[a-f0-9]{64}$'"));
    assert.ok(check.run.includes("$cacheHit -ceq 'true' -and $env:CACHE_MATCHED_KEY -cne $env:CACHE_PRIMARY_KEY"));
    assert.match(evidence.run, /\$keyPattern = '\^vida-bun-install-v1-\[A-Za-z0-9_-\]\+-release4-bun-'/);

    assertCacheReceipts(keyTemplate, restoreTemplate, hashExpression, selectedBunPin);
  }
}
