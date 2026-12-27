import assert from 'node:assert/strict';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { isNumberValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { type StateVersion } from '../../src/host-state.ts';
import { admittedInput, createInitialSourceWorkFixture } from './initial-source-work-fixture.js';
import { type FailedFinalCorrectionFixture } from './failed-final-correction-fixture.ts';

function isStateVersion(value: unknown): value is StateVersion {
  return (
    isRecord(value) &&
    isNumberValue(value.revision) &&
    Number.isSafeInteger(value.revision) &&
    value.revision > 0 &&
    isStringValue(value.digest) &&
    /^[a-f0-9]{64}$/.test(value.digest)
  );
}

const initialSourceRunArguments = (
  sourceFixture: Awaited<ReturnType<typeof createInitialSourceWorkFixture>>,
): string[] => {
  const input = admittedInput(sourceFixture);
  const projectId = sourceFixture.identity.project_ids[0];
  assert.ok(projectId);

  return sourceRunArguments(
    sourceFixture,
    projectId,
    sourceFixture.documents[0],
    sourceFixture.originalSource.digest,
    input.selection,
    'task_execution',
  );
};

const researchFixtureSummary = (actionOrder: number, sourceDigest: string | null) => {
  assert.ok(sourceDigest);
  const sourceId = `fixture-source-${actionOrder}`;

  return JSON.stringify({
    schema: 'VidaResearchObservationOutput/v1',
    topic: `Public CLI research action ${actionOrder}`,
    objective: 'Inspect the fixture without changing code.',
    question: 'What does the fixture show?',
    source_refs: [
      {
        source_id: sourceId,
        source_kind: 'internal',
        locator: `AGENT.sidecar.md#fixture-${actionOrder}`,
        title: 'Fixture sidecar',
        claim: 'AC-CLI-1 SR-CLI-1: the fixture supports read-only research.',
        retrieved_at: '2026-10-07T00:00:00Z',
        version_or_date: '2026-10-07',
        independence_group: 'fixture',
        digest: sourceDigest,
      },
    ],
    findings: [
      {
        finding_id: `fixture-${actionOrder}`,
        statement: 'The fixture source is present.',
        source_ids: [sourceId],
        evidence_class: 'Code',
        status: 'confirmed',
      },
    ],
    uncertainties: [],
    conflicts: [],
    evidence_classes: ['Code'],
    br_ids: [],
    sr_ids: ['SR-CLI-1'],
    ac_ids: ['AC-CLI-1'],
    gap_ids: [],
    options: [
      {
        option_id: 'retain',
        label: 'Retain evidence',
        description: 'Preserve the read-only finding.',
        evidence_refs: [sourceId],
      },
    ],
    recommendation: {
      option_id: 'retain',
      rationale: 'The fixture source supports the finding.',
      evidence_refs: [sourceId],
    },
    completeness: {
      status: 'pass',
      required_questions: ['What does the fixture show?'],
      answered_questions: ['What does the fixture show?'],
      missing_questions: [],
      material_gaps: [],
      external_validation: {
        required: false,
        source_count: 0,
        minimum_sources: 0,
        status: 'not_required',
        live_check: null,
      },
    },
    readiness: 'informational',
  });
};

const expectedVersionArgs = (version: StateVersion) => [
  '--expected-revision',
  String(version.revision),
  '--expected-digest',
  version.digest,
];

function sourceRunArguments(
  fixture: FailedFinalCorrectionFixture | Awaited<ReturnType<typeof createInitialSourceWorkFixture>>,
  projectId: string,
  workPath: string,
  scopeDigest: string,
  selection: FailedFinalCorrectionFixture['producerInput']['selection'],
  workflow: string,
) {
  return [
    '--project-root',
    fixture.root,
    '--repository',
    fixture.config.repository.repository_id,
    '--project',
    projectId,
    '--work-path',
    workPath,
    '--work-id',
    fixture.identity.work_id,
    '--attempt',
    '1',
    '--scope-digest',
    scopeDigest,
    '--team',
    selection.team,
    '--kind',
    selection.kind,
    '--intent',
    selection.intent,
    '--workflow',
    workflow,
  ];
}

export { expectedVersionArgs, researchFixtureSummary, isStateVersion, initialSourceRunArguments, sourceRunArguments };
