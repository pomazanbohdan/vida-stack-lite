#!/usr/bin/env bun
import type { UUID } from 'node:crypto';
import path from 'node:path';
import { cleanInitializationModes, cliCommandContracts, cliOptionsForMode } from './cli-command-contracts.ts';
import { projectMappings as validateProjectMappings } from './project-mapping-contract.ts';
import { SHA256_HEX } from '../src/contracts/check-primitives.ts';

type Parsed =
  | { readonly mode: 'inspect'; readonly projectRoot: string }
  | {
      readonly mode: 'plan';
      readonly projectRoot: string;
      readonly repository: string;
      readonly projectMappings: string[];
      readonly executorModel?: string;
    }
  | {
      readonly mode: 'apply';
      readonly projectRoot: string;
      readonly repository: string;
      readonly projectMappings: string[];
      readonly operationId: UUID;
      readonly planBinding: string;
      readonly executorModel?: string;
    }
  | {
      readonly mode: 'resume' | 'retire';
      readonly projectRoot: string;
      readonly operationId: UUID;
      readonly planBinding: string;
      readonly pendingSha256: string;
    };

function isOperationId(value: string | undefined): value is UUID {
  return value !== undefined && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(value);
}

function readOptions(args: readonly string[], mode: Parsed['mode']) {
  const scalar = new Map<string, string>();
  const mappings: string[] = [];
  const allowed = cliOptionsForMode(cliCommandContracts['clean-init'].options, mode);

  for (let index = 1; index < args.length; index += 2) {
    const key = args[index];
    const option = allowed.find(({ name }) => name === key);

    if (!option) throw Error('Invalid clean-init option');

    const value = args[index + 1];

    if (option.name === '--project') {
      if (!value || value.startsWith('--') || !/^[a-z0-9][a-z0-9-]{0,63}=[^=]+$/u.test(value))
        throw Error('Invalid --project mapping');
      mappings.push(value);
    } else {
      if (!value || value.startsWith('--') || scalar.has(option.name))
        throw Error(`Invalid or duplicate ${option.name}`);
      scalar.set(option.name, value);
    }
  }

  return { scalar, mappings };
}

function recoveryArguments(
  mode: 'resume' | 'retire',
  projectRoot: string,
  scalar: ReadonlyMap<string, string>,
): Parsed {
  const operationId = scalar.get('--operation-id');
  const planBinding = scalar.get('--approve-plan');
  const pendingSha256 = scalar.get('--pending-sha256');

  if (
    !isOperationId(operationId) ||
    !planBinding ||
    !SHA256_HEX.test(planBinding) ||
    !pendingSha256 ||
    !SHA256_HEX.test(pendingSha256)
  )
    throw Error(`${mode} requires --operation-id, --approve-plan and exact --pending-sha256`);

  return { mode, projectRoot, operationId, planBinding, pendingSha256 };
}

function applyApproval(scalar: ReadonlyMap<string, string>) {
  const operationId = scalar.get('--operation-id');
  const planBinding = scalar.get('--approve-plan');

  if (!isOperationId(operationId) || !planBinding || !SHA256_HEX.test(planBinding))
    throw Error('apply requires --operation-id and --approve-plan from the exact reviewed plan');

  return { operationId, planBinding };
}

function projectArguments(
  mode: 'plan' | 'apply',
  projectRoot: string,
  { scalar, mappings }: ReturnType<typeof readOptions>,
): Parsed {
  const repository = scalar.get('--repository');

  if (!repository || !/^[a-z0-9][a-z0-9-]{0,63}$/u.test(repository) || mappings.length === 0)
    throw Error(`${mode} requires --repository and one or more --project`);
  validateProjectMappings(mappings);
  const executorModel = scalar.get('--executor-model');

  if (executorModel !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/u.test(executorModel))
    throw Error('Invalid --executor-model');

  const project = { mode, projectRoot, repository, projectMappings: mappings };

  if (mode === 'plan') return executorModel === undefined ? { ...project, mode } : { ...project, mode, executorModel };

  const result = { ...project, mode, ...applyApproval(scalar) };

  return executorModel === undefined ? result : { ...result, executorModel };
}

export function cleanInitializationArguments(args: readonly string[]): Parsed {
  const mode = cleanInitializationModes.find((candidate) => candidate === args[0]);

  if (!mode) throw Error('Invalid clean-init mode');
  const options = readOptions(args, mode);
  const { scalar } = options;

  const projectRoot = scalar.get('--project-root');

  if (!projectRoot || !path.isAbsolute(projectRoot) || path.resolve(projectRoot) !== projectRoot)
    throw Error('--project-root must be canonical and absolute');

  if (mode === 'inspect') return { mode, projectRoot };

  if (mode === 'resume' || mode === 'retire') return recoveryArguments(mode, projectRoot, scalar);

  return projectArguments(mode, projectRoot, options);
}

type CleanInitializationOperation = typeof import('./consumer-clean-initialization-operation.ts');

export async function cleanInitializationResult(
  args: readonly string[],
): Promise<
  | Awaited<ReturnType<CleanInitializationOperation['inspectConsumerCleanInitialization']>>
  | ReturnType<CleanInitializationOperation['planConsumerCleanInitialization']>
  | Awaited<ReturnType<CleanInitializationOperation['retireConsumerCleanInitialization']>>
> {
  const parsed = cleanInitializationArguments(args);

  const {
    applyConsumerCleanInitialization,
    inspectConsumerCleanInitialization,
    planConsumerCleanInitialization,
    retireConsumerCleanInitialization,
    resumeConsumerCleanInitialization,
  } = await import('./consumer-clean-initialization-operation.ts');

  if (parsed.mode === 'inspect') return inspectConsumerCleanInitialization(parsed.projectRoot);

  if (parsed.mode === 'plan') {
    const planInput = {
      projectRoot: parsed.projectRoot,
      repository: parsed.repository,
      projectMappings: parsed.projectMappings,
    };

    if (parsed.executorModel !== undefined) Object.assign(planInput, { executorModel: parsed.executorModel });

    return planConsumerCleanInitialization(planInput);
  }

  if (parsed.mode === 'apply') {
    const applyPlanInput = {
      projectRoot: parsed.projectRoot,
      repository: parsed.repository,
      projectMappings: parsed.projectMappings,
    };

    if (parsed.executorModel !== undefined) Object.assign(applyPlanInput, { executorModel: parsed.executorModel });

    const plan = planConsumerCleanInitialization(applyPlanInput, parsed.operationId);

    if (plan.operation.binding !== parsed.planBinding) throw Error('Approved plan binding differs from current inputs');

    return applyConsumerCleanInitialization({
      operation: plan.operation,
      expectedState: { pending_sha256: null },
      authorization: { action: 'apply', operation_id: parsed.operationId, plan_binding: parsed.planBinding },
    });
  }

  const mutation = {
    repositoryRoot: parsed.projectRoot,
    operationId: parsed.operationId,
    planBinding: parsed.planBinding,
    expectedState: { pending_sha256: parsed.pendingSha256 },
  };

  const authorization = {
    action: parsed.mode,
    operation_id: parsed.operationId,
    plan_binding: parsed.planBinding,
  } as const;

  return parsed.mode === 'resume'
    ? resumeConsumerCleanInitialization({ ...mutation, authorization })
    : retireConsumerCleanInitialization({ ...mutation, authorization });
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);

    if (args[0] === '--help') {
      const { cliMetadataResult } = await import('./cli-metadata.ts');
      process.stdout.write(`${JSON.stringify(cliMetadataResult(['clean-init', ...args], {}))}\n`);
    } else process.stdout.write(`${JSON.stringify(await cleanInitializationResult(args))}\n`);
  } catch (error) {
    process.stderr.write(
      `${JSON.stringify({ schema: 'VidaAgentCommandResult/v1', status: 'blocked', message: error instanceof Error ? error.message : 'Unknown clean-init error' })}\n`,
    );
    process.exitCode = 1;
  }
}
