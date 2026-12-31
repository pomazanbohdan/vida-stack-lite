import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { loadRuntimeConfig } from '../../src/config/runtime-config.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import {
  executeDocumentationClearOperation,
  produceDocumentationClearCheckpoint,
} from '../../src/documentation/clear.ts';
import type { HostStateStore, WorkIdentity, WorkState } from '../../src/host-state.ts';
import { acquireLocalSourceWriterLease } from '../../src/orchestration/local-work-admission.ts';
import type { suspendLocalWork } from '../../src/orchestration/suspend-local-work.ts';
import {
  ownerRecoveryPreviewJournal,
  ownerRecoveryPreviewRequest,
  persistJournalFixture,
  type OwnerRecoveryContext,
} from './owner-recovery-fixture.ts';
import {
  bundleRoot,
  clone,
  commitHostState,
  firstJournalItem,
  firstOf,
  firstTicket,
  fixture,
  frozenContour,
  next,
  parseJsonRecord,
  presentSnapshot,
  readPresentSnapshot,
  requiredValue,
  writerFixture,
  type DeepMutable,
  type MutableHostStateWrite,
  type PresentHostSnapshot,
  type TestJournal,
} from './host-state-test-shared.ts';

type LifecycleArtifact = WorkState['lifecycle']['references'][number];

export interface ReadonlyReleaseContext {
  readonly store: HostStateStore;
  readonly identity: WorkIdentity;
  readonly root: string;
  readonly sourceLeaseConfig: ReturnType<typeof loadRuntimeConfig>;
  readonly ownerRecovery: {
    readonly previewJournal: () => TestJournal;
    readonly previewRequest: (
      initial: PresentHostSnapshot,
      journal?: TestJournal,
    ) => Parameters<typeof suspendLocalWork>[0];
    readonly persist: (journal: TestJournal) => void;
  };
}

export function readonlyReleaseContext(
  host: OwnerRecoveryContext & Pick<ReadonlyReleaseContext, 'sourceLeaseConfig'>,
): ReadonlyReleaseContext {
  return {
    store: host.store,
    identity: host.identity,
    root: host.root,
    sourceLeaseConfig: host.sourceLeaseConfig,
    ownerRecovery: {
      previewJournal: () => ownerRecoveryPreviewJournal(host),
      previewRequest: (initial, journal) => ownerRecoveryPreviewRequest(host, initial, journal),
      persist: (journal) => persistJournalFixture(host, journal),
    },
  };
}

export function markFixtureDelivered(
  input: MutableHostStateWrite,
  closeout: { clear_id: string; path: string; sha256: string },
): MutableHostStateWrite {
  const work = input.nextWork;
  const lifecycle = work.lifecycle;
  const fingerprint = 'a'.repeat(64);
  lifecycle.phase = 'DELIVERY';
  lifecycle.seal = {
    sealed_revision: work.revision,
    sealed_at: new Date().toISOString(),
    implementation_fingerprint: fingerprint,
  };
  lifecycle.assurance.review_generation = 1;
  lifecycle.assurance.delivery_cycle_id = `delivery-${work.binding.lifecycle_work_id}`;

  const reference = (
    kind: LifecycleArtifact['kind'],
    id: string,
    extra: Partial<LifecycleArtifact> = {},
  ): DeepMutable<LifecycleArtifact> =>
    clone({
      schema: 'LifecycleArtifactReference/v1',
      kind,
      artifact_schema: 'Evidence/v1',
      record_id: `${id}-${work.binding.lifecycle_work_id}`,
      path: `.agent/${id}-${work.binding.lifecycle_work_id}.json`,
      sha256: 'd'.repeat(64),
      source_revision: lifecycle.source_revision,
      scope_id: lifecycle.scope.scope_id,
      ac_ids: ['AC-1'],
      generation: null,
      implementation_fingerprint: null,
      delivery_cycle_id: null,
      principal: null,
      decision: null,
      disposition: 'current',
      ...extra,
    });

  const requiredKinds: readonly LifecycleArtifact['kind'][] = [
    'source_plan',
    'acceptance_manifest',
    'implementation_scope',
    'platform_knowledge',
    'implementation_policy',
    'change_impact_pre',
  ];

  lifecycle.references = [
    ...requiredKinds.map((kind) => reference(kind, kind)),
    reference('execution_approval', 'approval', { decision: 'approved' }),
    reference('documentation_validation', 'docs-pre', { decision: 'pass' }),
    reference('implementation_result', 'implementation', { implementation_fingerprint: fingerprint }),
    reference('documentation_clear', 'docs-closeout', {
      decision: 'pass',
      generation: 1,
      record_id: closeout.clear_id,
      path: closeout.path,
      sha256: closeout.sha256,
      implementation_fingerprint: fingerprint,
    }),
    reference('delivery_manifest', 'manifest', {
      implementation_fingerprint: fingerprint,
      delivery_cycle_id: lifecycle.assurance.delivery_cycle_id,
    }),
  ];

  for (let index = 1; index <= 3; index++) {
    lifecycle.references.push(
      reference('review_receipt', `review-${index}`, {
        generation: 1,
        implementation_fingerprint: fingerprint,
        principal: `reviewer-${index}`,
        decision: 'pass',
      }),
      reference('reverse_validation', `reverse-${index}`, {
        generation: 1,
        implementation_fingerprint: fingerprint,
        principal: `reverse-reviewer-${index}`,
        decision: 'pass',
      }),
    );
  }

  return input;
}

async function prepareFollowUpClear(input: Parameters<typeof executeDocumentationClearOperation>[0]) {
  const persist = async (checkpoint: ReturnType<typeof produceDocumentationClearCheckpoint>) => {
    if (checkpoint.status !== 'pass') throw new Error('CLEAR fixture blocked: ' + checkpoint.gaps.join(', '));
    const file = `.agent/work/${input.work_id}/documentation-${checkpoint.phase}-0001.v1.json`;
    await writeFile(path.join(input.repository_root, file), JSON.stringify(checkpoint, null, 2) + '\n', {
      flag: 'wx',
      mode: 0o600,
    });

    return file;
  };

  const baseline = produceDocumentationClearCheckpoint({ ...input, cycle: 1, phase: 'baseline' });
  const baselinePath = await persist(baseline);

  const closeout = produceDocumentationClearCheckpoint({
    ...input,
    cycle: 1,
    phase: 'closeout',
    baseline,
    baseline_path: baselinePath,
  });

  const file = await persist(closeout);
  const verified = await executeDocumentationClearOperation(input, 'verify');

  if (verified.status !== 'verified' || verified.path !== file || verified.checkpoint_digest !== closeout.digest)
    throw new Error('CLEAR fixture differs from the verified closeout');

  return { ...verified, status: closeout.status, clear_id: closeout.clear_id };
}

export async function clearContextFor(
  workId: string,
  ctx: Pick<ReadonlyReleaseContext, 'root'>,
  mode: 'publish' | 'follow-up',
) {
  const { root } = ctx;

  const write = async (relative: string, content: string | Uint8Array) => {
    const file = path.join(root, relative);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
  };

  if (!(await Bun.file(path.join(root, 'agent-runtime.config.v1.yaml')).exists())) {
    await mkdir(path.join(root, '.git'));
    await write('AGENTS.md', '# Fixture\n');
    await write('AGENT.sidecar.md', '# Fixture\n');

    const config = (await readFile(path.join(bundleRoot, 'templates/agent-runtime.config.template.v1.yaml'), 'utf8'))
      .replaceAll('{{REPOSITORY}}', 'project-repository')
      .replaceAll('{{REPOSITORY_PREFIX}}', 'PROJECTREPOSITORY')
      .replaceAll('{{PRODUCT_PREFIX}}', 'PROJECT')
      .replaceAll('{{PROJECT}}', 'project')
      .replaceAll('{{BUNDLE}}', 'vida-agent');

    await write('agent-runtime.config.v1.yaml', config);
    await write(
      'vida-agent/schemas/documentation-policy.v1.schema.json',
      await readFile(path.join(bundleRoot, 'schemas/documentation-policy.v1.schema.json')),
    );
    await write('vida-agent/TESTING.md', 'fixture testing\n');
    await write('docs/creatio/map.md', 'map\n');
    await write('docs/agent-instructions/index.md', 'index\n');
    await write('docs/agent-instructions/current.md', 'current\n');
    await write(
      'docs/agent-instructions/documentation-policy.v1.json',
      JSON.stringify({
        schema: 'DocumentationPolicy/v1',
        policy_id: 'host-clear',
        project_id: 'project',
        source_path: 'docs/agent-instructions/documentation-policy.v1.json',
        owner: 'project:project',
        required: true,
        canonical_roots: ['docs/agent-instructions'],
        map_paths: ['docs/agent-instructions/index.md'],
        excluded_roots: ['.agent', '.planning'],
        changelog_required: false,
        changelog_path: null,
        relations: ['owns'],
        updated_at: new Date().toISOString(),
      }) + '\n',
    );
  }

  const context = {
    repository_root: root,
    repository_id: 'project-repository',
    project_id: 'project',
    work_id: workId,
  };

  await write(
    `.agent/work/${workId}/scope.json`,
    JSON.stringify({
      schema: 'ImplementationScope/v1',
      work_id: workId,
      source_revision: 'source',
      allowed_paths: ['src/task.ts'],
    }) + '\n',
  );
  const input = { ...context, source_revision: 'source', scope_paths: ['src/task.ts'] };

  // Exercise native publication once. Each subsequent Work starts its own verified cycle.
  if (mode === 'follow-up') return { context, closeout: await prepareFollowUpClear(input) };

  await executeDocumentationClearOperation(input, 'baseline');
  const closeout = await executeDocumentationClearOperation(input, 'closeout');
  const record = parseJsonRecord(await readFile(path.join(root, closeout.path), 'utf8'));

  if (!isStringValue(record.clear_id)) throw new Error('documentation CLEAR record has no clear_id');

  return { context, closeout: { ...closeout, clear_id: record.clear_id } };
}

export function completedReadOnlyRequest(
  initial: PresentHostSnapshot,
  journal: TestJournal,
  userRequestPointer: string,
  ctx: Pick<ReadonlyReleaseContext, 'store' | 'identity' | 'root'>,
): Parameters<typeof suspendLocalWork>[0] {
  const { store, identity, root } = ctx;

  return {
    store,
    identity: { ...identity },
    journal,
    expectedWork: initial.workVersion,
    expectedLedger: initial.ledgerVersion,
    nativeSessionHandle: 'thread',
    userRequestPointer,
    requestIntent: 'linked_correction',
    documentationContext: {
      repository_root: root,
      repository_id: identity.repository_id,
      project_id: firstOf(identity.project_ids, 'completed readonly project'),
      work_id: identity.work_id,
    },
  };
}

export function writerAcquire(
  host: PresentHostSnapshot,
  ctx: Pick<ReadonlyReleaseContext, 'root' | 'sourceLeaseConfig' | 'store' | 'identity'>,
) {
  const { root, sourceLeaseConfig, store, identity } = ctx;

  return presentSnapshot(
    acquireLocalSourceWriterLease({
      repositoryRoot: root,
      config: sourceLeaseConfig,
      store,
      identity: {
        ...identity,
        work_id: requiredValue(host.work.binding.lifecycle_work_id, 'writer lifecycle work id'),
      },
      nativeSessionHandle: 'thread',
      stageId: 'develop_fix',
      assignmentIndex: 0,
      expectedWork: host.workVersion,
      expectedLedger: host.ledgerVersion,
    }),
  );
}

export function readyFrozenContour(ctx: Pick<ReadonlyReleaseContext, 'store' | 'identity'>) {
  const { store, identity } = ctx;
  const ready = next(readPresentSnapshot(store, identity));
  ready.nextWork.lease = null;
  firstTicket(ready.nextLedger).status = 'ready_for_handoff';
  const freeze = next(commitHostState(ready));
  freeze.nextLedger.contours.push(frozenContour(freeze.nextLedger));
  freeze.nextLedger.open_generation++;

  return freeze;
}

export async function unknownReadonlyFixture(
  ctx: ReadonlyReleaseContext,
  resourceFree = false,
  config?: ReturnType<typeof loadRuntimeConfig>,
): Promise<{
  readonly initial: PresentHostSnapshot;
  readonly journal: TestJournal;
  readonly request: Parameters<typeof suspendLocalWork>[0];
}> {
  const cfg = config ?? ctx.sourceLeaseConfig;
  const prepared = await writerFixture('work', 'file:src/task.ts', cfg);
  const seed = resourceFree ? prepared.seed : fixture();

  if (!resourceFree) {
    seed.nextWork.binding = prepared.seed.nextWork.binding;
    seed.nextWork.lifecycle = prepared.seed.nextWork.lifecycle;
    firstTicket(seed.nextLedger).source_revision = prepared.source.digest;
  }

  const initial = commitHostState(seed);
  const journal = ctx.ownerRecovery.previewJournal();
  journal.resume_status = 'issued_outcome_uncertain';
  journal.state.source_scope = {
    schema: prepared.source.schema,
    entries: prepared.source.entries.map((entry) => ({ ...entry })),
    digest: prepared.source.digest,
  };
  firstJournalItem(journal).issue_id = 'old-issued-unknown';
  firstJournalItem(journal).request.config_digest = initial.work.binding.config_digest;
  firstJournalItem(journal).request.scope_digest = prepared.source.digest;
  journal.version = { revision: 1, digest: canonicalJsonDigest(journal.state) };
  ctx.ownerRecovery.persist(journal);

  return { initial, journal, request: { ...ctx.ownerRecovery.previewRequest(initial, journal), config: cfg } };
}

export function archiveReadonlyFixture(context: ReadonlyReleaseContext) {
  const previewJournal = () => {
    const preview = context.ownerRecovery.previewJournal();
    firstOf(preview.state.items, 'preview item').request.action_id = 'a'.repeat(64);

    return preview;
  };

  return unknownReadonlyFixture({ ...context, ownerRecovery: { ...context.ownerRecovery, previewJournal } }, true);
}
