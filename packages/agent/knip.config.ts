import type { KnipConfig } from 'knip';

const codeFiles = '**/*.{js,mjs,cjs,jsx,ts,tsx,mts,cts}';
const tests = ['tests/**/*.{test,spec}.{js,mjs,cjs,jsx,ts,tsx,mts,cts}'];

const config = {
  workspaces: {
    '.': {
      // CI installs the standalone binary from .codex/cloud-tooling.lock.json.
      ignoreBinaries: ['ast-grep'],
      // Child-process entrypoints and the source template have concrete consumers.
      entry: [
        // Invoked by the repository-owned Cloud Environment setup template.
        'tooling/agent/cloud-tooling-setup.ts',
        'tooling/agent/cloud-tooling-check.ts',
        'tooling/agent/cloud-pstack-setup.ts',
        'tooling/agent/check-documentation.ts',
        // Package coverage scripts select this child through the pinned launcher.
        'tooling/agent/run-coverage.ts',
        'tooling/agent/release-ci-source-quality.ts',
        'tooling/agent/ci-runtime-diagnostic.ts',
        'tooling/agent/controllers/forward-update-prepare.ts',
        'tooling/agent/controllers/forward-update-finalize.ts',
        'tooling/agent/controllers/forward-documentation-phase.ts',
        'tooling/agent/controllers/forward-lifecycle-clear.ts',
        'tooling/agent/combined-public-steps.ts',
        ...tests,
      ],
      project: ['tooling/agent/' + codeFiles, 'tests/agent/' + codeFiles],
    },
    'packages/agent': {
      oxlint: { config: ['oxlint.config.json', 'oxlint.anti-slop.config.json'] },
      // tsuka backs the anti-slop evaluation lane; its tooling consumer lands separately.
      ignoreDependencies: ['@pfaulabs/tsuka'],
      entry: [
        // README reproduction commands and their audit child.
        'docs/research/bun-1.4.4-api/generate-catalog.ts',
        'docs/research/bun-1.4.4-api/scan-source.ts',
        'docs/research/bun-1.4.4-api/audit-catalog.ts',
        'bin/scope.ts',
        'bin/development-controller.ts',
        // Explicit child/preload paths and compiler/declaration inputs.
        'tooling/git-quality-hooks.ts',
        'tooling/lint-hash-baseline.ts',
        'tooling/profile-workload.ts',
        'tooling/test-shard.ts',
        // Selected by the pinned test-phase scripts through the launcher.
        'tooling/gate-isolation.ts',
        'tooling/no-link-test-preload.ts',
        'tooling/quality-runtime-root.ts',
        'tooling/development-controller-qualification.ts',
        'tooling/bun-coverage-preload.ts',
        'tooling/mutation-command-runner.ts',
        'tooling/mutation-test-preload.ts',
        // Loaded by Stryker's public reporter plugin API from the config URL.
        'tooling/mutation-map-reporter.ts',
        // Fault injection is loaded by test children through explicit --preload paths.
        'tests/helpers/clean-stat-fault-preload.ts',
        'tests/helpers/project-upgrade-stop-preload.ts',
        'tests/helpers/session-authorization-rebind-child.ts',
        // Lifecycle fault children import this fixture API inside generated Bun tests.
        'tests/helpers/runtime-config-rebind-fixture.ts',
        // The preload reads this template to create per-test assertion adapters.
        'tooling/mutation-test-adapter.ts',
        // Declaration inputs consumed by the compiler and included in the package.
        'src/config/index.ts',
        // release-local loads this custody API through its createRequire boundary.
        'src/config/service-operation-custody.ts',
        ...tests,
      ],
      project: [codeFiles],
    },
    'packages/codex': {
      entry: [],
      project: [codeFiles],
    },
    'packages/powers': {
      // Windows uses attrib.exe in the filesystem fixtures.
      ignoreBinaries: ['attrib'],
      // Every product script is a manual entrypoint; the test files are entrypoints too.
      // The scratch area (.tmp) is already excluded through .gitignore.
      entry: ['scripts/*.ts', 'skills/*/scripts/*.ts', ...tests],
      project: [codeFiles],
    },
  },
} satisfies KnipConfig;

export default config;
