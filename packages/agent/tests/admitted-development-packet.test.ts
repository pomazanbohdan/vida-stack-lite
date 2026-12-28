/**
 * Private v375 builder-contract candidate. `controlledPacketSnapshot` creates
 * bounded synthetic Host/ledger snapshots to exercise packet projection shape
 * and binding checks only. These fixtures are not public admission evidence and
 * do not establish opaque runtime or kernel authority. Trusted admission remains
 * a separate formation GAP.
 */
import { describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { buildAdmittedDevelopmentPacket } from '../src/orchestration/admitted-development-packet.ts';
import { snapshotDeclaredSources } from '../src/orchestration/scoped-source-snapshot.ts';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import { configuredFrontierRecoveryViewDigest } from '../src/orchestration/failed-prewriter-transition.ts';
import { observeAjvCompiles } from './helpers/ajv-compile-observer.ts';
import { isObjectValue, isFunctionValue } from '../src/contracts/predicate-primitives.ts';
import {
  controlledPacketSnapshot,
  requiredValue,
  withSummary,
  packetWithDescription,
  packetSessionRequest,
  packetObservation,
  packetLedgerSnapshot,
  withObservationSummary,
  root,
  config,
} from './helpers/admitted-development-packet-snapshot.ts';
import { addObservedSynthesis, replaceSynthesisScope } from './helpers/admitted-development-packet-research.ts';
import { continuePacket, qualifiedContinuation } from './helpers/admitted-development-packet-continuation.ts';
import { callWithUntrustedArguments } from './helpers/untrusted-call.ts';

function observedItem(
  input: ReturnType<typeof controlledPacketSnapshot>,
  stage: string,
  issue_id: string,
  action: string,
  summary: string,
  refs: readonly string[] = [],
) {
  const { work_source_revision, config_digest } = input.host.work.binding;

  return {
    request: packetSessionRequest(stage, input.selection.intent, work_source_revision, config_digest, action),
    issue_id,
    observation: packetObservation(issue_id, action, summary, refs),
  };
}

describe('admitted development packet', () => {
  test('builds a packet from a current capture of its admitted contracts', () => {
    const input = controlledPacketSnapshot();
    const { scopeBytes, acceptanceBytes, ...admitted } = input;
    const expected = buildAdmittedDevelopmentPacket(input);
    const captured = buildAdmittedDevelopmentPacket(admitted, 'capture');
    expect(captured.packet).toEqual(expected);
    expect(captured.scopeBytes).toEqual(scopeBytes);
    expect(captured.acceptanceBytes).toEqual(acceptanceBytes);

    const acceptanceFile = path.join(input.repositoryRoot, input.host.work.contracts.acceptance.path);

    try {
      writeFileSync(acceptanceFile, Buffer.concat([acceptanceBytes, Buffer.from('\n')]));
      expect(() => buildAdmittedDevelopmentPacket(admitted, 'capture')).toThrow(/scope or acceptance bytes differ/);
    } finally {
      writeFileSync(acceptanceFile, acceptanceBytes);
    }
  });

  test('projects human description line breaks without changing the admitted work item', () => {
    const input = controlledPacketSnapshot();
    const description = 'First requirement.\r\nSecond requirement.\tKeep both.';
    const described = packetWithDescription(input, description);
    const boundDigest = described.host.work.binding.work_item_digest;
    const packet = buildAdmittedDevelopmentPacket(described);
    expect(packet.objective).toBe('First requirement.  Second requirement. Keep both.');
    expect(input.workItem.description).not.toBe(description);
    expect(described.workItem.description).toBe(description);
    expect(described.host.work.binding.work_item_digest).toBe(boundDigest);
  });

  test('keeps other controls and sensitive assignments rejected in the projected objective', () => {
    for (const description of ['Requirement\u0000payload', 'Requirement\u001bpayload', 'token=not-for-packet']) {
      const input = controlledPacketSnapshot();
      expect(() => buildAdmittedDevelopmentPacket(packetWithDescription(input, description))).toThrow(
        /packet objective/,
      );
    }
  });

  test('preserves exact denial through the unknown public boundary without granting packet authority', () => {
    const deny = (value: null | Record<string, never>) => () =>
      callWithUntrustedArguments(buildAdmittedDevelopmentPacket, [value]);

    expect(deny(null)).toThrow(/Cannot destructure property/);
    expect(deny({})).toThrow(/runtime config must come from loadRuntimeConfig/);
  });

  test('keeps an absent new file truthful and derives stable task content', async () => {
    const input = controlledPacketSnapshot();

    const compilation = observeAjvCompiles((schema) => {
      if (!isObjectValue(schema) || schema === null || !('$id' in schema)) return false;

      return schema.$id === 'https://vida-agent.invalid/schemas/acceptance-manifest.v1.schema.json';
    });

    try {
      const acceptanceValidator = await import('../src/contracts/acceptance-manifest-schema.js');
      const parsedAcceptance: unknown = JSON.parse(input.acceptanceBytes.toString('utf8'));
      expect(acceptanceValidator.validateAcceptanceManifestSchema(parsedAcceptance)).toBe(true);
      const compilesAfterPrime = compilation.schemas.length;
      expect(compilesAfterPrime).toBeLessThanOrEqual(1);

      const loadedPacketModule: unknown = await import(
        `../src/orchestration/admitted-development-packet.ts?acceptance-reuse=${randomUUID()}`
      );

      if (
        !isObjectValue(loadedPacketModule) ||
        loadedPacketModule === null ||
        !('buildAdmittedDevelopmentPacket' in loadedPacketModule) ||
        !isFunctionValue(loadedPacketModule.buildAdmittedDevelopmentPacket)
      )
        throw new Error('isolated admitted-development-packet module shape is invalid');

      // SAFETY: The fixed module path varies only by cache key. Its sole consumed export was checked above.
      const freshPacketModule = loadedPacketModule as {
        buildAdmittedDevelopmentPacket: typeof buildAdmittedDevelopmentPacket;
      };

      const first = freshPacketModule.buildAdmittedDevelopmentPacket(input);
      const second = buildAdmittedDevelopmentPacket(input);
      expect(compilation.schemas).toHaveLength(compilesAfterPrime);
      expect(first.objective).toBe(second.objective);
      expect(first.in_scope).toEqual([input.target]);
      expect(first.owned_paths).toEqual(input.allowedPaths);
      expect(first.code_evidence_refs).toEqual([]);
      expect(first.skill_refs).toEqual([]);
      expect(first.documentation_refs).toEqual([]);
      expect(first.acceptance).toEqual(['AC-1: The scoped file is created.']);
      expect(first.expected_tests).toEqual(['Run the focused acceptance check.']);
    } finally {
      compilation.restore();
    }
  });

  test('returns the authenticated planning journal with a successfully constructed packet', () => {
    const input = controlledPacketSnapshot();
    const captured = buildAdmittedDevelopmentPacket(input, 'capture');
    expect(captured.planningJournal).toBe(input.ledger.state);
  });

  test('rejects the capture when persisted journal authentication fails', () => {
    const input = controlledPacketSnapshot();

    const invalidLedger = {
      ...input.ledger,
      version: { ...input.ledger.version, digest: '0'.repeat(64) },
    };

    expect(() => buildAdmittedDevelopmentPacket({ ...input, ledger: invalidLedger }, 'capture')).toThrow(
      /persisted Mastra ledger differs from admitted work/,
    );
  });

  test('rejects the capture when final packet construction rejects the objective', () => {
    const input = packetWithDescription(controlledPacketSnapshot(), 'x'.repeat(4097));
    expect(() => buildAdmittedDevelopmentPacket(input, 'capture')).toThrow(/packet objective/);
  });

  test('continued packet retains only exact Host-bound original contracts and observed task synthesis', () => {
    const originalInput = controlledPacketSnapshot('task_execution', 'medium', '5'.repeat(64));
    const continued = continuePacket(originalInput, 'export const changed = true;');
    const { current, work, state, sourceStore, receipt, source } = continued;

    expect(() => buildAdmittedDevelopmentPacket(current)).toThrow(/scope, acceptance or thread/);
    const packet = buildAdmittedDevelopmentPacket({ ...current, sourceStore });
    const configuredStore = { ...sourceStore, readQualifiedRuntimeCodeContinuations: () => [] };
    expect(buildAdmittedDevelopmentPacket({ ...current, sourceStore: configuredStore }).source_revision).toBe(
      source.digest,
    );
    const baseView = { original: receipt };
    expect(configuredFrontierRecoveryViewDigest({ ...baseView, runtimeCodeContinuations: [] })).toBe(
      configuredFrontierRecoveryViewDigest(baseView),
    );
    const { nextWork, codeReceipt } = qualifiedContinuation(continued);

    const adoptedView = { ...baseView, runtimeCodeContinuations: [codeReceipt] };
    expect(configuredFrontierRecoveryViewDigest(adoptedView)).not.toBe(configuredFrontierRecoveryViewDigest(baseView));
    const adoptedStore = { ...sourceStore, readQualifiedRuntimeCodeContinuations: () => [codeReceipt] };
    expect(
      buildAdmittedDevelopmentPacket({
        ...current,
        host: { ...current.host, work: nextWork },
        sourceStore: adoptedStore,
      }).source_revision,
    ).toBe(source.digest);
    expect(packet.source_revision).toBe(source.digest);
    expect(packet.acceptance).toEqual(['AC-1: The scoped file is created.']);
    expect(packet.implementation_constraints.some((value) => value.includes('Baseline task synthesis summary'))).toBe(
      true,
    );
    expect(packet.code_evidence_refs).toEqual([originalInput.target]);
    const corrupted = withObservationSummary(state, 'changed protected body');
    expect(() =>
      buildAdmittedDevelopmentPacket({
        ...current,
        sourceStore,
        ledger: packetLedgerSnapshot(current.ledger, corrupted, 2),
      }),
    ).toThrow(/completed prefix/);
    const foreign = { ...receipt, successor_binding: { ...work.binding, scope_id: 'foreign-scope' } };
    expect(() =>
      buildAdmittedDevelopmentPacket({
        ...current,
        sourceStore: { ...sourceStore, readDeliveredWorkContinuationReceipt: () => foreign },
      }),
    ).toThrow(/future configured-frontier snapshot, prefix or prior CAS differs/);
  });

  test('continued packet preserves exact original typed research and synthesis with changed current Source', () => {
    const input = addObservedSynthesis(
      controlledPacketSnapshot('implementation_change', 'medium', '5'.repeat(64)),
      true,
    );

    try {
      const { current: unbound, sourceStore, source, state } = continuePacket(input, 'export const continued = true;');
      const current = { ...unbound, sourceStore };

      const packet = buildAdmittedDevelopmentPacket(current);
      expect(packet.source_revision).toBe(source.digest);
      expect(packet.research_artifact_refs.length).toBe(4);
      expect(packet.implementation_constraints.some((value) => value.includes('Unique synthesis requirement'))).toBe(
        true,
      );
      const damaged = withObservationSummary(state, 'changed protected research');
      const appended = { ...state, completed: [...state.completed, ...damaged.completed] };
      expect(() =>
        buildAdmittedDevelopmentPacket({
          ...current,
          ledger: packetLedgerSnapshot(current.ledger, appended, 2),
        }),
      ).toThrow(/prior research or synthesis has an unobserved, failed or mismatched action/);
      expect(() =>
        buildAdmittedDevelopmentPacket({
          ...current,
          ledger: packetLedgerSnapshot(current.ledger, damaged, 2),
        }),
      ).toThrow(/completed prefix/);
    } finally {
      for (const artifactPath of input.artifactPaths) rmSync(artifactPath, { force: true });
    }
  });

  test('keeps high lifecycle risk separate from raw WorkItem and packet risk flags', () => {
    const input = controlledPacketSnapshot('task_execution', 'high');
    const packet = buildAdmittedDevelopmentPacket(input);

    expect(input.host.work.lifecycle.risk).toBe('high');
    expect(input.workItem.intent).toBe('task_execution');
    expect(input.workItem.risk_flags).toEqual([]);
    expect(packet.work_item).toMatchObject({ intent: 'task_execution', risk_flags: [] });
    expect(packet.risk_flags).toEqual([]);
  });

  test('projects a digest-bound task synthesis observation into the next packet', () => {
    const input = controlledPacketSnapshot();
    const taskWorkflow = config.workflows.task_execution;

    if (!taskWorkflow) throw new Error('configured task workflow is missing');

    const stage = requiredValue(
      taskWorkflow.stages.find((entry) => entry.produces.includes('DevelopmentTaskPacket/v1')),
      'task synthesis stage',
    );

    const summary = 'Unique task synthesis requirement: preserve the current file format.';

    const item = observedItem(input, stage.id, '22222222-2222-4222-8222-222222222222', 'b'.repeat(64), summary);

    const state = {
      ...input.ledger.state,
      completed: [...input.ledger.state.completed, { step_id: stage.id, items: [item] }],
    };

    const withSynthesis = {
      ...input,
      ledger: packetLedgerSnapshot(input.ledger, state, 2),
    };

    const packet = buildAdmittedDevelopmentPacket(withSynthesis);
    expect(packet.implementation_constraints).toContain(
      `Observed task synthesis ${item.request.action_id}/${canonicalJsonDigest(summary)}: ${summary}`,
    );

    const staleState = {
      ...state,
      completed: [
        ...input.ledger.state.completed,
        {
          step_id: stage.id,
          items: [{ ...item, observation: { ...item.observation, output_digest: 'c'.repeat(64) } }],
        },
      ],
    };

    expect(() =>
      buildAdmittedDevelopmentPacket({
        ...withSynthesis,
        ledger: packetLedgerSnapshot(withSynthesis.ledger, staleState, 3),
      }),
    ).toThrow(/task synthesis summary is missing, stale, mismatched or over budget/);
  });

  test('projects task synthesis line breaks while retaining its raw observation and digest', () => {
    const summary = 'alpha\rbravo\ncharlie\tdelta';
    const { input: withSynthesis, item, observation } = withSummary(summary);
    const outputDigest = canonicalJsonDigest(summary);
    const packet = buildAdmittedDevelopmentPacket(withSynthesis);

    expect(packet.implementation_constraints).toContain(
      `Observed task synthesis ${item.request.action_id}/${outputDigest}: alpha bravo charlie delta`,
    );
    expect(observation.summary).toBe(summary);
    expect(observation.output_digest).toBe(outputDigest);
    expect(packet.implementation_constraints.every((entry) => !/[\r\n\t]/.test(entry))).toBe(true);
  });

  test('keeps task synthesis credential screening and other control rejection fail-closed', () => {
    const credential = withSummary('token=\nfake-token');
    expect(() => buildAdmittedDevelopmentPacket(credential.input)).toThrow(/contains sensitive material/);

    for (const control of ['\0', '\v']) {
      const invalid = withSummary(`before${control}after`);
      expect(() => buildAdmittedDevelopmentPacket(invalid.input)).toThrow(/is invalid/);
    }

    const untampered = withSummary('a\nb');
    const tamperedState = withObservationSummary(untampered.input.ledger.state, 'a b');

    const tampered = {
      ...untampered.input,
      ledger: packetLedgerSnapshot(untampered.input.ledger, tamperedState, 3),
    };

    expect(untampered.observation.summary).toBe('a\nb');
    expect(() => buildAdmittedDevelopmentPacket(tampered)).toThrow(
      /task synthesis summary is missing, stale, mismatched or over budget/,
    );
  });

  test('refuses changed research bytes before parsing an untrusted record', () => {
    const input = addObservedSynthesis(controlledPacketSnapshot('implementation_change'));

    try {
      expect(buildAdmittedDevelopmentPacket(input).research_artifact_refs.length).toBeGreaterThan(0);

      const researchPath = requiredValue(
        input.artifactPaths.find((entry) => entry.endsWith('.research.json')),
        'research artifact path',
      );

      writeFileSync(researchPath, '{');
      expect(() => buildAdmittedDevelopmentPacket(input)).toThrow(
        /research artifact bytes differ from observed digest/,
      );
    } finally {
      for (const artifactPath of input.artifactPaths) rmSync(artifactPath, { force: true });
    }
  });

  test('consumes a current validated synthesis artifact and rejects changed artifact bytes', () => {
    const input = addObservedSynthesis(controlledPacketSnapshot('implementation_change'));

    try {
      const packet = buildAdmittedDevelopmentPacket(input);

      const synthesisRef = requiredValue(
        input.host.work.artifacts.find((entry) => entry.schema === 'ResearchSynthesis/v1'),
        'synthesis artifact reference',
      );

      expect(packet.research_artifact_refs).toContain(
        `artifact://research/${synthesisRef.artifact_id}/${synthesisRef.sha256}`,
      );
      expect(
        packet.implementation_constraints.some((entry) =>
          entry.includes('Unique synthesis requirement: preserve the canonical file format.'),
        ),
      ).toBe(true);
      expect(
        packet.implementation_constraints.some((entry) =>
          entry.includes('Synthesis recommendation option-preserve: The source confirms this requirement.'),
        ),
      ).toBe(true);
      expect(packet.implementation_constraints).toContain(
        'Synthesis completeness gap: Synthesis leaves one acceptance question open.',
      );

      const { synthesisPath, originalSynthesisBytes, foreignInput } = replaceSynthesisScope(input);
      expect(() => buildAdmittedDevelopmentPacket(foreignInput)).toThrow(/synthesis differs from admitted work/);

      writeFileSync(synthesisPath, Buffer.concat([originalSynthesisBytes, Buffer.from(' ')]));
      expect(() => buildAdmittedDevelopmentPacket(input)).toThrow(/synthesis artifact bytes changed/);
    } finally {
      for (const artifactPath of input.artifactPaths) rmSync(artifactPath, { force: true });
    }
  });

  test('rejects changed accepted bytes and missing substantive research artifact', () => {
    const input = controlledPacketSnapshot();
    expect(() => buildAdmittedDevelopmentPacket({ ...input, acceptanceBytes: Buffer.from('{}') })).toThrow(
      /scope or acceptance bytes differ/,
    );
    const research = controlledPacketSnapshot('implementation_change');
    expect(() => buildAdmittedDevelopmentPacket(research)).toThrow(/typed research artifact/);
    const implementationWorkflow = config.workflows.implementation_change;

    if (!implementationWorkflow) throw new Error('configured implementation workflow is missing');

    const researchStage = requiredValue(
      implementationWorkflow.stages.find((stage) => stage.produces.includes('ResearchResult/v1')),
      'implementation research stage',
    );

    const researchIssue = '33333333-3333-4333-8333-333333333333';
    const researchAction = 'a'.repeat(64);

    const item = observedItem(
      research,
      researchStage.id,
      researchIssue,
      researchAction,
      'A complete research observation with no admitted normalization.',
      [`artifact://research/foreign-result/${'a'.repeat(64)}`],
    );

    const researchState = {
      ...research.ledger.state,
      completed: [...research.ledger.state.completed, { step_id: researchStage.id, items: [item] }],
    };

    const foreign = {
      ...research,
      ledger: packetLedgerSnapshot(research.ledger, researchState, 2),
    };

    expect(() => buildAdmittedDevelopmentPacket(foreign)).toThrow(/canonical normalization reservation/);
  });

  test('accepts the observed sanctioned write and keeps identity after later validator reports', () => {
    const input = controlledPacketSnapshot();
    writeFileSync(path.join(root, input.target), 'export const created = true;');
    const source = snapshotDeclaredSources(requireSafeRepositoryAccess(root), input.allowedPaths);
    const state = { ...input.ledger.state, source_scope: source };

    const afterWrite = {
      ...input,
      ledger: packetLedgerSnapshot(input.ledger, state, 2),
    };

    const packet = buildAdmittedDevelopmentPacket(afterWrite);
    expect(packet.source_revision).toBe(input.host.work.binding.work_source_revision);
    expect(packet.code_evidence_refs).toEqual([input.target]);

    const item = observedItem(
      input,
      'validate',
      '44444444-4444-4444-8444-444444444444',
      'c'.repeat(64),
      'Validation remained complete after implementation.',
    );

    const validatorState = {
      ...state,
      completed: [...state.completed, { step_id: 'validate_parallel', items: [item] }],
    };

    const later = {
      ...afterWrite,
      ledger: packetLedgerSnapshot(afterWrite.ledger, validatorState, 3),
    };

    const repeated = buildAdmittedDevelopmentPacket(later);
    expect(repeated.packet_id).toBe(packet.packet_id);
    expect(repeated.digest).toBe(packet.digest);
  });
});
