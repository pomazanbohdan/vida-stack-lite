import { expect } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { forwardUpdateAuthority, repairAuthority } from '../../bin/run.ts';
import { record, snapshotAuthorityFixture } from './run-entrypoint-shared.ts';
import type { CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import {
  authorityFailure,
  authorityRefusalSelector,
  authorityRecordDigest,
  buildForwardRefusalFixture,
} from './run-entrypoint-forward.ts';

const checkRepeatedGeneration = () => {
  for (const [name, seen] of [
    ['repeated generation', new Set(['selected-generation'])],
    ['parent-chain bound', new Set(Array.from({ length: 8 }, (_, index) => `ancestor-${index}`))],
  ] as const) {
    const root = mkdtempSync(path.join(tmpdir(), 'vida-forward-authority-guard-'));
    let completed = false;

    try {
      const before = readdirSync(root).sort();

      const caught = authorityFailure(() =>
        forwardUpdateAuthority(root, authorityRefusalSelector, '', root, true, seen),
      );

      expect(caught).toMatchObject({
        code: 'GAP-VIDA-RUN-SELECTOR-001',
        message: 'Forward parent chain cycles or exceeds bound.',
      });
      expect(readdirSync(root).sort()).toEqual(before);
      completed = true;
    } finally {
      if (completed) rmSync(root, { recursive: true, force: true });
      else process.stderr.write(`Retained failed forward authority guard fixture (${name}): ${root}\n`);
    }
  }
};

const rejectFirstAuthorityRecord = (
  reader: 'repair' | 'forward',
  kind: 'missing' | 'nonregular' | 'json' | 'scalar' | 'noncanonical' | 'schema' | 'fields',
): void => {
  const root = mkdtempSync(path.join(tmpdir(), `vida-${reader}-authority-${kind}-`));
  const filename = reader === 'repair' ? 'repair-plan.v1.json' : 'forward-intent.v1.json';
  const schema = reader === 'repair' ? 'VidaActiveLauncherRepairPlan/v1' : 'VidaForwardUpdateMaintenance/v1';
  const recordPath = path.join(root, filename);

  const companionRecords =
    reader === 'repair'
      ? ([
          ['repair-authorization.v1.json', 'VidaActiveLauncherRepairAuthorization/v1'],
          ['repair-decision.v1.json', 'VidaActiveLauncherRepairDecision/v1'],
          ['repair-selector-commit.v1.json', 'VidaActiveLauncherRepairSelectorCommit/v1'],
        ] as const)
      : ([
          ['forward-authorization.v1.json', 'VidaForwardUpdateAuthorization/v1'],
          ['forward-decision.v1.json', 'VidaForwardUpdateDecision/v1'],
          ['forward-selector-commit.v1.json', 'VidaForwardUpdateSelectorCommit/v1'],
          ['parent-selector.v1.json', 'ActiveRuntimeSelector/v1'],
          ['maintenance-lock.released.v1.json', 'VidaForwardUpdateMaintenance/v1'],
          ['maintenance-release.v1.json', 'VidaForwardUpdateRelease/v1'],
          ['cutoff-witness.json', 'VidaNewWorkCutoffWitness/v1'],
        ] as const);

  let completed = false;

  try {
    if (kind === 'nonregular') mkdirSync(recordPath);

    if (kind === 'json') writeFileSync(recordPath, '{');

    if (kind === 'scalar') writeFileSync(recordPath, 'null\n');

    if (kind === 'noncanonical') writeFileSync(recordPath, `{"schema":"${schema}","controlled":true}\n`);

    if (kind === 'schema')
      writeFileSync(recordPath, `${JSON.stringify({ schema: 'WrongControlledSchema' }, null, 2)}\n`);

    if (kind === 'fields') {
      writeFileSync(recordPath, `${JSON.stringify({ schema, unexpected: 'negative decoder input' }, null, 2)}\n`);

      for (const [name, companionSchema] of companionRecords)
        writeFileSync(path.join(root, name), `${JSON.stringify({ schema: companionSchema }, null, 2)}\n`);
    }

    const before = snapshotAuthorityFixture(root);

    const caught = authorityFailure(() => {
      if (reader === 'repair') repairAuthority(root, authorityRefusalSelector, '', root, true);
      else forwardUpdateAuthority(root, authorityRefusalSelector, '', root, true);
    });

    const message =
      kind === 'json'
        ? 'Cutover authority is invalid.'
        : kind === 'missing'
          ? 'Cutover authority is missing.'
          : kind === 'nonregular'
            ? 'Cutover authority is not a regular file.'
            : kind === 'fields'
              ? reader === 'repair'
                ? 'Repair authority is invalid.'
                : 'Forward update proof is invalid.'
              : 'Cutover authority has an invalid shape or encoding.';

    expect(caught).toMatchObject({
      code: 'GAP-VIDA-RUN-SELECTOR-001',
      message,
    });
    expect(snapshotAuthorityFixture(root)).toEqual(before);
    completed = true;
  } finally {
    if (completed) rmSync(root, { recursive: true, force: true });
    else process.stderr.write(`Retained failed ${reader} authority ${kind} fixture: ${root}\n`);
  }
};

const checkMalformedRepair = () => {
  for (const kind of ['missing', 'nonregular', 'json', 'scalar', 'noncanonical', 'schema', 'fields'] as const)
    rejectFirstAuthorityRecord('repair', kind);
};

function checkMalformedRepairEvidence() {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-repair-review-evidence-'));
  let completed = false;

  try {
    const invalidEvidence: readonly unknown[] = [
      [],
      [{ kind: 'correctness' }, { kind: 'security' }, { kind: 'other' }],
      [null],
      'string control',
    ];

    for (const evidence of invalidEvidence) {
      const authorization = {
        schema: 'VidaActiveLauncherRepairAuthorization/v1',
        repair_id: authorityRefusalSelector.generation,
        operator: 'fixture-owner',
        outcome: 'approved',
        pointer: 'fixture:invalid-review-evidence',
        old_generation: 'parent-generation',
        old_selector_sha256: 'c'.repeat(64),
        old_payload_manifest_sha256: 'd'.repeat(64),
        old_launcher_sha256: 'e'.repeat(64),
        new_payload_manifest_sha256: 'b'.repeat(64),
        new_launcher_sha256: 'f'.repeat(64),
        evidence,
      };

      const plan = {
        schema: 'VidaActiveLauncherRepairPlan/v1',
        repair_id: authorityRefusalSelector.generation,
        operator: 'fixture-owner',
        parent_cutover_id: 'parent-generation',
        parent_selector_sha256: 'c'.repeat(64),
        parent_payload_manifest_sha256: 'd'.repeat(64),
        parent_launcher_sha256: 'e'.repeat(64),
        successor_payload_manifest_sha256: 'b'.repeat(64),
        successor_launcher_sha256: 'f'.repeat(64),
        archive_manifest_sha256: 'a'.repeat(64),
        authorization_sha256: authorityRecordDigest(authorization),
      };

      const selectorIntent: Parameters<typeof repairAuthority>[1] = {
        schema: 'ActiveRuntimeSelector/v1',
        generation: authorityRefusalSelector.generation,
        runtime: 'vida-agent',
        bundle_root: 'vida-agent',
        config_path: 'agent-runtime.config.v1.yaml',
        archive_manifest_sha256: plan.archive_manifest_sha256,
        plan_sha256: authorityRecordDigest(plan),
        payload_manifest_sha256: plan.successor_payload_manifest_sha256,
        state_policy: 'clean_start_no_ticket_transfer',
      };

      const decision = {
        schema: 'VidaActiveLauncherRepairDecision/v1',
        repair_id: selectorIntent.generation,
        operator: plan.operator,
        plan_sha256: selectorIntent.plan_sha256,
        authorization_sha256: plan.authorization_sha256,
        selector_intent_sha256: authorityRecordDigest(selectorIntent),
        outcome: 'approved',
      };

      const selector = {
        ...selectorIntent,
        activation_decision_sha256: authorityRecordDigest(decision),
      };

      const selectorSha = authorityRecordDigest(selector);

      const commit = {
        schema: 'VidaActiveLauncherRepairSelectorCommit/v1',
        repair_id: selector.generation,
        plan_sha256: selector.plan_sha256,
        decision_sha256: selector.activation_decision_sha256,
        selector_sha256: selectorSha,
      };

      writeFileSync(path.join(root, 'repair-plan.v1.json'), record(plan));
      writeFileSync(path.join(root, 'repair-authorization.v1.json'), record(authorization));
      writeFileSync(path.join(root, 'repair-decision.v1.json'), record(decision));
      writeFileSync(path.join(root, 'repair-selector-commit.v1.json'), record(commit));
      const before = snapshotAuthorityFixture(root);
      const caught = authorityFailure(() => repairAuthority(root, selector, selectorSha, root, true));

      expect(caught).toMatchObject({
        code: 'GAP-VIDA-RUN-SELECTOR-001',
        message: 'Repair review bindings are invalid.',
      });
      expect(snapshotAuthorityFixture(root)).toEqual(before);
    }

    completed = true;
  } finally {
    if (completed) rmSync(root, { recursive: true, force: true });
    else process.stderr.write(`Retained failed repair review-evidence fixture: ${root}\n`);
  }
}

const checkMalformedForward = () => {
  for (const kind of ['missing', 'nonregular', 'json', 'scalar', 'noncanonical', 'schema', 'fields'] as const)
    rejectFirstAuthorityRecord('forward', kind);
};

function checkLinkedForwardRecords() {
  const changedMemberFieldCases: readonly [
    string,
    'path' | 'old_sha256' | 'new_sha256' | 'old_size' | 'new_size',
    CanonicalJsonValue,
  ][] = [
    ['path', 'path', null],
    ['old digest', 'old_sha256', 7],
    ['new digest', 'new_sha256', null],
    ['old size', 'old_size', '1'],
    ['new size', 'new_size', null],
  ];

  const cases: readonly {
    name: string;
    change: Parameters<typeof buildForwardRefusalFixture>[1];
    message: string;
  }[] = [
    {
      name: 'plan required header type',
      change: ({ plan }) => {
        plan.parent_generation = 7;
      },
      message: 'Forward update proof is invalid.',
    },
    {
      name: 'authorization required header type',
      change: ({ authorization }) => {
        authorization.pointer = null;
      },
      message: 'Forward update proof is invalid.',
    },
    {
      name: 'authorization missing evidence',
      change: ({ authorization }) => {
        delete authorization.evidence;
      },
      message: 'Forward update proof is invalid.',
    },
    {
      name: 'optional first admitted attempt type',
      change: ({ plan }) => {
        plan.first_admitted_work_attempt = true;
      },
      message: 'Forward update records are invalid.',
    },
    {
      name: 'changed collection type',
      change: ({ plan }) => {
        plan.changed = null;
      },
      message: 'Forward update records are invalid.',
    },
    {
      name: 'preserved collection type',
      change: ({ plan }) => {
        plan.preserved_mutable_outputs = null;
      },
      message: 'Forward update records are invalid.',
    },
    {
      name: 'changed collection member type',
      change: ({ plan }) => {
        plan.changed = [null];
      },
      message: 'Forward update records are invalid.',
    },
    ...changedMemberFieldCases.map(([fieldName, field, value]) => ({
      name: `changed collection member ${fieldName} type`,
      change: ({ plan }: { plan: Record<string, CanonicalJsonValue> }) => {
        plan.changed = [
          {
            path: 'vida-agent/bin/run.mjs',
            old_sha256: 'd'.repeat(64),
            new_sha256: 'e'.repeat(64),
            old_size: 1,
            new_size: 1,
            [field]: value,
          },
        ];
      },
      message: 'Forward update records are invalid.',
    })),
    {
      name: 'parent selector missing required fields',
      change: ({ parent }) => {
        for (const key of ['generation', 'runtime', 'bundle_root', 'config_path', 'plan_sha256']) delete parent[key];
      },
      message: 'Forward parent selector is invalid.',
    },
    {
      name: 'parent selector extra field',
      change: ({ parent }) => {
        parent.unexpected = 'untrusted fixture field';
      },
      message: 'Forward parent selector is invalid.',
    },
    {
      name: 'review evidence wrong length',
      change: ({ authorization }) => {
        authorization.evidence = [];
      },
      message: 'Forward review bindings are invalid.',
    },
    {
      name: 'review evidence wrong kinds',
      change: ({ evidence }) => {
        const first = evidence[0];

        if (!first) throw new Error('forward review fixture item is missing');
        evidence[0] = { ...first, kind: 'other' };
      },
      message: 'Forward review bindings are invalid.',
    },
    {
      name: 'review evidence null',
      change: ({ authorization }) => {
        authorization.evidence = null;
      },
      message: 'Forward review bindings are invalid.',
    },
    {
      name: 'review evidence string',
      change: ({ authorization }) => {
        authorization.evidence = 'untrusted parser input';
      },
      message: 'Forward review bindings are invalid.',
    },
    {
      name: 'kind-valid review item with invalid status',
      change: ({ evidence }) => {
        const first = evidence[0];

        if (!first) throw new Error('forward review fixture item is missing');
        evidence[0] = { ...first, status: 'reviewed' };
      },
      message: 'Forward review evidence is invalid.',
    },
    {
      name: 'kind-valid review item with invalid field shape',
      change: ({ evidence }) => {
        const first = evidence[0];

        if (!first) throw new Error('forward review fixture item is missing');
        evidence[0] = { ...first, path: null };
      },
      message: 'Forward review evidence is invalid.',
    },
  ];

  for (const scenario of cases) {
    const root = mkdtempSync(path.join(tmpdir(), 'vida-forward-linked-refusal-'));
    let completed = false;

    try {
      const { selector, selectorSha } = buildForwardRefusalFixture(root, scenario.change);
      const before = snapshotAuthorityFixture(root, true);
      const caught = authorityFailure(() => forwardUpdateAuthority(root, selector, selectorSha, root, true));

      expect(caught).toMatchObject({ code: 'GAP-VIDA-RUN-SELECTOR-001', message: scenario.message });
      expect(snapshotAuthorityFixture(root, true)).toEqual(before);
      completed = true;
    } finally {
      if (completed) rmSync(root, { recursive: true, force: true });
      else process.stderr.write(`Retained failed forward linked refusal (${scenario.name}): ${root}\n`);
    }
  }
}

export {
  checkRepeatedGeneration,
  checkMalformedRepair,
  checkMalformedRepairEvidence,
  checkMalformedForward,
  checkLinkedForwardRecords,
};
