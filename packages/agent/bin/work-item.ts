import path from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { assertConsumerCleanInitializationInactive } from '../src/config/project-paths.ts';
import {
  capturedRuntimeConfigurationBinding,
  loadRuntimeConfig,
  resolveConfigPath,
} from '../src/config/runtime-config.ts';
import {
  repositoryReadOnlyObservation,
  requireSafeRepositoryAccess,
  type SafeRepositoryAccess,
} from '../src/config/safe-repository-access.ts';
import {
  createLocalWorkItem,
  inspectLocalWorkItemStore,
  reclassifyLocalWorkItem,
  reparentLocalWorkItem,
  resolveLocalWorkItem,
  resumeLocalWorkItemOperation,
  type LocalWorkItemBinding,
} from '../src/work-items/store.ts';
import { resolvePinnedBun, standaloneRuntime } from './bun.ts';
import { cliErrorResult } from './cli-metadata.ts';
import { structuredJsonValue, type CanonicalJsonValue } from '../src/contracts/canonical-json-core.ts';

const requestLimit = 32_768;

const referenceSchema = z.union([
  z.strictObject({ uuid: z.uuid() }),
  z.strictObject({ key: z.string().min(1) }),
  z.strictObject({ alias: z.string().min(1) }),
]);

const resumeSchema = z.strictObject({ operation_id: z.string().min(1) });

const selectionSchema = z.strictObject({
  'project-root': z.string().refine(path.isAbsolute, 'Project root must be absolute.'),
  repository: z.string().min(1),
  project: z.string().min(1),
  request: z.string().optional(),
});

const successfulStatuses = new Set(['absent', 'ready', 'found', 'applied', 'already_applied']);

const requestCommands = {
  create: createLocalWorkItem,
  reclassify: reclassifyLocalWorkItem,
  reparent: reparentLocalWorkItem,
  async resolve(binding: LocalWorkItemBinding, input: unknown) {
    const item = await resolveLocalWorkItem(binding, referenceSchema.parse(input));

    return item === null ? ({ status: 'not_found' } as const) : ({ status: 'found', item } as const);
  },
  resume(binding: LocalWorkItemBinding, input: unknown) {
    return resumeLocalWorkItemOperation(binding, resumeSchema.parse(input).operation_id);
  },
};

function isRequestCommand(mode: string | undefined): mode is keyof typeof requestCommands {
  return mode !== undefined && Object.hasOwn(requestCommands, mode);
}

function parseWorkItemArguments(args: readonly string[]) {
  const [mode, ...tokens] = args;

  if (mode !== 'inspect' && !isRequestCommand(mode)) throw new Error('Work item command requires an operation.');

  const parsed = parseArgs({
    args: tokens,
    strict: true,
    tokens: true,
    options: {
      'project-root': { type: 'string' },
      repository: { type: 'string' },
      project: { type: 'string' },
      request: { type: 'string' },
    },
  });

  if (parsed.tokens.length !== Object.keys(parsed.values).length) throw new Error('Duplicate work item option.');
  const { 'project-root': suppliedRoot, repository, project, request } = selectionSchema.parse(parsed.values);
  const binding = { root: path.resolve(suppliedRoot), repository, project };

  if (mode === 'inspect') {
    if (request !== undefined) throw new Error('Work item inspection takes no request.');

    return { ...binding, mode } as const;
  }

  if (!request) throw new Error('Work item request is required.');

  return { ...binding, mode, request } as const;
}

function readWorkItemRequest(access: SafeRepositoryAccess, root: string, request: string): CanonicalJsonValue {
  const target = resolveConfigPath(root, request, 'work item request');
  const capture = access.readVerifiedCaptureBytes;

  if (capture === undefined) throw new Error('Work item requests require verified file capture.');
  const bytes = capture(target, 'work item request', requestLimit);
  const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));

  return structuredJsonValue(parsed);
}

export async function runWorkItemCommand(args: readonly string[]) {
  const input = parseWorkItemArguments(args);
  const access = requireSafeRepositoryAccess(input.root);
  const observation = repositoryReadOnlyObservation(access);
  const config = loadRuntimeConfig(input.root);
  assertConsumerCleanInitializationInactive(observation);
  const { repository_id, prefix } = config.repository;

  if (repository_id !== input.repository)
    throw new Error('Work item repository differs from the runtime configuration.');
  const selected = config.projects.find((project) => project.project_id === input.project);

  if (selected === undefined) throw new Error('Work item project is absent from the runtime configuration.');
  const { delivery_group: _group, path_overrides: _overrides, ...product } = selected;
  const binding: LocalWorkItemBinding = { access, repository: { repository_id, prefix }, product };

  if (input.mode === 'inspect') return inspectLocalWorkItemStore(binding);
  const request = readWorkItemRequest(access, input.root, input.request);

  if (input.mode === 'resolve') return requestCommands.resolve(binding, request);
  const expected = capturedRuntimeConfigurationBinding(config);

  return requestCommands[input.mode](
    {
      ...binding,
      verifyConfiguration() {
        const current = loadRuntimeConfig(input.root);
        assertConsumerCleanInitializationInactive(observation);

        if (capturedRuntimeConfigurationBinding(current).source_digest !== expected.source_digest)
          throw new Error('Work item configuration changed before publication.');
      },
    },
    request,
  );
}

export function workItemExitCode(result: Awaited<ReturnType<typeof runWorkItemCommand>>): number {
  return successfulStatuses.has(result.status) ? 0 : 1;
}

if (import.meta.main) {
  try {
    if (!standaloneRuntime())
      resolvePinnedBun({ root: path.resolve(import.meta.dirname, '..'), executable: process.execPath });
    const result = await runWorkItemCommand(process.argv.slice(2));
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exitCode = workItemExitCode(result);
  } catch (error: unknown) {
    process.stderr.write(`${JSON.stringify(cliErrorResult(error))}\n`);
    process.exitCode = 1;
  }
}
