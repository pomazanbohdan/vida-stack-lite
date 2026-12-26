import { test } from 'bun:test';
import * as capture from './helpers/contour-progress-capture.ts';
import * as native from './helpers/contour-progress-native.ts';
import * as run from './helpers/contour-progress-run.ts';
import * as evolution from './helpers/contour-progress-evolution.ts';
import * as history from './helpers/contour-progress-history.ts';
import * as projection from './helpers/contour-progress-projection.ts';
import * as scoped from './helpers/contour-progress-scoped.ts';
import * as snapshot from './helpers/contour-progress-snapshot.ts';
import * as fuzz from './helpers/contour-progress-fuzz.ts';

test.each([
  ...Object.entries(capture.cases),
  ...Object.entries(native.cases),
  ...Object.entries(run.cases),
  ...Object.entries(evolution.cases),
  ...Object.entries(history.cases),
  ...Object.entries(projection.cases),
  ...Object.entries(scoped.cases),
  ...Object.entries(snapshot.cases),
  ...Object.entries(fuzz.cases),
])('%s', (_name, check) => check());

test.each([
  'missing native',
  'partial native',
  'unknown native',
  'legacy native',
  'coverage hash',
  'manifest hash',
  'tools',
  'tests',
  'module',
  'selection',
  'function',
  'branch',
  'uncovered',
  'empty data',
  'numeric NA',
])('reviewed data-only closure rejects incompatible %s evidence', native.incompatible);

test.each(['PASS', 'FAIL', 'UNKNOWN', 'BLOCKED'])(
  'coverage-run imports the bound pair and preserves actual %s operation status',
  run.importPair,
);

test.each(['missing', 'schema', 'run', 'contour', 'source', 'tests', 'tools', 'selection', 'unsafe'])(
  'coverage-run rejects %s binding before publication',
  run.reject,
);

test.each(['v3', 'v4'] as const)('paired scoped CRAP %s compares split-source current identities', run.split);

test.each([
  'missing-field',
  'malformed-list',
  'missing-edge',
  'duplicate',
  'foreign',
  'wrong-owner',
  'removed-owner',
  'surplus',
  'extra-field',
  'inherited-field',
  'cap-transfer',
  'uncovered',
  'legacy-version',
] as const)('v4 projection rejects %s cross-role proof', evolution.crossRoleFailure);

test.each([
  'duplicate-edge',
  'foreign-edge',
  'missing-pair',
  'cap-transfer',
  'duplicate-function',
  'missing-kind',
  'missing-reuses',
  'extra-field',
] as const)('v3 rejects %s proof claims', evolution.claim);

test.each([
  'missing-new',
  'missing-removed',
  'mapped-new',
  'mapped-removed',
  'duplicate-inventory',
  'downgrade',
] as const)('v3 rejects %s source disposition', evolution.invalidDisposition);

test.each([
  'missing',
  'duplicate',
  'foreign',
  'same-identity',
  'wrong-successor',
  'no-adapter',
  'uncapped-adapter',
  'extra-field',
] as const)('v3 rejects %s adapter identity reuse', evolution.reuse);

test.each(['coverage-run', 'source', 'test', 'tool', 'closure', 'functions'] as const)(
  'scoped frozen CRAP with mismatched %s cannot complete a local triple',
  projection.mismatch,
);

test.each(['coverage_report_sha256', 'manifest_sha256'] as const)(
  'same-run frozen CRAP cannot bind to measured coverage with a different %s',
  run.hashMismatch,
);

test.each([
  'new-original-field',
  'removed-current-field',
  'budget-bound',
  'non-integer-complexity',
  'non-integer-original-complexity',
  'non-integer-budget',
  'nonpositive-crap-budget',
  'nonfinite-crap',
  'crap-budget-bound',
  'retained-crap-mismatch',
  'new-crap-mismatch',
  'new-cap-too-high',
  'new-crap-cap-too-high',
  'new-cap-noninteger',
  'incomplete-coverage',
  'source-map',
  'source-overlap',
  'function-overlap',
  'shared-identity-reset',
  'short-rationale',
] as const)('v2 rejects %s', scoped.reject);

test.each(['malformed', 'global-claim', 'selection-mode'] as const)(
  'scoped CRAP %s metadata is rejected instead of becoming frozen evidence',
  scoped.metadata,
);

test.each(['source', 'test', 'tool', 'missing-test', 'missing-tool', 'dependency'] as const)(
  'incompatible %s closure cannot assemble a synthetic maximum',
  projection.closure,
);

test.each(['timeout', 'signal', 'output', 'custody', 'runtime', 'survivor', 'provenance'] as const)(
  'later %s does not erase a historical maximum or count as a confirmed kill',
  projection.later,
);

test.each(['FAIL', 'UNKNOWN', 'BLOCKED'])(
  'parent %s has no metrics and cannot overwrite a numeric observation',
  projection.parent,
);

test.each(['schema', 'static', 'foreign', 'duplicate', 'inventory', 'counter', 'date', 'digest'] as const)(
  'rejects malformed %s without replacing previous observations',
  projection.malformed,
);
