import { expect } from 'bun:test';
import { stringify as stringifyYaml } from 'yaml';
import {
  buildDevelopmentTaskPacket,
  canonicalJsonDigest,
  buildFailureArtifact,
  retryDevelopmentTaskPacket,
  sanitizeDiagnostic,
  loadRuntimeConfig,
  validateDevelopmentStagePacket,
} from '../../src/index.ts';
import type { DevelopmentTaskPacketInput } from '../../src/orchestration/mastra-boundary.ts';
import { parseRuntimeConfigYaml } from '../../src/config/runtime-config.ts';
import {
  authorityText,
  repositoryRoot,
  required,
  fixtureProject,
  setFixtureField,
  mutableClone,
  fixtureRoot,
} from './runtime-config-yaml-fixtures.ts';
import { packetInput } from './runtime-config-yaml-packets.ts';

function expectDiagnosticSanitization(config: ReturnType<typeof loadRuntimeConfig>) {
  const sanitizedDiagnostic = sanitizeDiagnostic(
    config,
    [
      'x-amz-signature=aws-signature-secret https://example.test/callback?access_token=query-secret',
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature-secret',
      '-----BEGIN PRIVATE KEY-----\nprivate-key-secret\n-----END PRIVATE KEY-----',
    ].join('\n'),
  );

  for (const secret of ['aws-signature-secret', 'query-secret', 'signature-secret', 'private-key-secret']) {
    expect(sanitizedDiagnostic).not.toContain(secret);
  }

  const nestedDiagnostic = sanitizeDiagnostic(
    config,
    JSON.stringify({
      outer: { client_secret: 'nested-secret', deeper: { authorization: 'nested-token' } },
      entries: [{ api_key: 'array-secret', safe: 'array-visible' }],
      metadata: { count: 3, enabled: true, empty: null },
      safe: 'visible',
    }),
  );

  expect(JSON.parse(nestedDiagnostic)).toEqual({
    outer: { client_secret: '[REDACTED]', deeper: { authorization: '[REDACTED]' } },
    entries: [{ api_key: '[REDACTED]', safe: 'array-visible' }],
    metadata: { count: 3, enabled: true, empty: null },
    safe: 'visible',
  });
  expect(nestedDiagnostic).not.toContain('nested-secret');
  expect(nestedDiagnostic).not.toContain('nested-token');
  expect(nestedDiagnostic).not.toContain('array-secret');

  const encodedNestedDiagnostic = sanitizeDiagnostic(
    config,
    JSON.stringify({
      outer: JSON.stringify({ token: 'encoded-nested-token', password: 'encoded-password' }),
      safe: 'visible',
    }),
  );

  expect(JSON.parse(encodedNestedDiagnostic)).toEqual({
    outer: JSON.stringify({ token: '[REDACTED]', password: '[REDACTED]' }),
    safe: 'visible',
  });
  expect(encodedNestedDiagnostic).not.toContain('encoded-nested-token');
  expect(encodedNestedDiagnostic).not.toContain('encoded-password');
  const encodedArray = ' \t\r\n' + JSON.stringify([{ token: 'hidden', ok: true }]);
  expect(JSON.parse(sanitizeDiagnostic(config, JSON.stringify([encodedArray, '42', 'worker'])))).toEqual([
    JSON.stringify([{ token: '[REDACTED]', ok: true }]),
    '42',
    'worker',
  ]);
  expect(sanitizeDiagnostic(config, '[broken password=hidden')).toBe('[broken password=[REDACTED]');
  const logInjected = sanitizeDiagnostic(config, 'first-line\r\n\u001b[31msecond-line');
  expect(logInjected).not.toMatch(/\p{Cc}/u);
  expect(sanitizeDiagnostic(config, logInjected)).toBe(logInjected);
}

function expectPacketRetry(
  config: ReturnType<typeof loadRuntimeConfig>,
  packet: ReturnType<typeof buildDevelopmentTaskPacket>,
) {
  const failure = buildFailureArtifact(config, {
    failure_id: 'failure-1',
    packet_id: packet.packet_id,
    stage_id: 'develop_fix',
    agent_role: 'developer-orchestrator',
    attempt: packet.attempt,
    error_class: 'TEST_FAILURE',
    log_refs: ['artifact://sanitized-failure'],
    broken_acceptance: ['The failure no longer occurs.'],
    failed_approach_fingerprint: 'b'.repeat(64),
    retryable: true,
    next_route: 'synthesize_task',
    message: 'password=hunter2 secret: swordfish client_secret=oauth-value authorization=Bearer auth-value',
  });

  for (const secret of ['hunter2', 'swordfish', 'oauth-value', 'auth-value']) {
    expect(failure.sanitized_message).not.toContain(secret);
  }

  expect(() =>
    retryDevelopmentTaskPacket(
      config,
      packet,
      { ...failure, sanitized_message: 'private_key=raw-secret' },
      'packet-raw-failure',
      new Date(Date.now() + 120_000).toISOString(),
    ),
  ).toThrow(/not sanitized/);
  expect(() =>
    buildFailureArtifact(config, {
      ...failure,
      failure_id: 'bad-log',
      log_refs: ['local://password=raw'],
      message: 'safe',
    }),
  ).toThrow(/sensitive material|artifact reference/);

  const retryFrom = (cause: typeof failure, id: string) =>
    retryDevelopmentTaskPacket(config, packet, cause, id, new Date(Date.now() + 120_000).toISOString());

  const retry = retryFrom(failure, 'packet-2');

  expect(retry.packet_id).toBe('packet-2');
  expect(retry.attempt).toBe(2);
  expect(retry.failed_approaches).toContain('b'.repeat(64));
  expect(() => retryFrom({ ...failure, stage_id: 'not-a-stage' }, 'packet-stage-mismatch')).toThrow(/failure stage/);
  expect(() => retryFrom({ ...failure, agent_role: 'tester' }, 'packet-role-mismatch')).toThrow(/failed stage/);

  const gatedFailure = buildFailureArtifact(config, {
    ...failure,
    failure_id: 'failure-gated-role',
    stage_id: 'validate_parallel',
    agent_role: 'security-data-validator',
    next_route: 'develop_change',
    message: 'safe gated-role failure',
  });

  expect(() => retryFrom(gatedFailure, 'packet-gated-role')).toThrow(/active failed stage/);
  expect(() => retryFrom({ ...failure, next_route: 'not-a-stage' }, 'packet-route-mismatch')).toThrow(
    /previous workflow/,
  );
  expect(() => retryFrom({ ...failure, next_route: 'prepare_delivery' }, 'packet-route-bypass')).toThrow(
    /valid recovery route/,
  );
  expect(() =>
    retryDevelopmentTaskPacket(
      config,
      { ...packet, acceptance: ['Tampered acceptance.'] },
      failure,
      'packet-tampered',
      new Date(Date.now() + 120_000).toISOString(),
    ),
  ).toThrow(/packet binding/);

  const repeated = buildFailureArtifact(config, {
    ...failure,
    failure_id: 'failure-2',
    packet_id: retry.packet_id,
    attempt: retry.attempt,
    message: failure.sanitized_message,
  });

  expect(() =>
    retryDevelopmentTaskPacket(config, retry, repeated, 'packet-3', new Date(Date.now() + 180_000).toISOString()),
  ).toThrow(/already attempted/);
}

export const retryCases = {
  'issues immutable sanitized packets and prevents repeated failed approaches'() {
    const config = loadRuntimeConfig(repositoryRoot);

    const packet = buildDevelopmentTaskPacket(
      config,
      packetInput({
        packet_id: 'packet-1',
        work_item_id: 'bug-42',
        objective: 'Fix the configured failure.',
        acceptance: ['The failure no longer occurs.'],
        in_scope: ['Shared root cause.'],
        out_of_scope: ['Unrelated refactors.'],
        owned_paths: ['agent-runtime-new/src/orchestration/mastra-boundary.ts'],
        affected_symbols: ['buildDevelopmentTaskPacket'],
        skill_refs: ['skill://gsd-debug'],
        code_evidence_refs: ['agent-runtime-new/src/orchestration/mastra-boundary.ts#buildDevelopmentTaskPacket'],
        diagnostics: [
          {
            error_class: 'AUTH_FAILURE',
            log_ref: 'artifact://sanitized-log',
            message:
              'token=supersecret password="top secret" Bearer hidden private_key=private-secret cookie=cookie-secret api_key=api-secret x-amz-signature=aws-packet-secret https://example.test/callback?access_token=query-packet-secret eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.packet-signature',
          },
        ],
        prohibited_patterns: ['Do not bypass authorization.'],
        security_constraints: ['Do not expose credentials.'],
        source_revision: 'git:abc123+dirty-test',
      }),
    );

    expect(Object.isFrozen(packet)).toBe(true);
    expect(Object.isFrozen(packet.diagnostics)).toBe(true);

    for (const secret of [
      'supersecret',
      'top secret',
      'hidden',
      'private-secret',
      'cookie-secret',
      'api-secret',
      'aws-packet-secret',
      'query-packet-secret',
      'packet-signature',
    ]) {
      expect(required(packet.diagnostics[0], 'first packet diagnostic').message).not.toContain(secret);
    }

    expectDiagnosticSanitization(config);
    const unsanitizedPacket = mutableClone(packet);
    setFixtureField(
      required(unsanitizedPacket.diagnostics[0], 'first packet diagnostic'),
      'message',
      'private_key=raw-secret',
    );
    const { digest: _digest, ...unsignedPacket } = unsanitizedPacket;
    const forgedPacket = { ...unsignedPacket, digest: canonicalJsonDigest(unsignedPacket) };
    expect(() => validateDevelopmentStagePacket(config, forgedPacket, 'develop_fix')).toThrow(/not sanitized/);
    expect(() =>
      buildDevelopmentTaskPacket(
        config,
        packetInput({ diagnostics: [{ error_class: 'AUTH_FAILURE', log_ref: 'token=raw-secret', message: 'safe' }] }),
      ),
    ).toThrow(/artifact reference/);

    expectPacketRetry(config, packet);
  },

  async 'retry packet validation traverses shared ancestors in a converging workflow'() {
    const document = mutableClone(parseRuntimeConfigYaml(authorityText));
    const workflow = required(document.workflows.information_research_light, 'research workflow');
    setFixtureField(workflow, 'max_attempts', 2);

    const researchStage = required(
      workflow.stages.find((stage) => stage.id === 'research_parallel'),
      'parallel research stage',
    );

    const synthesisStage = required(
      workflow.stages.find((stage) => stage.id === 'synthesize_research'),
      'research synthesis stage',
    );

    const alternateResearchId = 'research_parallel_alternate';
    setFixtureField(workflow, 'stages', [
      ...workflow.stages,
      {
        ...structuredClone(researchStage),
        id: alternateResearchId,
        required_after: ['research_parallel'],
      },
    ]);
    setFixtureField(workflow, 'edges', [
      ...workflow.edges,
      ['research_parallel', alternateResearchId],
      [alternateResearchId, synthesisStage.id],
    ]);
    setFixtureField(synthesisStage, 'required_after', [...synthesisStage.required_after, alternateResearchId]);
    const config = loadRuntimeConfig(await fixtureRoot(stringifyYaml(document, { lineWidth: 0 })));
    const project = fixtureProject(config);

    const packetInputForResearch: DevelopmentTaskPacketInput = {
      ...packetInput(),
      workflow_id: 'information_research_light',
      work_item: {
        kind: 'research',
        intent: 'information_research',
        project,
        risk_flags: [],
        labels: [],
      },
    };

    const packet = buildDevelopmentTaskPacket(config, packetInputForResearch);

    const failure = buildFailureArtifact(config, {
      failure_id: 'failure-converging-route',
      packet_id: packet.packet_id,
      stage_id: synthesisStage.id,
      agent_role: 'research-synthesizer',
      attempt: packet.attempt,
      error_class: 'IMPLEMENTATION_FAILURE',
      log_refs: ['artifact://failure/converging-route'],
      broken_acceptance: ['The implementation succeeds.'],
      failed_approach_fingerprint: 'd'.repeat(64),
      retryable: true,
      next_route: researchStage.id,
      message: 'The synthesis failed.',
    });

    const retry = retryDevelopmentTaskPacket(
      config,
      packet,
      failure,
      'packet-converging-route-retry',
      new Date(Date.now() + 120_000).toISOString(),
    );

    expect(retry.attempt).toBe(2);
    expect(retry.packet_id).toBe('packet-converging-route-retry');
  },
};
