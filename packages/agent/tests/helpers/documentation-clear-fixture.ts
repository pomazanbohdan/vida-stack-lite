import { configuredTestContext } from '../configured-context.ts';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as runtime from '../../src/index.ts';
import type { DocumentationClearCheckpoint, DocumentationClearInput } from '../../src/documentation/clear.ts';
import { linkFixtureFile } from '../../tooling/admission-gate-fixture.js';
import { parseDocumentationPolicyFixture, readCheckpoint } from './documentation-clear-checkpoint.ts';

export const doc = 'docs/agent-instructions/current.md';
export const policyPath = 'docs/agent-instructions/documentation-policy.v1.json';
export const mapPath = 'docs/agent-instructions/index.md';
export const logPath = 'docs/agent-instructions/agent-instructions.changelog.jsonl';
const work = '.agent/work/clear-zombies/';
export const scopePath = work + 'scope.json';
export const baselinePath = work + 'documentation-baseline-0001.v1.json';
export const closeoutPath = work + 'documentation-closeout-0001.v1.json';
export const after = 'current, revised\n';
export const digest = (body: string | Uint8Array) => createHash('sha256').update(body).digest('hex');

export const documentRow = (path: string, body: string) => ({
  path,
  sha256: digest(body),
  size: Buffer.byteLength(body),
});

export const line = <T extends object>(value: T) => JSON.stringify(value) + '\n';

export function resign({ digest: _digest, ...body }: DocumentationClearCheckpoint) {
  return { ...body, digest: runtime.canonicalJsonDigest(body) };
}

const { repositoryRoot, config, context } = configuredTestContext();

const clearFixtureSourceText: Readonly<
  Record<'AGENTS.md' | 'AGENT.sidecar.md' | 'agent-runtime.config.v1.yaml', string>
> = Object.freeze({
  'AGENTS.md': readFileSync(path.join(repositoryRoot, 'AGENTS.md'), 'utf8'),
  'AGENT.sidecar.md': readFileSync(path.join(repositoryRoot, 'AGENT.sidecar.md'), 'utf8'),
  'agent-runtime.config.v1.yaml': readFileSync(path.join(repositoryRoot, 'agent-runtime.config.v1.yaml'), 'utf8'),
});

type ClearOperationInput = Omit<DocumentationClearInput, 'phase' | 'baseline' | 'baseline_path'>;

const schema = 'schemas/documentation-policy.v1.schema.json';
const schemaBytes = readFileSync(path.resolve(import.meta.dirname, '../..', schema));

type Operation = Awaited<ReturnType<typeof runtime.executeDocumentationClearOperation>>;

type Options = { changelogRequired?: boolean; shortRoot?: boolean };

function requiredProjectId(): string {
  const projectId = context.project_ids[0];

  if (!projectId) throw new Error('Configured test context has no project ID.');

  return projectId;
}

function fixture(root: string, options: Options) {
  const file = (relative: string) => path.join(root, relative);
  const read = (relative: string) => readFileSync(file(relative));

  const write = (relative: string, body: string | Uint8Array) => {
    const target = file(relative);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, body);
  };

  const checkpoint = (relative: string) => readCheckpoint(file(relative));
  const policyRecord = () => parseDocumentationPolicyFixture(read(policyPath).toString('utf8'), policyPath);
  const remove = (relative: string) => unlinkSync(file(relative));
  const exists = (relative: string) => existsSync(file(relative));

  mkdirSync(file('.git'));

  for (const [relative, body] of Object.entries(clearFixtureSourceText)) write(relative, body);
  write(config.runtime.bundle + '/' + schema, schemaBytes);
  write(config.runtime.bundle + '/TESTING.md', 'fixture testing\n');
  write('docs/creatio/map.md', 'map\n');
  write(mapPath, 'index\n');
  write(doc, 'current\n');

  const input: ClearOperationInput = {
    repository_root: root,
    repository_id: runtime.loadRuntimeConfig(root).repository.repository_id,
    project_id: requiredProjectId(),
    work_id: 'clear-zombies',
    source_revision: 'source-1',
    scope_paths: [doc],
  };

  const { scope_paths: allowed_paths, ...workInput } = input;

  const scope = {
    schema: 'ImplementationScope/v1',
    work_id: input.work_id,
    source_revision: input.source_revision,
    allowed_paths,
  };

  write(scopePath, line(scope));

  const policy = {
    schema: 'DocumentationPolicy/v1',
    policy_id: 'clear-zombies',
    project_id: input.project_id,
    source_path: policyPath,
    owner: 'project:refactoring',
    required: true,
    canonical_roots: ['docs/agent-instructions'],
    map_paths: [mapPath],
    excluded_roots: ['.agent', '.planning'],
    changelog_required: options.changelogRequired ?? false,
    changelog_path: options.changelogRequired ? logPath : null,
    relations: ['owns'],
    updated_at: new Date().toISOString(),
  };

  write(policyPath, line(policy));

  if (options.changelogRequired) write(logPath, '');

  const operation = (mode: 'baseline' | 'closeout' | 'verify') =>
    runtime.executeDocumentationClearOperation(input, mode);

  const fromWork = (mode: 'baseline' | 'closeout') => runtime.executeDocumentationClearFromWork(workInput, mode);
  const produce = () => runtime.produceDocumentationClearCheckpoint({ ...input, phase: 'baseline' });
  const validate = (value: DocumentationClearCheckpoint) => runtime.validateDocumentationClearCheckpoint(value, input);
  // First-cycle setup stays bound to this root's project context. Exercise
  // native publication through fromWork and the subsequent operation under test.

  function persist(relative: string, value: DocumentationClearCheckpoint) {
    if (value.status !== 'pass') throw new Error('Invalid CLEAR fixture: ' + value.gaps.join(', '));
    writeFileSync(file(relative), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });

    return checkpoint(relative);
  }

  function baseline() {
    const baseline = persist(baselinePath, produce());

    return {
      baseline,
      baseline_path: baselinePath,
      bytes: read(baselinePath),
      closeInput: { ...input, baseline, baseline_path: baselinePath, phase: 'closeout' as const },
    };
  }

  function reference(result: Operation, checkpoint: DocumentationClearCheckpoint, expected_cycle = 1) {
    return {
      ...input,
      reference_path: result.path,
      reference_sha256: result.sha256,
      reference_id: checkpoint.clear_id,
      expected_cycle,
    };
  }

  async function closed() {
    const { closeInput } = baseline();
    const value = persist(closeoutPath, runtime.produceDocumentationClearCheckpoint({ ...closeInput, cycle: 1 }));
    const result = await operation('verify');

    return { result, checkpoint: value, reference: reference(result, value) };
  }

  function obstruction(socket: boolean) {
    const link = file(socket ? 'docs/agent-instructions/io.sock' : 'docs/agent-instructions/link.md');

    if (!socket) linkFixtureFile(link, file(doc));
    const listener = socket ? Bun.listen({ unix: link, socket: { data() {} } }) : undefined;

    return {
      [Symbol.dispose]() {
        listener?.stop(true);

        if (existsSync(link)) unlinkSync(link);
      },
    };
  }

  function event(
    event_id: string,
    operation: 'init' | 'delete' | 'finalize',
    document_id: string,
    before: string | Buffer,
    after: string,
  ) {
    return {
      schema: 'DocumentationChangeEvent/v1',
      event_id,
      logical_edit_id: event_id,
      work_id: input.work_id,
      source_revision: input.source_revision,
      operation,
      document_id,
      path_before: operation === 'init' ? null : document_id,
      path_after: operation === 'delete' ? null : document_id,
      before_sha256: operation === 'init' ? '0'.repeat(64) : digest(before),
      after_sha256: operation === 'delete' ? '0'.repeat(64) : digest(after),
      actor: 'test:documentation-owner',
      pointer: 'test:' + event_id,
      timestamp: new Date().toISOString(),
    };
  }

  return {
    input,
    workInput,
    read,
    write,
    remove,
    exists,
    scope,
    policyRecord,
    operation,
    fromWork,
    produce,
    validate,
    checkpoint,
    closed,
    baseline,
    obstruction,
    event,
    reference,
  };
}

export async function withClear(run: (f: ReturnType<typeof fixture>) => Promise<void> | void, options: Options = {}) {
  const root = mkdtempSync(path.join(tmpdir(), options.shortRoot ? 'dc-' : 'vida-clear-zombies-'));

  try {
    await run(fixture(root, options));
  } catch (error) {
    console.error('Retained failed CLEAR fixture: ' + root);
    throw error;
  }

  rmSync(root, { recursive: true, force: true });
}
