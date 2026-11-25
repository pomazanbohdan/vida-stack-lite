import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createAlgorithmDecisionOffer, sealAlgorithmDecision, sealAlgorithmDecisionOffer } from '../scripts/algorithm-delegation.ts';
import { capturePacket, checkDecomposition, describeOneOffH1Decision, locateSpan, sourceInputDigest, verifyArtifact, sealArtifact, verifyPreparedPacket, evaluateAdmission, reconcileAdmissionAtRoot, readEligibleSource, type PacketContext } from '../scripts/source-packets.ts';
import { fixtureAdmission, fixtureEligibility, fixtureSpec } from './source-packet-fixture.ts';

const roots: string[] = [];
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
async function tempRoot(prefix: string) { const root = await mkdtemp(join(tmpdir(), prefix)); roots.push(root); return root; }
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixture(bytes: Uint8Array = Buffer.from('\uFEFFa😀e\u0301\r\nb\rc\n'), captureFn = capturePacket) {
  const root = await mkdtemp(join(tmpdir(), 'vp-packet-')); roots.push(root);
  await writeFile(join(root, 'source.md'), bytes);
  const source = { donor: 'fixture', pinnedRevision: 'a'.repeat(40), canonicalCarrierPath: 'source.md', rawSha256: hash(bytes), rawBytes: bytes.length };
  return { root, source, capture: await captureFn(source, root) };
}
test('capture retains BOM, every newline and scalar/byte coordinates', async () => {
  const { capture } = await fixture();
  expect(capture.input.schema).toBe('scratch-markdown-input/v1');
  expect(capture.input.source.lines.map(line => [line.text, line.length])).toEqual([['\uFEFFa😀e\u0301', 5], ['b', 1], ['c', 1], ['', 0]]);
  expect(locateSpan(capture, 1, 2, 3)).toEqual({ text: '😀', byteStart: 4, byteEnd: 8 });
  expect(locateSpan(capture, 2, 0, 1)).toEqual({ text: 'b', byteStart: 13, byteEnd: 14 });
  expect(() => locateSpan(capture, 1, 0, 6)).toThrow();
  expect(() => locateSpan(capture, 0, 0, 1)).toThrow();
});
test('rejects malformed UTF-8, stale identity and traversal before capture', async () => {
  await expect(fixture(Uint8Array.from([0xc0, 0xaf]))).rejects.toThrow();
  const { root, source } = await fixture();
  await expect(capturePacket({ ...source, rawSha256: '0'.repeat(64) }, root)).rejects.toThrow();
  await expect(capturePacket({ ...source, canonicalCarrierPath: '../source.md' }, root)).rejects.toThrow();
});
test('decision validation preserves held roles and rejects gaps, invalid links and scalar bounds', async () => {
  const { capture } = await fixture(Buffer.from('Keep 😀.\n'));
  const decisions = { schema: 'scratch-markdown-decisions/v1', sourceSha256: capture.source.rawSha256, admission: false, canonicalIds: null, rightsLineage: 'HOLD', units: [{ id: 'u1', tier: 'H1', meaning: 'Keep 😀.', conditions: [], alternatives: [], note: 'Literal fixture.' }], spans: [{ line: 1, start: 0, end: 7, role: 'held', unitIds: ['u1'], reason: 'Unadmitted fixture.' }] };
  expect(checkDecomposition(capture, decisions)).toMatchObject({ status: 'PASS_MECHANICAL_ONLY', units: 1, spans: 1, admission: false });
  expect(() => checkDecomposition(capture, { ...decisions, spans: [] })).toThrow();
  expect(() => checkDecomposition(capture, { ...decisions, spans: [{ ...decisions.spans[0], end: 8 }] })).toThrow();
  expect(() => checkDecomposition(capture, { ...decisions, admission: true })).toThrow();
  expect(() => checkDecomposition(capture, { ...decisions, spans: [{ ...decisions.spans[0], unitIds: ['absent'] }] })).toThrow();
});
test('artifacts are sealed once and stale bytes fail verification', async () => {
  const { root } = await fixture();
  const ref = await sealArtifact(root, 'evidence.json', { held: true });
  expect(JSON.parse((await verifyArtifact(root, ref)).toString('utf8'))).toEqual({ held: true });
  await expect(sealArtifact(root, 'evidence.json', { held: false })).rejects.toThrow();
  await writeFile(join(root, 'evidence.json'), '{}');
  await expect(verifyArtifact(root, ref)).rejects.toThrow();
  await expect(verifyArtifact(root, { ...ref, path: '../evidence.json' })).rejects.toThrow();
  expect((await readFile(join(root, 'evidence.json'), 'utf8'))).toBe('{}');
});

async function preparedFixture(captureFn = capturePacket) {
  const { root, source, capture } = await fixture(Buffer.from('Keep.\n'), captureFn);
  const captured = await sealArtifact(root, 'capture.json', capture);
  const decisions = await sealArtifact(root, 'decisions.json', { schema: 'scratch-markdown-decisions/v1', sourceSha256: source.rawSha256, admission: false, canonicalIds: null, rightsLineage: 'HOLD', units: [{ id: 'u1', tier: 'H1', meaning: 'Keep.', conditions: [], alternatives: [], note: 'Fixture.' }], spans: [{ line: 1, start: 0, end: 5, role: 'held', unitIds: ['u1'], reason: 'Fixture.' }] });
  const scope = await sealArtifact(root, 'scope.json', { fixture: true });
  const checker = await sealArtifact(root, 'checker.json', { fixture: 'not native execution proof' });
  const configuration = await sealArtifact(root, 'configuration.json', { fixture: true });
  const selection = await sealArtifact(root, 'selection.json', { schema: 'VPSourceSelection/v1', source, scope, domain: 'product', disposition: 'selected', rationale: 'Synthetic selection fixture.', previousDisposition: 'excluded', previousReason: 'Old domain boundary.', exclusion: 'none', unitIds: ['u1'] });
  const stdout = await sealArtifact(root, 'stdout.json', { status: 'PASS_MECHANICAL_ONLY', sourceSha256: source.rawSha256 });
  await writeFile(join(root, 'stderr.txt'), '');
  const stderr = { path: 'stderr.txt', sha256: hash(Buffer.from('')) };
  const receipt = await sealArtifact(root, 'check.json', { schema: 'VPSourceCheck/v1', captureSha256: captured.sha256, decisionsSha256: decisions.sha256, checker, runtimeSha256: capture.runtime.sha256, configuration, command: [process.execPath, checker.path, captured.path, decisions.path], exitCode: 0, stdout, stderr });
  const review = await sealArtifact(root, 'review.json', { schema: 'VPSourceReview/v1', source, inputSha256: sourceInputDigest(capture), decisionsSha256: decisions.sha256, scopeSha256: scope.sha256, scope: 'full', unitIds: ['u1'], verdict: 'READY', actor: 'model:fixture-reviewer', pointer: 'fixture:independent-review' });
  const spec = await sealArtifact(root, 'spec.json', { fixture: 'proposal, not an admitted instruction' });
  const packet = { schema: 'VPSourcePacket/v1', capture: captured, decisions, selection, check: receipt, reviews: [review], specs: [{ artifact: spec, unitIds: ['u1'] }] };
  const packetRef = await sealArtifact(root, 'packet.json', packet);
  const context: PacketContext = { evidenceRoot: root, sourceRoot: root, allowedSources: [source], scope, checker, configuration };
  const gates = {} as Record<'fidelity' | 'rights' | 'admission', { path: string; sha256: string }>;
  for (const kind of ['fidelity', 'rights', 'admission'] as const) {
    gates[kind] = await sealArtifact(root, `${kind}.json`, { schema: 'VPHumanSourceGate/v1', kind, verdict: kind === 'rights' ? 'cleared' : kind === 'fidelity' ? 'human-approved' : 'owner-admitted', source, inputSha256: sourceInputDigest(capture), decisionsSha256: decisions.sha256, scopeSha256: scope.sha256, unitIds: ['u1'], specs: [spec], actor: 'human:fixture-owner', pointer: `fixture:${kind}` });
  }
  return { root, source, packet, packetRef, context, gates, spec };
}
test('prepared packet refuses extracted artifact helper drift without changing semantic input', async () => {
  const isolated = await tempRoot('vp-capture-tool-');
  for (const relative of ['scripts/source-packets.ts', 'scripts/artifacts.ts', 'scripts/algorithm-delegation.ts', 'skills/vp-mode/scripts/schema.ts']) {
    const destination = join(isolated, relative);
    await mkdir(join(destination, '..'), { recursive: true });
    await copyFile(join(import.meta.dir, '..', relative), destination);
  }
  const tool = await import(pathToFileURL(join(isolated, 'scripts/source-packets.ts')).href) as typeof import('../scripts/source-packets.ts');
  const f = await preparedFixture(tool.capturePacket);
  await tool.verifyPreparedPacket(f.packetRef, f.context);
  const before = await tool.capturePacket(f.source, f.root);
  const helper = join(isolated, 'scripts/artifacts.ts');
  await writeFile(helper, Buffer.concat([await readFile(helper), Buffer.from('\n// drift\n')]));
  const after = await tool.capturePacket(f.source, f.root);
  expect(tool.sourceInputDigest(after)).toBe(tool.sourceInputDigest(before));
  await expect(tool.verifyPreparedPacket(f.packetRef, f.context)).rejects.toThrow('capture source, policy or tool changed');
});
test('hash-bound gate files alone cannot grant authority; Root must observe every exact decision', async () => {
  const f = await preparedFixture();
  const candidate = await verifyPreparedPacket(f.packetRef, f.context);
  const assessment = await evaluateAdmission(candidate, f.gates);
  const denied = await reconcileAdmissionAtRoot(assessment, async () => ({ kind: 'unconfirmed' }));
  expect(denied.kind).toBe('blocked');
  const seen: string[] = [];
  const allowed = await reconcileAdmissionAtRoot(assessment, async request => { seen.push(request.kind); return { kind: 'observed', actor: request.actor, pointer: request.pointer }; });
  expect(seen).toEqual(['fidelity', 'rights', 'admission']);
  expect(allowed.kind).toBe('eligible');
  if (allowed.kind !== 'eligible') throw new Error('Fixture admission failed');
  expect((await readEligibleSource(allowed.source)).source).toEqual(f.source);
  await expect(readEligibleSource(JSON.parse(JSON.stringify(allowed.source)))).rejects.toThrow();
  await writeFile(join(f.root, 'spec.json'), '{}');
  await expect(readEligibleSource(allowed.source)).rejects.toThrow();
});
test('delegated three-protocol authority requires an active human delegation and matching committee', async () => {
  const root = await tempRoot('vp-delegated-');
  const eligible = await fixtureEligibility(root, fixtureSpec(0), 0, { authority: 'delegated' });
  expect(eligible.source.canonicalCarrierPath).toBe('source-0.md');
});
test('revoked delegation blocks delegated admission', async () => {
  const root = await tempRoot('vp-delegated-revoked-');
  await expect(fixtureEligibility(root, fixtureSpec(1), 1, { authority: 'delegated', delegationState: 'revoked' })).rejects.toThrow('revoked');
});
test('non-admitted or duplicate committee entries block delegated admission', async () => {
  const nonAdmitted = await tempRoot('vp-delegated-nonadmitted-');
  await expect(fixtureEligibility(nonAdmitted, fixtureSpec(0), 0, { authority: 'delegated', committeeStatus: 'panel-reviewed-not-admitted' })).rejects.toThrow();
  const rejected = await tempRoot('vp-delegated-rejected-');
  await expect(fixtureEligibility(rejected, fixtureSpec(0), 0, { authority: 'delegated', committeeStatus: 'rejected' })).rejects.toThrow();
  const duplicateSkill = await tempRoot('vp-delegated-duplicate-skill-');
  await expect(fixtureEligibility(duplicateSkill, fixtureSpec(0), 0, { authority: 'delegated', committeeDuplicateKind: 'skill' })).rejects.toThrow('duplicate skill');
  const duplicateDecisions = await tempRoot('vp-delegated-duplicate-decisions-');
  await expect(fixtureEligibility(duplicateDecisions, fixtureSpec(0), 0, { authority: 'delegated', committeeDuplicateKind: 'decisions' })).rejects.toThrow('duplicate decisions');
  const duplicateSelections = await tempRoot('vp-delegated-duplicate-selections-');
  await expect(fixtureEligibility(duplicateSelections, fixtureSpec(0), 0, { authority: 'delegated', committeeDuplicateKind: 'selection' })).rejects.toThrow('duplicate selections');
});
test('model rights gate blocks delegated admission', async () => {
  const root = await tempRoot('vp-delegated-model-rights-');
  await expect(fixtureEligibility(root, fixtureSpec(0), 0, { authority: 'delegated', modelRights: true })).rejects.toThrow();
});
test('rights attribution must remain HOLD rather than cleared', async () => {
  const root = await tempRoot('vp-delegated-rights-hold-');
  await expect(fixtureEligibility(root, fixtureSpec(0), 0, { authority: 'delegated', rightsAttributionState: 'CLEARED' })).rejects.toThrow();
});
test('delegation algorithm metadata mismatches block delegated admission', async () => {
  const algorithmName = await tempRoot('vp-delegated-algorithm-name-');
  await expect(fixtureEligibility(algorithmName, fixtureSpec(0), 0, { authority: 'delegated', algorithmName: 'wrong-algorithm' })).rejects.toThrow('delegation algorithm');
  const aggregation = await tempRoot('vp-delegated-aggregation-');
  await expect(fixtureEligibility(aggregation, fixtureSpec(0), 0, { authority: 'delegated', aggregation: 'wrong-aggregation' })).rejects.toThrow('delegation aggregation');
  const protocols = await tempRoot('vp-delegated-protocols-');
  await expect(fixtureEligibility(protocols, fixtureSpec(0), 0, { authority: 'delegated', protocols: ['V2-adversarial', 'V3-delphi', 'V4-party-chat'] })).rejects.toThrow('delegation protocols');
  const protocolContent = await tempRoot('vp-delegated-protocol-content-');
  await expect(fixtureEligibility(protocolContent, fixtureSpec(0), 0, { authority: 'delegated', protocols: ['V3-delphi', 'V2-adversarial', 'V4-wrong'] })).rejects.toThrow('delegation protocols');
  const reviewers = await tempRoot('vp-delegated-reviewers-');
  await expect(fixtureEligibility(reviewers, fixtureSpec(0), 0, { authority: 'delegated', reviewers: ['model:wrong', 'model:wrong-2', 'model:wrong-3'] })).rejects.toThrow('delegation reviewers');
});
test('missing delegation and stale committee block delegated admission', async () => {
  const missing = await tempRoot('vp-delegated-missing-');
  await expect(fixtureEligibility(missing, fixtureSpec(0), 0, { authority: 'delegated', missingDelegation: true })).rejects.toThrow();
  const stale = await tempRoot('vp-delegated-stale-');
  await expect(fixtureEligibility(stale, fixtureSpec(0), 0, { authority: 'delegated', committeeDecisionsMismatch: true })).rejects.toThrow('committee packet binding');
});
test('stale tool, omitted review scope and unknown allowlist block preparation', async () => {
  const f = await preparedFixture();
  await expect(verifyPreparedPacket(f.packetRef, { ...f.context, allowedSources: [] })).rejects.toThrow();
  const omitted = await sealArtifact(f.root, 'omitted-review.json', { ...f.packet, reviews: [] });
  await expect(verifyPreparedPacket(omitted, f.context)).rejects.toThrow();
  await writeFile(join(f.root, f.context.checker.path), '{}');
  await expect(verifyPreparedPacket(f.packetRef, f.context)).rejects.toThrow();
});
test('journey exclusions and unconfirmed human gates remain blocked', async () => {
  const f = await preparedFixture();
  const selection = JSON.parse((await verifyArtifact(f.root, f.packet.selection)).toString('utf8'));
  const excluded = await sealArtifact(f.root, 'journey-selection.json', { ...selection, exclusion: 'journey', disposition: 'excluded' });
  const packet = await sealArtifact(f.root, 'journey-packet.json', { ...f.packet, selection: excluded });
  const candidate = await verifyPreparedPacket(packet, f.context);
  expect((await evaluateAdmission(candidate, f.gates)).kind).toBe('assessment-blocked');
  const changedScope = await sealArtifact(f.root, 'changed-scope.json', { changed: true });
  await expect(verifyPreparedPacket(f.packetRef, { ...f.context, scope: changedScope })).rejects.toThrow();
});
test('source and evidence reads reject junction traversal and excessive size', async () => {
  const f = await fixture();
  const outside = await fixture();
  await symlink(outside.root, join(f.root, 'linked'), 'junction');
  await expect(capturePacket({ ...outside.source, canonicalCarrierPath: 'linked/source.md' }, f.root)).rejects.toThrow('symlink');
  await writeFile(join(f.root, 'large'), '');
  await truncate(join(f.root, 'large'), 32 * 1024 * 1024 + 1);
  await expect(verifyArtifact(f.root, { path: 'large', sha256: '0'.repeat(64) })).rejects.toThrow('size');
});
test('semantic input identity ignores execution metadata and changes with literal input', async () => {
  const f = await fixture(Buffer.from('Keep.\n'));
  const changedExecution = { ...f.capture, producer: { ...f.capture.producer, sha256: '0'.repeat(64) }, runtime: { ...f.capture.runtime, sha256: '1'.repeat(64) } };
  expect(sourceInputDigest(changedExecution)).toBe(sourceInputDigest(f.capture));
  const edited = await fixture(Buffer.from('Keep!\n'));
  expect(sourceInputDigest(edited.capture)).not.toBe(sourceInputDigest(f.capture));
});

async function oneOffFixture(options: { rows?: readonly ('rule' | 'support')[]; wrongReviewer?: boolean } = {}) {
  const root = await tempRoot('vp-h1-one-off-');
  const { candidate, gates, authority } = await fixtureAdmission(root, fixtureSpec(0), 0, {
    authority: 'delegated', oneOffRows: options.rows ?? ['rule', 'rule'],
  });
  if (authority.mode !== 'delegated') throw new Error('Expected a delegated fixture');
  const requiredLines = [1, 2];
  const { adjudication, ...identity } = describeOneOffH1Decision(candidate, requiredLines);
  const algorithm = { version: 'd18-panel/v1', promptIdentity: 'fixture:prompts', evidencePolicy: 'fixture:policy' };
  const recordedAt = '2026-11-25T10:00:00Z';
  const offer = await sealAlgorithmDecisionOffer(root, 'h1/offer.json', createAlgorithmDecisionOffer({
    ...identity,
    algorithm,
    offer: { evidenceRequired: 'Three protocol results and exact normative lines.', algorithmDecides: 'Admission.', limits: 'One unit.' },
    evaluation: { kind: 'offer', decisionType: identity.decisionType, scope: identity.scope, matchReason: 'no-standing-preference', matches: [] },
    answer: { answer: 'delegated-once', answeredBy: 'human:fixture-owner', answeredAt: recordedAt, standingPreference: null },
    recordedAt,
    pointer: 'fixture:offer',
  }));
  const evidence = { ...identity, algorithm };
  const panel = [
    { protocol: 'V3-delphi', actor: 'model:luna-v3-delphi', outcome: 'accept' },
    { protocol: 'V2-adversarial', actor: 'model:luna-v2-adversarial', outcome: 'reject' },
    { protocol: 'V4-party-chat', actor: 'model:luna-v4-party-chat', outcome: 'amend' },
  ] as const;
  const protocols = await Promise.all(panel.map(async ({ protocol, actor, outcome }, index) => ({
    protocol,
    report: await sealArtifact(root, 'h1/' + protocol + '.json', {
      schema: 'VPAlgorithmProtocolEvidence/v1', ...evidence, protocol,
      reviewer: { actor: options.wrongReviewer && index === 0 ? 'model:unassigned' : actor, session: 'fixture:' + protocol },
      result: { status: 'resolved', value: { outcome, refs: [] } },
    }),
  })));
  const resolution = await sealArtifact(root, 'h1/adjudication.json', {
    schema: 'VPH1SourceAdjudication/v1', ...adjudication, agreement: false,
    reason: 'The source rows resolve the disagreement; the second row requires the amendment.',
  });
  const aggregation = await sealArtifact(root, 'h1/aggregate.json', {
    schema: 'VPAlgorithmAggregateEvidence/v1', ...evidence, protocols,
    aggregator: { actor: 'orchestrator', session: 'fixture:aggregation' },
    result: { status: 'resolved', value: { outcome: 'amend', refs: [resolution] } },
  });
  const decision = await sealAlgorithmDecision(root, 'h1/decision.json', {
    schema: 'VPAlgorithmDecision/v1', ...evidence, protocols, aggregation,
    basis: { kind: 'offer', ref: offer }, recordedAt, pointer: 'fixture:decision',
  });
  return {
    root, candidate, gates, offer, protocols, resolution, aggregation,
    authority: { ...authority, mode: 'delegated-once' as const, algorithm, requiredLines, offer, decision },
  };
}

test('one-off H1 admits adjudicated disagreements after Root observes the exact panel evidence', async () => {
  const f = await oneOffFixture();
  const assessment = await evaluateAdmission(f.candidate, f.gates, f.authority);
  const observed: string[] = [];
  // The assessment owns the exact line selection through revalidation.
  f.authority.requiredLines.pop();
  const eligibility = await reconcileAdmissionAtRoot(assessment, async request => {
    observed.push(request.record.path);
    return { kind: 'observed', actor: request.actor, pointer: request.pointer };
  });
  expect(eligibility.kind).toBe('eligible');
  expect(observed).toEqual([
    f.authority.delegation.path, f.offer.path, ...f.protocols.map(item => item.report.path),
    f.aggregation.path, f.gates.fidelity.path, f.gates.admission.path,
  ]);
  if (eligibility.kind !== 'eligible') throw new Error('Expected one-off H1 eligibility');
  expect((await readEligibleSource(eligibility.source)).evidence).toEqual(f.candidate.evidence);
  await writeFile(join(f.root, f.resolution.path), '{}');
  await expect(readEligibleSource(eligibility.source)).rejects.toThrow('eligibility became stale or unconfirmed');
});

test('one-off H1 requires selected-unit rule spans on every bound source line', async () => {
  const f = await oneOffFixture({ rows: ['rule', 'support'] });
  expect(await evaluateAdmission(f.candidate, f.gates, f.authority)).toMatchObject({
    kind: 'assessment-blocked', reasons: [expect.stringContaining('normative row lacks a selected-unit rule span')],
  });
});

test('one-off H1 refuses a different line scope or an unassigned protocol reviewer', async () => {
  const narrow = await oneOffFixture();
  expect(await evaluateAdmission(narrow.candidate, narrow.gates, { ...narrow.authority, requiredLines: [1] })).toMatchObject({
    kind: 'assessment-blocked', reasons: [expect.stringContaining('decision binding mismatch')],
  });
  const unassigned = await oneOffFixture({ wrongReviewer: true });
  expect(await evaluateAdmission(unassigned.candidate, unassigned.gates, unassigned.authority)).toMatchObject({
    kind: 'assessment-blocked', reasons: [expect.stringContaining('evidence actor differs from delegation')],
  });
});

test('one-off H1 requires Root attestation and refuses evidence drift during reconciliation', async () => {
  const f = await oneOffFixture();
  const assessment = await evaluateAdmission(f.candidate, f.gates, f.authority);
  const missing = await reconcileAdmissionAtRoot(assessment, async request =>
    request.record.path === f.offer.path
      ? { kind: 'unconfirmed' }
      : { kind: 'observed', actor: request.actor, pointer: request.pointer });
  expect(missing).toMatchObject({
    kind: 'blocked', reasons: [expect.stringContaining('Root has not observed one-off H1 evidence')],
  });
  const changed = await reconcileAdmissionAtRoot(assessment, async request => {
    if (request.record.path === f.aggregation.path) await writeFile(join(f.root, f.resolution.path), '{}');
    return { kind: 'observed', actor: request.actor, pointer: request.pointer };
  });
  expect(changed).toMatchObject({
    kind: 'blocked', reasons: [expect.stringContaining('stale artifact: ' + f.resolution.path)],
  });
});

test('one-off H1 revalidates delegated authority after the last Root observation', async () => {
  const f = await oneOffFixture();
  const assessment = await evaluateAdmission(f.candidate, f.gates, f.authority);
  const result = await reconcileAdmissionAtRoot(assessment, async request => {
    if (request.record.path === f.gates.admission.path) await writeFile(join(f.root, f.authority.delegation.path), '{}');
    return { kind: 'observed', actor: request.actor, pointer: request.pointer };
  });
  expect(result).toMatchObject({
    kind: 'blocked', reasons: [expect.stringContaining('stale artifact: ' + f.authority.delegation.path)],
  });
});
