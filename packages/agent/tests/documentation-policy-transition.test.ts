import fc from 'fast-check';
import { assertProperty } from './helpers/assert-property.js';
import { runDocumentationPolicyTransition } from '../bin/documentation-policy-transition.ts';
import { expect, test } from 'bun:test';
import path from 'node:path';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { policy, preparedFixture } from './helpers/documentation-policy-fixture.ts';
import { prepareAuditedPolicyTransition } from './helpers/documentation-policy-cycle.ts';
import { runReconcileArtifacts } from '../bin/reconcile-artifacts.ts';
import { executeDocumentationClearFromWork } from '../src/documentation/clear.ts';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import {
  parseDocumentationPolicyTransitionEnvelope,
  verifySelectedForwardPolicyProof,
} from '../src/documentation/transition-proof.ts';
import { sha256Hex } from '../src/contracts/check-primitives.ts';
import { expectAsyncReturned, expectRejection } from './helpers/expect-rejection.ts';
import {
  documentationPolicyTransitionPath,
  documentationPolicyTransitionFence,
  validatePolicyMapAddition,
  parseDocumentationPolicyTransition,
} from '../src/documentation/policy-transition.ts';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';

const target = { ...policy, map_paths: [...policy.map_paths, 'bundle/TESTING.md'] };
const bytes = JSON.stringify;

function recordValue(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error('fixture record required');

  return value;
}

function statusOf(value: unknown): string {
  const result = recordValue(value);

  if (!isStringValue(result.status)) throw new Error('reconcile result status required');

  return result.status;
}

test('policy transition paths reject unsafe work IDs and preserve valid length boundaries', () => {
  for (const workId of ['', '../outside', 'Uppercase', 'a/b', 'a'.repeat(129)])
    expect(() => documentationPolicyTransitionPath(workId)).toThrow(
      'documentation policy transition: work identity invalid',
    );

  for (const workId of ['a', 'work.id_1-test', 'a'.repeat(128)])
    expect(documentationPolicyTransitionPath(workId)).toBe(
      `.agent/work/${workId}/documentation-policy-transition.v1.json`,
    );
});

test('policy registration accepts additive maps with every other field exact', () => {
  expect(validatePolicyMapAddition(bytes(policy), bytes(target))).toEqual(['bundle/TESTING.md']);
  const step = fc.record({ index: fc.integer({ min: 0, max: 5 }), prepend: fc.boolean() });

  assertProperty(
    fc.property(fc.array(step, { minLength: 2, maxLength: 12 }), (steps) => {
      const commands = steps.map(({ index, prepend }) => {
        const file = `docs/map-${index}.md`;

        return {
          check: () => true,
          toString: () => (prepend ? 'prepend ' : 'append ') + file,
          run(model: Set<string>, real: { map_paths: string[] }) {
            const maps = real.map_paths;
            const next = { ...policy, map_paths: prepend ? [file, ...maps] : [...maps, file] };
            const register = () => validatePolicyMapAddition(bytes({ ...policy, map_paths: maps }), bytes(next));

            if (model.has(file)) {
              expect(register).toThrow('duplicate');

              return;
            }

            expect(register()).toEqual([file]);
            model.add(file);
            real.map_paths = next.map_paths;
          },
        };
      });

      fc.modelRun(() => ({ model: new Set(policy.map_paths), real: { map_paths: [...policy.map_paths] } }), commands);
    }),
    { seed: 20261229, numRuns: 32 },
  );
});

test('policy registration rejects ownership, timestamp and relations changes', () => {
  for (const change of [{ owner: 'different' }, { updated_at: '2026-09-30T00:00:00.000Z' }, { relations: [] }])
    expect(() => validatePolicyMapAddition(bytes(policy), bytes({ ...target, ...change }))).toThrow('non-map');
});

test('policy registration rejects removal, duplicate, reorder and empty additions', () => {
  for (const maps of [[], ['docs/map.md', 'docs/map.md']])
    expect(() => validatePolicyMapAddition(bytes(policy), bytes({ ...policy, map_paths: maps }))).toThrow(
      'map removal or duplicate',
    );
  expect(() => validatePolicyMapAddition(bytes(policy), bytes(policy))).toThrow('empty addition');
  const before = { ...policy, map_paths: ['docs/a.md', 'docs/b.md'] };
  expect(() =>
    validatePolicyMapAddition(
      bytes(before),
      bytes({ ...before, map_paths: ['docs/b.md', 'docs/a.md', 'bundle/TESTING.md'] }),
    ),
  ).toThrow('order');
});

test('policy transition parser rejects unknown fields and incomplete forged closure', () => {
  expect(() =>
    parseDocumentationPolicyTransition(
      Buffer.from(
        bytes({
          schema: 'DocumentationPolicyTransition/v1',
          phase: 'applied',
          maintenance_released: true,
          unexpected: true,
        }),
      ),
    ),
  ).toThrow('schema');
});

test('public policy transition rejects a persisted malformed source admission before effects', async () => {
  const { f, baseline, args } = await preparedFixture();
  await expectAsyncReturned(() => runReconcileArtifacts(args('plan')));
  const operationPath = path.join(f.root, documentationPolicyTransitionPath(f.work));
  const original = recordValue(JSON.parse(readFileSync(operationPath, 'utf8')));
  const plan = recordValue(original.plan);
  const malformedPlan = { ...plan, source_admission: {} };
  const { operation_digest: _oldDigest, ...operationBody } = original;

  const body = {
    ...operationBody,
    plan: malformedPlan,
    plan_digest: canonicalJsonDigest(malformedPlan),
  };

  f.put(documentationPolicyTransitionPath(f.work), f.json({ ...body, operation_digest: canonicalJsonDigest(body) }));
  expect(recordValue(recordValue(JSON.parse(readFileSync(operationPath, 'utf8'))).plan).source_admission).toEqual({});
  const policyBefore = readFileSync(path.join(f.root, f.policyPath));
  const baselineBefore = readFileSync(path.join(f.root, baseline.path));
  const changelogBefore = readFileSync(path.join(f.root, f.oldPolicy.changelog_path));

  await expectRejection(runReconcileArtifacts(args('resume')), 'operation schema invalid');
  expect(readFileSync(path.join(f.root, f.policyPath))).toEqual(policyBefore);
  expect(readFileSync(path.join(f.root, baseline.path))).toEqual(baselineBefore);
  expect(readFileSync(path.join(f.root, f.oldPolicy.changelog_path))).toEqual(changelogBefore);
}, 30000);

test('policy resume and restore reject a copied baseline before taking the fence', async () => {
  const { f, baseline, args, before } = await preparedFixture();
  await runReconcileArtifacts(args('plan'));
  const file = documentationPolicyTransitionPath(f.work);
  const original = parseDocumentationPolicyTransition(readFileSync(path.join(f.root, file)));
  const baseline_path = baseline.path.replace('0001', '0002');
  f.put(baseline_path, before);
  const plan = { ...original.plan, baseline_path };
  const rebound = { ...plan, fence_binding: documentationPolicyTransitionFence(plan) };
  const { operation_digest: _digest, ...operation } = original;
  const body = { ...operation, plan: rebound, plan_digest: canonicalJsonDigest(rebound) };
  const saved = f.json({ ...body, operation_digest: canonicalJsonDigest(body) });
  f.put(file, saved);

  for (const mode of ['resume', 'restore']) {
    await expectRejection(runDocumentationPolicyTransition(args(mode)), 'baseline cycle differs');
    expect(readFileSync(path.join(f.root, file), 'utf8')).toBe(saved);
  }
}, 30000);

test('restore checks the actual closeout in a work directory containing baseline', async () => {
  const { f, args } = await preparedFixture();
  await runReconcileArtifacts(args('plan'));
  await runReconcileArtifacts(args('apply'));
  const closeout = `.agent/work/${f.work}/documentation-closeout-0001.v1.json`;
  f.put(closeout, 'occupied');
  await expectRejection(runReconcileArtifacts(args('restore')), 'closeout exists');
  expect(readFileSync(path.join(f.root, closeout), 'utf8')).toBe('occupied');
  unlinkSync(path.join(f.root, closeout));
  expect(statusOf(await runReconcileArtifacts(args('restore')))).toBe('abandoned_no_effect');
  const operation = readFileSync(path.join(f.root, documentationPolicyTransitionPath(f.work)));
  expect(parseDocumentationPolicyTransition(operation).maintenance_released).toBe(true);
  expect(statusOf(await runReconcileArtifacts(args('restore')))).toBe('abandoned_no_effect');
  expect(readFileSync(path.join(f.root, documentationPolicyTransitionPath(f.work)))).toEqual(operation);
}, 30000);

test('public policy transition denies forward overlay inspection without sealed admission', async () => {
  const { f, args } = await preparedFixture();
  f.put('.agent/cutover/fixture-parent/maintenance-lock.v1.json', f.json({ schema: 'occupied-overlay-fixture' }));
  const database = readFileSync(path.join(f.root, '.agent/work/session-handoff.v1.sqlite'));
  const policyBefore = readFileSync(path.join(f.root, f.policyPath));

  await expectRejection(runReconcileArtifacts(args('inspect')), 'sealed administrative admission');
  expect(readFileSync(path.join(f.root, '.agent/work/session-handoff.v1.sqlite'))).toEqual(database);
  expect(readFileSync(path.join(f.root, f.policyPath))).toEqual(policyBefore);
  expect(existsSync(path.join(f.root, documentationPolicyTransitionPath(f.work)))).toBe(false);
});

function checkForwardLeaf(input: Parameters<typeof verifySelectedForwardPolicyProof>[0]) {
  const { operation_digest: _digest, ...body } = parseDocumentationPolicyTransitionEnvelope(input.operationBytes);
  const { old_policy_bytes: before, target_policy_bytes: after, added_maps: maps } = body.plan;

  if (!isStringValue(before) || !isStringValue(after) || maps.length !== 1)
    throw new Error('expected one map registration');

  const change = {
    path: String(body.plan.policy_path),
    old_sha256: sha256Hex(before),
    new_sha256: sha256Hex(after),
    old_size: Buffer.byteLength(before),
    new_size: Buffer.byteLength(after),
  };

  const source_admission = {
    operation_id: input.operationId,
    payload_root: 'fixture-parent',
    parent_selector_sha256: input.parentSelectorDigest,
    parent_manifest_sha256: input.parentManifestDigest,
    successor_manifest_sha256: input.successorManifestDigest,
    intent_sha256: input.intentDigest,
    authorization_sha256: input.authorizationDigest,
    target_path: change.path,
    target_sha256: change.new_sha256,
  };

  const admitted = { ...body.plan, source_admission };
  const plan = { ...admitted, fence_binding: documentationPolicyTransitionFence(admitted) };
  const applied = { ...body, plan, plan_digest: canonicalJsonDigest(plan) };
  const operationBytes = Buffer.from(JSON.stringify({ ...applied, operation_digest: canonicalJsonDigest(applied) }));
  const map = maps[0]!;
  const proof = { ...input, operationBytes, priorFiles: maps, successorFiles: maps, changes: [change] };
  expect(verifySelectedForwardPolicyProof(proof)).toBe(change.path);
  expect(() => verifySelectedForwardPolicyProof({ ...proof, successorFiles: [] })).toThrow('added map preimage');

  for (const successor of [
    { ...map, size: map.size + 1 },
    { ...map, sha256: sha256Hex('changed') },
  ]) {
    expect(() => verifySelectedForwardPolicyProof({ ...proof, successorFiles: [successor] })).toThrow(
      'added map successor',
    );
  }
}

test('public policy transition preserves genuine baseline and completes one audited cycle', async () => {
  const { f, baseline, input, args } = await prepareAuditedPolicyTransition();
  expect((await executeDocumentationClearFromWork(input, 'verify')).status).toBe('verified');
  const operationPath = path.join(f.root, documentationPolicyTransitionPath(f.work));
  const operationBytes = readFileSync(operationPath);
  const operation = recordValue(JSON.parse(operationBytes.toString('utf8')));
  const plan = recordValue(operation.plan);
  expect(operation).toMatchObject({ phase: 'applied', maintenance_released: true });
  expect(plan.source_admission).toBeNull();
  const closeout = recordValue(operation.closeout);

  if (!isStringValue(closeout.path)) throw new Error('fixture closeout path required');
  const baselineBytes = readFileSync(path.join(f.root, baseline.path));
  const closeoutBytes = readFileSync(path.join(f.root, closeout.path));
  const scopeBytes = readFileSync(path.join(f.root, '.agent/work', f.work, 'scope.json'));

  if (!isStringValue(plan.bundle_digest) || !isStringValue(plan.target_policy_bytes))
    throw new Error('fixture plan digests required');
  const parentManifestDigest = plan.bundle_digest;

  const proof = {
    operationBytes,
    baselineBytes,
    closeoutBytes,
    changelogBytes: readFileSync(path.join(f.root, f.oldPolicy.changelog_path)),
    scopeBytes,
    priorFiles: [],
    successorFiles: [],
    operationId: String(plan.operation_id),
    parentSelectorDigest: String(plan.selector_digest),
    parentManifestDigest,
    successorManifestDigest: canonicalJsonDigest(plan.target_policy_bytes),
    intentDigest: canonicalJsonDigest(plan),
    authorizationDigest: canonicalJsonDigest(scopeBytes.toString('utf8')),
    changes: [],
  };

  expect(() => verifySelectedForwardPolicyProof(proof)).toThrow(
    'selected policy leaf has no applied transition closure',
  );
  checkForwardLeaf(proof);
  await expectRejection(runReconcileArtifacts(args('restore')), 'rollback');
}, 30000);

const interruptedPhases = ['fence_acquired', 'events_frozen', 'events_published', 'applied', 'released'] as const;

for (const phase of interruptedPhases) {
  test(`public policy transition resumes interruption at ${phase} without duplicate lineage`, async () => {
    const fixture = await preparedFixture();
    const { f, input, baseline, before, targetPolicy, args } = fixture;
    await expectAsyncReturned(() => runReconcileArtifacts(args('plan')));

    const fault = {
      onPhase: (actual: string): void => {
        if (actual === phase) throw Error('fixture interruption');
      },
    };

    if (phase === 'fence_acquired') {
      await Promise.resolve(
        expect(runReconcileArtifacts(args('apply'), fault)).rejects.toThrow('fixture interruption'),
      );
      expect(statusOf(await expectAsyncReturned(() => runReconcileArtifacts(args('resume'))))).toBe(
        'author_policy_required',
      );
      f.put(f.policyPath, targetPolicy);
    } else {
      await expectAsyncReturned(() => runReconcileArtifacts(args('apply')));
      f.put(f.policyPath, targetPolicy);
      await Promise.resolve(
        expect(runReconcileArtifacts(args('resume'), fault)).rejects.toThrow('fixture interruption'),
      );
    }

    if (phase === 'events_published') await rejectForgedPhase(fixture);
    expect(statusOf(await expectAsyncReturned(() => runReconcileArtifacts(args('resume'))))).toBe('applied');
    const lineage = readFileSync(path.join(f.root, f.oldPolicy.changelog_path), 'utf8');
    expect(lineage.trim().split('\n')).toHaveLength(1);

    if (phase === 'events_published') await rejectForgedReferences(fixture);
    expect((await executeDocumentationClearFromWork(input, 'verify')).status).toBe('verified');
    expect(readFileSync(path.join(f.root, baseline.path)).equals(before)).toBe(true);
  }, 30000);
}

type TransitionFixture = Awaited<ReturnType<typeof preparedFixture>>;

async function rejectForgedPhase({ f, input }: TransitionFixture) {
  const file = documentationPolicyTransitionPath(f.work),
    original = readFileSync(path.join(f.root, file), 'utf8');

  const forged = recordValue(JSON.parse(original));
  forged.phase = 'applied';
  forged.maintenance_released = true;
  delete forged.operation_digest;
  forged.operation_digest = canonicalJsonDigest(forged);
  f.put(file, f.json(forged));
  await Promise.resolve(
    expect(executeDocumentationClearFromWork(input, 'closeout')).rejects.toThrow('closeout reference'),
  );
  f.put(file, original);
}

async function rejectForgedReferences({ f, input }: TransitionFixture) {
  const file = documentationPolicyTransitionPath(f.work);
  const applied = readFileSync(path.join(f.root, file), 'utf8');

  const mutations: ((record: Record<string, unknown>) => void)[] = [
    (record) => {
      if (!Array.isArray(record.events)) throw new Error('fixture events required');
      const event = recordValue(record.events[0]);

      if (!isStringValue(event.bytes)) throw new Error('fixture event bytes required');
      event.bytes = event.bytes.replace('finalize', 'init');
    },
    (record) => {
      const closeout = recordValue(record.closeout);

      if (!isStringValue(closeout.sha256)) throw new Error('fixture closeout digest required');
      closeout.sha256 = '0'.repeat(64);
    },
  ];

  for (const mutation of mutations) {
    const record = recordValue(JSON.parse(applied));
    mutation(record);
    expect(record).not.toEqual(JSON.parse(applied));
    delete record.operation_digest;
    record.operation_digest = canonicalJsonDigest(record);
    f.put(file, f.json(record));
    await Promise.resolve(expect(executeDocumentationClearFromWork(input, 'verify')).rejects.toThrow());
  }

  const altered = recordValue(JSON.parse(applied));

  if (!Array.isArray(altered.events)) throw new Error('fixture events required');
  const entry = recordValue(altered.events[0]);
  const event = recordValue(JSON.parse(String(entry.bytes)));
  const lineage = readFileSync(path.join(f.root, f.oldPolicy.changelog_path), 'utf8');
  const replacement = JSON.stringify({ ...event, document_id: 'other-document' }) + '\n';
  f.put(f.oldPolicy.changelog_path, lineage.replace(String(entry.bytes), replacement));
  entry.bytes = replacement;
  delete altered.operation_digest;
  f.put(file, f.json({ ...altered, operation_digest: canonicalJsonDigest(altered) }));
  await expectRejection(executeDocumentationClearFromWork(input, 'verify'), 'event binding differs');
  f.put(f.oldPolicy.changelog_path, lineage);
  f.put(file, applied);
}

test('public policy planning denies an extra or substituted map outside exact scope', async () => {
  const { f, targetPath, args } = await preparedFixture();
  const additions: string[][] = [['docs/unapproved.md'], ['vida-agent/TESTING.md', 'docs/unapproved.md']];

  for (const paths of additions) {
    f.put(targetPath, f.json({ ...f.oldPolicy, map_paths: [...f.oldPolicy.map_paths, ...paths] }));
    await Promise.resolve(
      expect(runReconcileArtifacts(args('plan'))).rejects.toThrow('exact accepted documentation scope'),
    );
    expect(existsSync(path.join(f.root, documentationPolicyTransitionPath(f.work)))).toBe(false);
  }
}, 30000);

test('public policy planning rejects caller or instruction identity drift before writing its operation', async () => {
  const { f, baseline, args } = await preparedFixture();
  const operationPath = path.join(f.root, documentationPolicyTransitionPath(f.work));
  expect(existsSync(operationPath)).toBe(false);
  const policyBytes = readFileSync(path.join(f.root, f.policyPath));
  const changelogBytes = readFileSync(path.join(f.root, f.oldPolicy.changelog_path));
  const baselineBytes = readFileSync(path.join(f.root, baseline.path));

  for (const [option, wrongValue] of [
    ['--actor', 'project:foreign-caller'],
    ['--instruction-ref', 'TEST SETUP: foreign pointer'],
  ] as const) {
    const invocation = args('plan');
    const optionIndex = invocation.indexOf(option);

    if (optionIndex < 0 || invocation[optionIndex + 1] === undefined)
      throw new Error(`fixture invocation omitted ${option}`);
    invocation[optionIndex + 1] = wrongValue;
    await expectRejection(
      runReconcileArtifacts(invocation),
      'documentation policy transition: actual source scope/attribution differs',
    );
    expect(existsSync(operationPath)).toBe(false);
    expect(readFileSync(path.join(f.root, f.policyPath))).toEqual(policyBytes);
    expect(readFileSync(path.join(f.root, f.oldPolicy.changelog_path))).toEqual(changelogBytes);
    expect(readFileSync(path.join(f.root, baseline.path))).toEqual(baselineBytes);
  }
});

test('public policy planning rejects foreign baseline identity fields before writing its operation', async () => {
  const { f, baseline, args } = await preparedFixture();
  const baselineBytes = readFileSync(path.join(f.root, baseline.path));
  const baselineRecord = recordValue(JSON.parse(baselineBytes.toString('utf8')));
  const operationPath = path.join(f.root, documentationPolicyTransitionPath(f.work));

  for (const alias of [baseline.path.replace('fixture.', 'fixtureX'), baseline.path.replace('0001', '0002')]) {
    f.put(alias, baselineBytes);
    const request = args('plan').map((arg) => (arg === baseline.path ? alias : arg));
    await expectRejection(runReconcileArtifacts(request), /baseline/);
    expect(existsSync(operationPath)).toBe(false);
  }

  for (const [key, foreign] of [
    ['repository_id', 'foreign-repository'],
    ['project_id', 'foreign-project'],
    ['policy_id', 'foreign-policy'],
  ] as const) {
    const { digest: _digest, ...body } = baselineRecord;
    const forgedBody = { ...body, [key]: foreign };
    f.put(baseline.path, f.json({ ...forgedBody, digest: canonicalJsonDigest(forgedBody) }));
    await Promise.resolve(
      expect(runReconcileArtifacts(args('plan'))).rejects.toThrow(
        key === 'policy_id'
          ? 'documentation policy transition: policy schema/path/baseline differs'
          : 'documentation policy transition: baseline is not current actual authorized scope',
      ),
    );
    expect(existsSync(operationPath)).toBe(false);
    f.put(baseline.path, baselineBytes);
  }
}, 30000);
