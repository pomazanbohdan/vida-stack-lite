/**
 * Mastra-owned policy graph assembly: the only governance seam that resolves
 * @mastra packages. policy-workflow.ts stays cold and loads this module lazily
 * (dynamic import) on the first dispatched operation, so a cold host graph
 * never resolves engine packages at load time.
 */
import { Mastra } from '@mastra/core/mastra';
import { InMemoryStore } from '@mastra/core/storage';
import { createStep, createWorkflow } from '@mastra/core/workflows';
import {
  copyState,
  messageSchema,
  stateSchema,
  type Command,
  type PolicyState,
  type WorkflowDefinition,
  type WorkflowStage,
} from './policy-workflow.js';

function createPolicyGraph(
  definition: WorkflowDefinition,
  apply: (stage: WorkflowStage | null, index: number, state: PolicyState, command: Command) => boolean,
) {
  let workflow = createWorkflow({
    id: definition.metadata.name,
    inputSchema: messageSchema,
    outputSchema: messageSchema,
    stateSchema,
    options: { validateInputs: true },
  });
  // A final suspended step keeps the read-only SDK usable after logical completion.

  for (const [index, stage] of [...definition.stages, null].entries()) {
    const step = createStep({
      id: 'policy-stage-' + index,
      inputSchema: messageSchema,
      outputSchema: messageSchema,
      resumeSchema: messageSchema,
      stateSchema,
      execute: async (context) => {
        const { inputData, resumeData, state, suspend } = context;
        const command = (resumeData ?? inputData).command;
        const next = copyState(command.kind === 'seek' && command.state ? command.state : state);
        next.activeStage = stage?.id ?? '';
        const advance = apply(stage, index, next, command);
        await context.setState(next);

        if (advance) return { command: command.kind === 'result' ? { kind: 'seek' as const, stageId: '' } : command };

        return suspend({});
      },
    });

    workflow = workflow.then(step);
  }

  return workflow.commit();
}

export type PolicyGraph = ReturnType<typeof createPolicyGraph>;

/**
 * Builds the policy graph in its Mastra host. Order is preserved: graph -> host.
 * The host retains the workflow registration; the runtime drives runs through
 * the workflow directly, exactly as the former eager constructor did.
 */
export function createPolicyWorkflowHost(
  definition: WorkflowDefinition,
  apply: (stage: WorkflowStage | null, index: number, state: PolicyState, command: Command) => boolean,
): PolicyGraph {
  const workflow = createPolicyGraph(definition, apply);
  new Mastra({ workflows: { policy: workflow }, storage: new InMemoryStore(), logger: false });

  return workflow;
}
