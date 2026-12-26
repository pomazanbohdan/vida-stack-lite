import { mock } from 'bun:test';
import type { TrustedHostComposition } from '../../src/runtime-kernel.ts';
import type { EvaluationResult } from '../../src/governance/operation-policy.ts';

type EngineFault = { rejection: Promise<never> | null; pending: Promise<unknown>[] };

export const engineFault: EngineFault = {
  rejection: null,
  pending: [],
};

type GovernanceEvaluation = (
  tool: string,
  args: Parameters<TrustedHostComposition['runtimeKernel']['evaluateGovernance']>[1],
) => Promise<EvaluationResult>;

type GovernanceFault = { evaluate: GovernanceEvaluation | null };

export const governanceFault: GovernanceFault = { evaluate: null };

export const defaultEvaluation: EvaluationResult = {
  decision: 'allow',
  toolName: 'runtime.read',
  rules: [],
  denyReasons: [],
  warnReasons: [],
  contractsEvaluated: 0,
  policyError: false,
  workflowSkipped: false,
  workflowReason: null,
};

const actualMastraWorkflows = await import('@mastra/core/workflows');
const originalMastraWorkflowExports = { ...actualMastraWorkflows };
const realCreateWorkflow = originalMastraWorkflowExports.createWorkflow;
let configuredWorkflowTestDoublesActive = false;

await mock.module('@mastra/core/workflows', () => ({
  ...originalMastraWorkflowExports,
  createWorkflow: (...args: Parameters<typeof realCreateWorkflow>) => {
    if (!configuredWorkflowTestDoublesActive) {
      return realCreateWorkflow(...args);
    }

    const workflow = realCreateWorkflow(...args);
    const createRun = workflow.createRun.bind(workflow);
    Object.defineProperty(workflow, 'createRun', {
      value: async (...runArgs: Parameters<typeof workflow.createRun>) => {
        const run = await createRun(...runArgs);

        if (workflow.id === 'information_research_light') {
          const start = run.start.bind(run);
          Object.defineProperty(run, 'start', {
            value: (...startArgs: Parameters<typeof run.start>) => {
              const pending = start(...startArgs);
              engineFault.pending.push(pending);
              const rejection = engineFault.rejection;

              return rejection === null ? pending : Promise.race([pending, rejection]);
            },
          });
        }

        return run;
      },
    });

    return workflow;
  },
}));

const actualGovernanceBoundary = await import('../../src/governance/edictum-boundary.ts');
const originalGovernanceBoundaryExports = { ...actualGovernanceBoundary };

await mock.module('../../src/governance/edictum-boundary.ts', () => ({
  ...originalGovernanceBoundaryExports,
  createFileOperationReservationStore: (
    ...args: Parameters<typeof originalGovernanceBoundaryExports.createFileOperationReservationStore>
  ) => {
    return configuredWorkflowTestDoublesActive
      ? Promise.resolve({})
      : originalGovernanceBoundaryExports.createFileOperationReservationStore(...args);
  },
  createCompositionRootControlKernel: (
    ...args: Parameters<typeof originalGovernanceBoundaryExports.createCompositionRootControlKernel>
  ) => {
    return configuredWorkflowTestDoublesActive
      ? {}
      : originalGovernanceBoundaryExports.createCompositionRootControlKernel(...args);
  },
  createGovernanceGuard: (...args: Parameters<typeof originalGovernanceBoundaryExports.createGovernanceGuard>) => {
    return configuredWorkflowTestDoublesActive
      ? {
          evaluate: (
            tool: string,
            args: Parameters<TrustedHostComposition['runtimeKernel']['evaluateGovernance']>[1],
          ) => governanceFault.evaluate?.(tool, args) ?? Promise.resolve({ ...defaultEvaluation, toolName: tool }),
          rejectPreparation: (error: Error): Promise<never> => Promise.reject(error),
        }
      : originalGovernanceBoundaryExports.createGovernanceGuard(...args);
  },
  createFileWorkflowHostCapabilityWithProof: (
    ...args: Parameters<typeof originalGovernanceBoundaryExports.createFileWorkflowHostCapabilityWithProof>
  ) => {
    return configuredWorkflowTestDoublesActive
      ? Promise.resolve({})
      : originalGovernanceBoundaryExports.createFileWorkflowHostCapabilityWithProof(...args);
  },
}));

export const { loadRuntimeConfig, runtimeConfigDigest } = await import('../../src/config/runtime-config.ts');

export const {
  buildDevelopmentTaskPacket: buildPublicDevelopmentTaskPacket,
  loadRuntimeConfig: loadPublicRuntimeConfig,
} = await import('../../src/index.ts');

export const { canonicalJsonDigest, isPlainRecord } = await import('../../src/contracts/public-ingress.ts');

export const {
  controlledWorkContextDigest,
  createControlledWorkExecutionContext,
  createControlledWorkflowAttemptFixture,
  createWorkflowUnitComposition,
} = await import('./configured-workflow-unit-host.ts');

export const { loadProjectSetContext } = await import('../../src/config/project-context.ts');
export const { createConfiguredMastra } = await import('../../src/orchestration/mastra-engine.ts');

export const {
  createRuntimeKernel,
  createRuntimeKernelHost,
  createRuntimeKernelHostProofForCompositionRoot,
  createRuntimeKernelHostWithProof,
  createTestTrustedHostLauncherCapability,
  completeWorkflowAssignmentForSession,
  dispatchWorkflowAssignment,
  isRuntimeKernelHost,
  prepareWorkflowExecution,
  reserveWorkflowAssignmentForSession,
} = await import('../../src/runtime-kernel.ts');

export function activateDoubles(active: boolean) {
  configuredWorkflowTestDoublesActive = active;

  if (active) {
    engineFault.rejection = null;
    engineFault.pending = [];
    governanceFault.evaluate = null;
  }
}
