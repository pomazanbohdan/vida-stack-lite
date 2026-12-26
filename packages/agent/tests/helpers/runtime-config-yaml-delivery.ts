import { expect } from 'bun:test';
import {
  buildDevelopmentTaskPacket,
  canonicalJsonDigest,
  loadRuntimeConfig,
  validateDevelopmentStagePacket,
} from '../../src/index.ts';
import {
  buildDeliveryReceipt,
  buildDevelopmentTaskPacket as buildDevelopmentTaskPacketSource,
  buildImplementationResult,
  buildTesterInstruction,
  createDeliveryEvidenceAuthority,
  prepareDeliveryInstruction,
  validateDeliveryReceipt,
  validateImplementationResult,
} from '../../src/orchestration/mastra-boundary.ts';
import type {
  TestReceipt,
  TestReceiptInput,
  ValidationReceipt,
  ValidationReceiptInput,
} from '../../src/orchestration/mastra-boundary.ts';
import { loadRuntimeConfig as loadRuntimeConfigSource } from '../../src/config/runtime-config.ts';
import { createRuntimeKernelHost } from '../../src/runtime-kernel.ts';
import { repositoryRoot, required, setFixtureField, mutableClone } from './runtime-config-yaml-fixtures.ts';
import { packetInput } from './runtime-config-yaml-packets.ts';

const packetId = 'packet-delivery';

function deliveryFixture() {
  const loadRuntimeConfig = loadRuntimeConfigSource;
  const config = loadRuntimeConfig(repositoryRoot);
  const buildDevelopmentTaskPacket = buildDevelopmentTaskPacketSource;
  const fingerprint = 'c'.repeat(64);

  const evidenceAuthority = createDeliveryEvidenceAuthority(
    createRuntimeKernelHost({
      repositoryRoot,
      repositoryId: config.repository.repository_id,
      projectIds: [required(config.projects[0], 'first project').project_id],
      integrationsDigest: canonicalJsonDigest(config.integrations),
      resolveIdentity: () => null,
      verifyApproval: () => null,
      runtimeRevision: () => ({ sourceRevision: 'test-source', currentRevision: 1 }),
      casWriter: () => undefined,
    }),
  );

  const packet = buildDevelopmentTaskPacket(config, packetInput({ packet_id: packetId, risk_flags: [] }));

  const implementationResult = buildImplementationResult(packet, {
    result_id: 'implementation-result-1',
    packet_id: packetId,
    source_revision: packet.source_revision,
    implementation_fingerprint: fingerprint,
    changed_paths: ['agent-runtime.config.v1.yaml', 'agent-runtime-new/src/orchestration/mastra-boundary.ts'],
    test_refs: ['bun test tests/runtime-config-yaml.test.ts'],
  });

  const malformedImplementationResult = {
    result_id: 'implementation-result-invalid-path',
    packet_id: packetId,
    source_revision: packet.source_revision,
    implementation_fingerprint: fingerprint,
    changed_paths: ['agent-runtime.config.v1.yaml'],
    test_refs: ['bun test tests/runtime-config-yaml.test.ts'],
  };

  Object.assign(malformedImplementationResult, { changed_paths: [42] });
  expect(() => buildImplementationResult(packet, malformedImplementationResult)).toThrow(
    /owned paths must contain non-empty values/i,
  );
  const testerInstruction = buildTesterInstruction(packet, 'test-instruction-1', fingerprint);

  const validators = ['correctness-validator', 'requirements-validator', 'security-data-validator'].map((role, index) =>
    evidenceAuthority.issueValidationReceipt({
      receipt_id: 'validation-' + index,
      packet_id: packetId,
      packet_digest: packet.digest,
      implementation_fingerprint: fingerprint,
      validator_role: role,
      verdict: 'pass',
      findings: [],
      evidence_refs: ['artifact://validation-' + index],
    }),
  );

  const testReceipt = evidenceAuthority.issueTestReceipt({
    receipt_id: 'test-receipt-1',
    instruction_id: testerInstruction.instruction_id,
    packet_id: packetId,
    packet_digest: packet.digest,
    implementation_fingerprint: fingerprint,
    status: 'pass',
    evidence_refs: ['artifact://test-output'],
  });

  const input = {
    implementation_result: implementationResult,
    instruction_id: 'delivery-1',
    packet_id: packetId,
    packet_digest: packet.digest,
    implementation_fingerprint: fingerprint,
    created: ['agent-runtime.config.v1.yaml'],
    modified: ['agent-runtime-new/src/orchestration/mastra-boundary.ts'],
    deploy: ['agent-runtime.config.v1.yaml'],
    do_not_deploy: ['agent-runtime-new/TESTING.md'],
    destination: 'repository-root',
    order: ['agent-runtime.config.v1.yaml'],
    post_deployment_checks: ['Load AgentRuntimeConfig/v1.'],
  };

  const issueValidation = (receipt: ValidationReceipt, overrides: Partial<ValidationReceiptInput> = {}) => {
    const { schema: _schema, ...receiptInput } = receipt;

    return evidenceAuthority.issueValidationReceipt({ ...receiptInput, ...overrides });
  };

  const issueTest = (receipt: TestReceipt, overrides: Partial<TestReceiptInput> = {}) => {
    const { schema: _schema, ...receiptInput } = receipt;

    return evidenceAuthority.issueTestReceipt({ ...receiptInput, ...overrides });
  };

  return {
    config,
    packet,
    fingerprint,
    evidenceAuthority,
    implementationResult,
    testerInstruction,
    validators,
    testReceipt,
    input,
    issueValidation,
    issueTest,
  };
}

function expectSecurityGate({
  config,
  fingerprint,
  evidenceAuthority,
  validators,
  testReceipt,
  input,
  issueValidation,
  issueTest,
}: ReturnType<typeof deliveryFixture>) {
  const securePacketId = 'packet-delivery-security';

  const securePacket = buildDevelopmentTaskPacketSource(
    config,
    packetInput({ packet_id: securePacketId, risk_flags: ['security'] }),
  );

  const secureImplementationResult = buildImplementationResult(securePacket, {
    result_id: 'implementation-result-security',
    packet_id: securePacketId,
    source_revision: securePacket.source_revision,
    implementation_fingerprint: fingerprint,
    changed_paths: ['agent-runtime.config.v1.yaml', 'agent-runtime-new/src/orchestration/mastra-boundary.ts'],
    test_refs: ['bun test tests/runtime-config-yaml.test.ts'],
  });

  const secureInput = {
    ...input,
    packet_id: securePacketId,
    packet_digest: securePacket.digest,
    implementation_result: secureImplementationResult,
  };

  const secureTesterInstruction = buildTesterInstruction(securePacket, 'test-instruction-security', fingerprint);

  const secureReceipts = validators.map((receipt) =>
    issueValidation(receipt, { packet_id: securePacketId, packet_digest: securePacket.digest }),
  );

  const secureTestReceipt = issueTest(testReceipt, {
    instruction_id: secureTesterInstruction.instruction_id,
    packet_id: securePacketId,
    packet_digest: securePacket.digest,
  });

  expect(() =>
    prepareDeliveryInstruction(
      config,
      securePacket,
      secureInput,
      secureReceipts.slice(0, 2),
      secureTesterInstruction,
      secureTestReceipt,
      evidenceAuthority,
    ),
  ).toThrow(/security-data-validator/);
  expect(
    prepareDeliveryInstruction(
      config,
      securePacket,
      secureInput,
      secureReceipts,
      secureTesterInstruction,
      secureTestReceipt,
      evidenceAuthority,
    ).schema,
  ).toBe('DeliveryInstruction/v1');
}

export const deliveryCases = {
  'task execution packet does not invent a research artifact'() {
    const config = loadRuntimeConfig(repositoryRoot);

    const packet = buildDevelopmentTaskPacket(
      config,
      packetInput({
        packet_id: 'packet-task-1',
        work_item_id: 'task-7',
        workflow_id: 'task_execution',
        objective: 'Execute the bounded task.',
        acceptance: ['The requested setting is enabled.'],
        in_scope: ['settings.json'],
        owned_paths: ['settings.json'],
        documentation_refs: ['agent-runtime-new/TESTING.md#Artifact contract tests'],
        code_evidence_refs: ['agent-runtime.config.v1.yaml#task_execution'],
        expected_tests: ['bun test settings.test.mjs'],
        source_revision: 'isolated:task-7',
      }),
    );

    expect(packet.research_artifact_refs).toEqual([]);
    expect(packet.workflow_id).toBe('task_execution');
  },

  async 'binds every develop stage to its immutable task packet before dispatch'() {
    const config = loadRuntimeConfig(repositoryRoot);

    for (const [index, lease] of ['not-a-time', '2026-02-30T00:00:00Z', '2023-02-29T00:00:00Z'].entries()) {
      expect(() =>
        buildDevelopmentTaskPacket(
          config,
          packetInput({ packet_id: 'packet-malformed-lease-' + index, lease_expires_at: lease }),
        ),
      ).toThrow(/lease|timestamp/i);
    }

    for (const workflowId of ['implementation_new', 'implementation_change', 'bug_fix', 'task_execution']) {
      const packet = buildDevelopmentTaskPacket(
        config,
        packetInput({ packet_id: 'packet-' + workflowId, workflow_id: workflowId }),
      );

      const develop = required(config.workflows[workflowId], `${workflowId} workflow`).stages.find(
        (stage) => stage.kind === 'develop',
      );

      expect(develop).toBeDefined();
      const developerStage = required(develop, `${workflowId} developer stage`);
      expect(validateDevelopmentStagePacket(config, packet, developerStage.id)).toBe(packet);
      const unexpectedPacket = mutableClone(packet);
      Reflect.set(unexpectedPacket, 'unexpected', true);
      expect(() => validateDevelopmentStagePacket(config, unexpectedPacket, developerStage.id)).toThrow(
        /packet fields/,
      );
      const changedAttemptPacket = mutableClone(packet);
      setFixtureField(changedAttemptPacket, 'attempt', 2);
      expect(() => validateDevelopmentStagePacket(config, changedAttemptPacket, developerStage.id)).toThrow(
        /packet binding/,
      );
    }

    const expiringPacket = buildDevelopmentTaskPacket(
      config,
      packetInput({
        packet_id: 'packet-expiring-lease',
        workflow_id: 'implementation_new',
        lease_expires_at: new Date(Date.now() + 20).toISOString(),
      }),
    );

    const expiringDevelop = required(config.workflows.implementation_new, 'implementation-new workflow').stages.find(
      (stage) => stage.kind === 'develop',
    );

    const expiringDeveloperStage = required(expiringDevelop, 'implementation-new developer stage');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(() => validateDevelopmentStagePacket(config, expiringPacket, expiringDeveloperStage.id)).toThrow(
      /ownership lease/,
    );
  },

  'delivery fails closed until configured validators and tester artifacts pass'() {
    const fixture = deliveryFixture();

    const {
      config,
      packet,
      fingerprint,
      evidenceAuthority,
      implementationResult,
      testerInstruction,
      validators,
      testReceipt,
      input,
      issueValidation,
      issueTest,
    } = fixture;

    expect(() =>
      issueValidation(required(validators[0], 'first validation receipt'), { packet_digest: 'z'.repeat(64) }),
    ).toThrow(/packet digest/);
    const baselineValidation = required(validators[0], 'first validation receipt');
    const failedValidation = issueValidation(baselineValidation, { verdict: 'fail' });
    expect(failedValidation.validator_role).toBe(baselineValidation.validator_role);
    expect(failedValidation.packet_id).toBe(packet.packet_id);
    expect(failedValidation.packet_digest).toBe(packet.digest);
    expect(failedValidation.implementation_fingerprint).toBe(fingerprint);

    const prepare = (receipts: ValidationReceipt[], result = testReceipt, target = input) =>
      prepareDeliveryInstruction(config, packet, target, receipts, testerInstruction, result, evidenceAuthority);

    expect(() => prepare(validators.slice(0, 1))).toThrow(/validator gate/);
    expect(() => prepare(validators.slice(0, 2), issueTest(testReceipt, { status: 'fail' }))).toThrow(/test gate/);
    expect(() =>
      prepare(validators.slice(0, 2), issueTest(testReceipt, { instruction_id: 'test-instruction-other' })),
    ).toThrow(/test receipt instruction binding/);
    expect(() =>
      prepare(validators.slice(0, 2).map((receipt) => issueValidation(receipt, { evidence_refs: [] }))),
    ).toThrow(/evidence/);
    expect(() =>
      prepare(
        validators
          .slice(0, 2)
          .map((receipt) => (receipt.validator_role === failedValidation.validator_role ? failedValidation : receipt)),
      ),
    ).toThrow(/validator gate is incomplete/);
    expect(() => prepare(validators.slice(0, 2), issueTest(testReceipt, { evidence_refs: [] }))).toThrow(/evidence/);
    expect(() => prepare(validators.map((receipt) => ({ ...receipt })))).toThrow(/issuer/);
    expect(() =>
      prepare(validators, testReceipt, { ...input, do_not_deploy: ['agent-runtime.config.v1.yaml'] }),
    ).toThrow(/contradictory/);
    expect(() =>
      prepare(validators, testReceipt, {
        ...input,
        created: ['agent-runtime.config.v1.yaml'],
        modified: ['agent-runtime.config.v1.yaml'],
      }),
    ).toThrow(/created and modified/);
    expect(() => prepare(validators, testReceipt, { ...input, destination: '../../outside' })).toThrow(/destination/);
    expect(() =>
      prepare(validators, testReceipt, {
        ...input,
        created: ['agent-runtime-new/TESTING.md'],
        modified: ['agent-runtime.config.v1.yaml', 'agent-runtime-new/src/orchestration/mastra-boundary.ts'],
        deploy: ['agent-runtime-new/TESTING.md'],
        do_not_deploy: [],
        order: ['agent-runtime-new/TESTING.md'],
      }),
    ).toThrow(/not covered/);

    const instruction = prepare(validators.slice(0, 2));

    expect(instruction.schema).toBe('DeliveryInstruction/v1');
    expect(Object.isFrozen(instruction)).toBe(true);
    expect(instruction.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(() => validateImplementationResult(packet, { ...implementationResult, digest: '0'.repeat(64) })).toThrow(
      /digest/,
    );

    const deliveryReceipt = buildDeliveryReceipt(config, instruction, {
      receipt_id: 'delivery-receipt-1',
      status: 'approved',
      evidence_refs: ['artifact://delivery-result'],
    });

    expect(deliveryReceipt.instruction_digest).toBe(instruction.digest);
    expect(deliveryReceipt.implementation_fingerprint).toBe(fingerprint);
    expect(Object.isFrozen(deliveryReceipt)).toBe(true);
    expect(() =>
      validateDeliveryReceipt(config, { ...deliveryReceipt, instruction_digest: '0'.repeat(64) }, instruction),
    ).toThrow(/instruction binding/);
    expectSecurityGate(fixture);
  },
};
