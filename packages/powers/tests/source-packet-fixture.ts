import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { capturePacket, sourceInputDigest, sealArtifact, verifyPreparedPacket, evaluateAdmission, reconcileAdmissionAtRoot, type AdmissionAuthority, type ArtifactRef, type EligibleSource, type HumanGateRefs, type PacketContext } from '../scripts/source-packets.ts';
import type { InstructionSpec } from '../scripts/convert.ts';

export function fixtureSpec(index: number): InstructionSpec {
  return { instruction_id: `fixture-method-${index}`, title: `Fixture method ${index}`, summary: 'Synthetic qualification fixture.', capability_tags: ['release-note'], pattern_tags: ['delivery-review'], roles: ['integrator'], products: ['vida-powers'], conditions_applies_when: 'Qualifying the converter.', conditions_does_not_apply_when: 'Admitting donor content.', artifact_contract_output_type: 'markdown', artifact_contract_required_data: ['receipt'], artifact_contract_verified_by: 'Fixture assertions', compatibility_excludes: [], compatibility_requires: [], status: 'active', revision: 1, provenance: [{ donor: 'fixture-donor', revision: 'a'.repeat(40), path: `source-${index}.md`, license: 'MIT' }], body: 'Keep.\n' };
}
export const fixtureCatalog = { schema: 'VPCatalog/v1', catalog_id: 'vida-powers', revision: 1, source_revision: 'seed-v1', updated_at: '2026-01-01T00:00:00Z', tag_dictionary: { capability: { 'release-note': 'Release note' }, pattern: { 'delivery-review': 'Delivery review' } }, tag_aliases: {}, tag_exemptions: [], instructions: [] };

type FixtureOptions = { carrierPath?: string; sharedSpec?: ArtifactRef; authority?: 'human' | 'delegated'; delegationState?: 'active' | 'revoked'; committeeStatus?: 'panel-admitted' | 'panel-reviewed-not-admitted' | 'rejected'; committeeDuplicate?: boolean; committeeDuplicateKind?: 'skill' | 'decisions' | 'selection'; committeeDecisionsMismatch?: boolean; missingDelegation?: boolean; modelRights?: boolean; rightsAttributionState?: 'HOLD' | 'CLEARED'; algorithmName?: string; aggregation?: string; protocols?: string[]; reviewers?: string[]; oneOffRows?: readonly ('rule' | 'support')[] };

export async function fixtureAdmission(root: string, spec: InstructionSpec, index: number, options: FixtureOptions = {}) {
  const prefix = `p${index}`;
  const path = options.carrierPath ?? spec.provenance[0]?.path;
  if (!path) throw new Error('Fixture needs provenance');
  const rows = options.oneOffRows ?? ['held'];
  const body = 'Keep.\n'.repeat(rows.length);
  await writeFile(join(root, path), body);
  const source = { donor: options.oneOffRows ? 'wondelai-skills' : 'fixture-donor', pinnedRevision: 'a'.repeat(40), canonicalCarrierPath: path, rawSha256: createHash('sha256').update(body).digest('hex'), rawBytes: Buffer.byteLength(body) };
  const captured = await capturePacket(source, root);
  const capture = await sealArtifact(root, `${prefix}/capture.json`, captured);
  const spans = rows.map((role, index) => ({ line: index + 1, start: 0, end: 5, role, unitIds: role === 'support' ? [] : ['u1'], reason: 'Fixture.' }));
  const decisions = await sealArtifact(root, `${prefix}/decisions.json`, { schema: 'scratch-markdown-decisions/v1', sourceSha256: source.rawSha256, admission: false, canonicalIds: null, rightsLineage: 'HOLD', units: [{ id: 'u1', tier: 'H1', meaning: 'Keep.', conditions: [], alternatives: [], note: 'Fixture, not human authority.' }], spans });
  const scope = await sealArtifact(root, `${prefix}/scope.json`, { synthetic: true });
  const checker = await sealArtifact(root, `${prefix}/checker.json`, { synthetic: true });
  const configuration = await sealArtifact(root, `${prefix}/configuration.json`, { synthetic: true });
  const selection = await sealArtifact(root, `${prefix}/selection.json`, { schema: 'VPSourceSelection/v1', source, scope, domain: 'product', disposition: 'selected', rationale: 'Inert qualification fixture.', previousDisposition: 'unprepared', previousReason: 'Fixture.', exclusion: 'none', unitIds: ['u1'] });
  const stdout = await sealArtifact(root, `${prefix}/stdout.json`, { status: 'PASS_MECHANICAL_ONLY', sourceSha256: source.rawSha256 });
  await writeFile(join(root, prefix, 'stderr'), '');
  const stderr = { path: `${prefix}/stderr`, sha256: createHash('sha256').update('').digest('hex') };
  const receipt = await sealArtifact(root, `${prefix}/check.json`, { schema: 'VPSourceCheck/v1', captureSha256: capture.sha256, decisionsSha256: decisions.sha256, checker, runtimeSha256: captured.runtime.sha256, configuration, command: [process.execPath, checker.path, capture.path, decisions.path], exitCode: 0, stdout, stderr });
  const review = await sealArtifact(root, `${prefix}/review.json`, { schema: 'VPSourceReview/v1', source, inputSha256: sourceInputDigest(captured), decisionsSha256: decisions.sha256, scopeSha256: scope.sha256, scope: 'full', unitIds: ['u1'], verdict: 'READY', actor: 'model:fixture-reviewer', pointer: 'fixture:review' });
  const specRef = options.sharedSpec ?? await sealArtifact(root, `${prefix}/spec.json`, spec);
  const packet = await sealArtifact(root, `${prefix}/packet.json`, { schema: 'VPSourcePacket/v1', capture, decisions, selection, check: receipt, reviews: [review], specs: [{ artifact: specRef, unitIds: ['u1'] }] });
  const context: PacketContext = { evidenceRoot: root, sourceRoot: root, allowedSources: [source], scope, checker, configuration };
  let gates: HumanGateRefs;
  let authority: AdmissionAuthority;
  if (options.authority === 'delegated') {
    const delegation = options.missingDelegation
      ? { path: `${prefix}/missing-delegation.json`, sha256: '0'.repeat(64) }
      : await sealArtifact(root, `${prefix}/delegation.json`, {
          schema: 'VPAlgorithmDelegation/v1',
          owner: 'human:fixture-owner',
          decisionType: 'H1-source-admission',
          scope: { donor: source.donor, pinnedRevision: source.pinnedRevision, pilot: 'h1-pilot-25', files: 25 },
          algorithm: {
            name: options.algorithmName ?? 'D18-blind-three-protocol',
            protocols: options.protocols ?? ['V3-delphi', 'V2-adversarial', 'V4-party-chat'],
            aggregation: options.aggregation ?? 'orchestrator',
            reviewers: options.reviewers ?? ['model:luna-v3-delphi', 'model:luna-v2-adversarial', 'model:luna-v4-party-chat'],
          },
          evidencePolicy: 'D18 panel evidence',
          standing: true,
          grantedAt: '2026-11-03T00:00:00Z',
          reviewCadence: 'none',
          revocation: { state: options.delegationState ?? 'active', pointer: 'fixture:delegation' },
          pointer: 'fixture:delegation',
        });
    const dummies = await Promise.all(Array.from({ length: 24 }, async (_, item) => ({
      decisions: await sealArtifact(root, `${prefix}/committee-decisions-${item}.json`, { dummy: item }),
      selection: await sealArtifact(root, `${prefix}/committee-selection-${item}.json`, { dummy: item }),
    })));
    const committeeFiles = [
      { batch: 'B1', skill: 'fixture', units: 1, rejected: 0, decisions, selection, check: receipt },
      ...dummies.map((dummy, item) => ({ batch: 'B1', skill: `fixture-${item + 1}`, units: 1, rejected: 0, decisions: dummy.decisions, selection: dummy.selection, check: receipt })),
    ];
    const duplicateKind = options.committeeDuplicateKind ?? (options.committeeDuplicate ? 'skill' : undefined);
    if (duplicateKind === 'skill') committeeFiles[1]!.skill = committeeFiles[0]!.skill;
    if (duplicateKind === 'decisions') committeeFiles[1]!.decisions = committeeFiles[0]!.decisions;
    if (duplicateKind === 'selection') committeeFiles[1]!.selection = committeeFiles[0]!.selection;
    if (options.committeeDecisionsMismatch) committeeFiles[0]!.decisions = await sealArtifact(root, `${prefix}/stale-committee-decisions.json`, { stale: true });
    const committee = await sealArtifact(root, `${prefix}/committee.json`, {
      schema: 'H1PanelDecisions/v1',
      donor: source.donor,
      pinnedRevision: source.pinnedRevision,
      status: options.committeeStatus ?? 'panel-admitted',
      totals: { files: 25, finalUnits: 25, rejectedUnits: 0 },
      files: committeeFiles,
    });
    const delegatedGate = async (kind: 'fidelity' | 'rights' | 'admission', verdict: string) => sealArtifact(root, `${prefix}/delegated-${kind}.json`, {
      schema: 'VPDelegatedSourceGate/v1',
      kind,
      verdict,
      source,
      inputSha256: sourceInputDigest(captured),
      decisionsSha256: decisions.sha256,
      scopeSha256: scope.sha256,
      unitIds: ['u1'],
      specs: [specRef],
      actor: 'model:fixture-panel',
      pointer: `fixture:${kind}`,
      delegation,
      committee,
    });
    const rightsAttribution = await sealArtifact(root, `${prefix}/rights-attribution.json`, {
      schema: 'VPSourceAttribution/v1',
      source,
      license: 'MIT',
      locator: `${path}#L1-L1`,
      rightsLineage: options.rightsAttributionState ?? 'HOLD',
      pointer: 'fixture:attribution',
    });
    gates = {
      fidelity: await delegatedGate('fidelity', 'model-approved'),
      rights: options.modelRights ? await delegatedGate('rights', 'cleared') : rightsAttribution,
      admission: await delegatedGate('admission', 'delegated-admitted'),
    };
    authority = { mode: 'delegated', delegation, committee };
  } else {
    const gate = async (kind: 'fidelity' | 'rights' | 'admission', verdict: string) => sealArtifact(root, `${prefix}/${kind}.json`, { schema: 'VPHumanSourceGate/v1', kind, verdict, source, inputSha256: sourceInputDigest(captured), decisionsSha256: decisions.sha256, scopeSha256: scope.sha256, unitIds: ['u1'], specs: [specRef], actor: 'human:fixture-owner', pointer: `fixture:${kind}` });
    gates = { fidelity: await gate('fidelity', 'human-approved'), rights: await gate('rights', 'cleared'), admission: await gate('admission', 'owner-admitted') };
    authority = { mode: 'human' };
  }
  return { candidate: await verifyPreparedPacket(packet, context), gates, authority };
}

export async function fixtureEligibility(root: string, spec: InstructionSpec, index: number, options: FixtureOptions = {}): Promise<EligibleSource> {
  const { candidate, gates, authority } = await fixtureAdmission(root, spec, index, options);
  const assessment = await evaluateAdmission(candidate, gates, authority);
  if (assessment.kind === 'assessment-blocked') throw new Error(assessment.reasons.join('; '));
  const eligibility = await reconcileAdmissionAtRoot(assessment, async request => ({ kind: 'observed', actor: request.actor, pointer: request.pointer }));
  if (eligibility.kind !== 'eligible') throw new Error(eligibility.reasons.join('; '));
  return eligibility.source;
}
