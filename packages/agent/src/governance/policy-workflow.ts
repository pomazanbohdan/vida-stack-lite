import z from 'zod';
import { canonicalJson, freezeJsonValue, isPlainRecord } from '../contracts/public-ingress.js';
import { structuredJsonValue } from '../contracts/canonical-json-core.js';
import type { CanonicalJsonValue } from '../contracts/canonical-json-core.js';
import type { PolicySession } from './operation-policy.js';
// Cold-safe boundary: this module never resolves @mastra at load time. The graph
// lives in ./mastra-policy-graph.js and is loaded lazily on the first dispatched
// operation (same seam as runtime-kernel.ts's lazy mastra-boundary import).
import type { PolicyGraph } from './mastra-policy-graph.js';

export interface WorkflowGate {
  readonly condition: string;
  readonly message: string;
}

export interface WorkflowStage {
  readonly id: string;
  readonly description: string;
  readonly tools: readonly string[];
  readonly entry: readonly WorkflowGate[];
  readonly checks: readonly never[];
  readonly exit: readonly WorkflowGate[];
  readonly approval: { readonly message: string } | null;
  readonly terminal: boolean;
}

export interface WorkflowDefinition {
  readonly apiVersion: string;
  readonly kind: string;
  readonly metadata: { readonly name: string; readonly description: string; readonly version: string };
  readonly stages: readonly WorkflowStage[];
}

export interface ToolCall {
  readonly toolName: string;
  readonly args: Record<string, CanonicalJsonValue>;
}

export interface WorkflowEvaluation {
  readonly action: 'allow' | 'block' | 'pending_approval';
  readonly reason: string;
  readonly stageId: string;
  readonly records: readonly Record<string, CanonicalJsonValue>[];
  readonly audit: Readonly<Record<string, CanonicalJsonValue>> | null;
  readonly events: readonly Record<string, CanonicalJsonValue>[];
}

/** Retained stage-transition events; mapped into evaluation events at the read boundary. */
interface WorkflowStateEvent {
  readonly action: 'workflow_stage_advanced' | 'workflow_completed';
  readonly stageId: string;
  readonly toStageId?: string;
}

interface WorkflowGateEvaluation {
  evaluation: WorkflowEvaluation;
  blocked: boolean;
}

const actionSchema = z.object({ tool: z.string(), summary: z.string(), timestamp: z.string() });

/** Structural JSON validation at the command boundary; values parse as canonical JSON contracts. */
const canonicalJsonSchema: z.ZodType<CanonicalJsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(canonicalJsonSchema),
    z.record(z.string(), canonicalJsonSchema),
  ]),
);

/** @internal Shared with mastra-policy-graph.ts, which owns the @mastra graph assembly. */
export const stateSchema = z
  .object({
    sessionId: z.string(),
    activeStage: z.string(),
    completedStages: z.array(z.string()),
    approvals: z.record(z.string(), z.string()),
    evidence: z.object({
      reads: z.array(z.string()),
      stageCalls: z.record(z.string(), z.array(z.string())),
      mcpResults: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))),
      resultStages: z.record(z.string(), z.array(z.string())),
    }),
    blockedReason: z.string().nullable(),
    pendingApproval: z.object({
      required: z.boolean(),
      stageId: z.string().optional(),
      message: z.string().optional(),
    }),
    lastBlockedAction: actionSchema.extend({ message: z.string() }).nullable(),
    lastRecordedEvidence: actionSchema.nullable(),
    recordedStages: z.array(z.string()),
  })
  .strict();

/** @internal Shared with mastra-policy-graph.ts. */
export type PolicyState = z.infer<typeof stateSchema>;

export type WorkflowState = Readonly<Omit<PolicyState, 'recordedStages'>>;

const callSchema = z.object({ toolName: z.string().min(1), args: z.record(z.string(), canonicalJsonSchema) });

const commandSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('evaluate'), call: callSchema }).strict(),
  z.object({ kind: z.literal('approval'), stageId: z.string() }).strict(),
  z
    .object({
      kind: z.literal('result'),
      stageId: z.string(),
      call: callSchema,
      result: z.record(z.string(), canonicalJsonSchema).optional(),
    })
    .strict(),
  z.object({ kind: z.literal('seek'), stageId: z.string(), state: stateSchema.optional() }).strict(),
]);

/** @internal Shared with mastra-policy-graph.ts. */
export type Command = z.infer<typeof commandSchema>;

/** @internal Shared with mastra-policy-graph.ts, which owns the @mastra graph assembly. */
export const messageSchema = z.object({ command: commandSchema }).strict();

/** @internal Shared with mastra-policy-graph.ts. */
export function copyState(value: PolicyState): PolicyState {
  return structuredClone(value);
}

function copyDefinition(value: WorkflowDefinition): WorkflowDefinition {
  return structuredClone(value);
}

function copyCommand<T>(value: T): T {
  return structuredClone(value);
}

function copyRecord(value: Record<string, CanonicalJsonValue>): Record<string, CanonicalJsonValue> {
  return structuredClone(value);
}

function initialState(sessionId: string, definition: WorkflowDefinition): PolicyState {
  return {
    sessionId,
    activeStage: definition.stages[0]!.id,
    completedStages: [],
    approvals: {},
    evidence: { reads: [], stageCalls: {}, mcpResults: {}, resultStages: {} },
    blockedReason: null,
    pendingApproval: { required: false },
    lastBlockedAction: null,
    lastRecordedEvidence: null,
    recordedStages: [],
  };
}

function workflowSnapshot(definition: WorkflowDefinition, state: PolicyState): Record<string, CanonicalJsonValue> {
  const result = {
    name: definition.metadata.name,
    version: definition.metadata.version,
    activeStage: state.activeStage,
    completedStages: [...state.completedStages],
    blockedReason: state.blockedReason,
    pendingApproval: { ...state.pendingApproval },
  };

  if (state.lastBlockedAction) Object.assign(result, { lastBlockedAction: { ...state.lastBlockedAction } });

  const canonical = structuredJsonValue(result);

  if (!isPlainRecord(canonical)) throw new Error('workflow payload is not a canonical object');

  // SAFETY: structuredJsonValue rebuilds only JSON-representable members, and the guard above
  // excludes arrays and null, so the canonical value is a record by construction.
  return canonical as Record<string, CanonicalJsonValue>;
}

function markRecorded(state: PolicyState, stageId: string): void {
  if (!state.recordedStages.includes(stageId)) state.recordedStages.push(stageId);
}

function hasBoundary(stage: WorkflowStage): boolean {
  return stage.exit.length > 0 || stage.approval !== null;
}

function pendingApproval(stage: WorkflowStage, state: PolicyState): WorkflowStage['approval'] {
  return state.approvals[stage.id] === 'approved' ? null : stage.approval;
}

// Preserve the public per-tool payload order. Ownership comes from the command, never the payload.
function appendResult(
  evidence: PolicyState['evidence'],
  tool: string,
  stageId: string,
  result: Record<string, CanonicalJsonValue>,
): void {
  const results = evidence.mcpResults[tool] ?? [];
  const owners = evidence.resultStages[tool] ?? [];

  if (results.length !== owners.length) throw new Error('workflow result ownership mismatch');

  if (results.length >= 1000) throw new Error('workflow result evidence capacity reached');
  evidence.mcpResults[tool] = [...results, copyRecord(result)];
  evidence.resultStages[tool] = [...owners, stageId];
}

function clearStageResults(evidence: PolicyState['evidence'], cleared: ReadonlySet<string>): void {
  for (const [tool, results] of Object.entries(evidence.mcpResults)) {
    const owners = evidence.resultStages[tool];

    if (owners?.length !== results.length) throw new Error('workflow result ownership mismatch');
    const retained = owners.filter((id) => !cleared.has(id));

    if (retained.length === owners.length) continue;

    if (retained.length === 0) {
      delete evidence.resultStages[tool];
      delete evidence.mcpResults[tool];
      continue;
    }

    evidence.resultStages[tool] = retained;
    evidence.mcpResults[tool] = results.filter((_, index) => !cleared.has(owners[index]!));
  }
}

function acceptedResult(stage: WorkflowStage, state: WorkflowState): boolean {
  if (stage.exit.length === 0) return true;
  const tool = stage.tools[0] ?? '';
  const results = state.evidence.mcpResults[tool];
  const owners = state.evidence.resultStages[tool];

  if (!results || owners?.length !== results.length) return false;

  return results.some((result, index) => owners[index] === stage.id && result.accepted === 'true');
}

function gateRecord(
  definition: WorkflowDefinition,
  stage: WorkflowStage,
  kind: string,
  passed: boolean,
  condition: string,
  evidence: string,
  message: string,
) {
  const result = {
    name: `${definition.metadata.name}:${stage.id}:${kind}`,
    type: 'workflow_gate',
    passed,
    message,
  };

  const metadata = {
    workflow_name: definition.metadata.name,
    stage_id: stage.id,
    gate_kind: kind,
    gate_condition: condition,
    gate_passed: passed,
    gate_evidence: evidence,
  };

  if (kind === 'approval' && !passed) Object.assign(metadata, { approval_requested_for: stage.id });
  Object.assign(result, { metadata });

  return result;
}

/** Mastra owns the graph and snapshots. These steps only evaluate policy; they cannot execute tools. */
export class PolicyWorkflowRuntime {
  readonly definition: WorkflowDefinition;
  readonly #sessionId: string;
  /** Built lazily: graph assembly is the only step that resolves @mastra. */
  #workflow: PolicyGraph | undefined;
  /** Resolves to void only: the Mastra workflow carries a builder .then(), so
   * returning it through a promise would trigger thenable adoption and hang. */
  #graphBuild: Promise<void> | undefined;
  #run: Awaited<ReturnType<PolicyGraph['createRun']>> | undefined;
  #queue: Promise<void> = Promise.resolve();
  #snapshot: PolicyState;
  #started = false;
  #failed = false;
  #evaluation: WorkflowEvaluation | undefined;
  #events: WorkflowStateEvent[] = [];

  constructor(definition: WorkflowDefinition, sessionId: string) {
    if (definition.stages.length === 0) throw new Error('governance workflow needs a stage');
    this.definition = freezeJsonValue(copyDefinition(definition));
    this.#sessionId = sessionId;
    this.#snapshot = initialState(sessionId, this.definition);
  }

  /**
   * Lazy graph seam: the Mastra graph and its host are assembled on the first
   * dispatched operation so a cold host graph never resolves @mastra packages.
   * The promise guard keeps concurrent operations on a single build; the order
   * stays graph -> Mastra host -> run. It resolves to void because the committed
   * workflow exposes a builder .then(step) and must never flow through promise
   * adoption; callers read #workflow after the await.
   */
  #ensureGraph(): Promise<void> {
    this.#graphBuild ??= (async () => {
      const { createPolicyWorkflowHost } = await import('./mastra-policy-graph.js');
      this.#workflow = createPolicyWorkflowHost(this.definition, (stage, index, state, command) =>
        this.#apply(stage, index, state, command),
      );
    })();

    return this.#graphBuild;
  }

  async #createRun() {
    await this.#ensureGraph();

    return this.#workflow!.createRun({ runId: this.#sessionId, resourceId: this.#sessionId });
  }
  #checkSession(session: PolicySession): void {
    if (session.sessionId !== this.#sessionId) throw new Error('governance workflow session binding differs');
  }
  #serialized<T>(session: PolicySession, operation: () => Promise<T>): Promise<T> {
    this.#checkSession(session);
    const result = this.#queue.then(operation);
    this.#queue = result.then(
      () => undefined,
      () => {
        /* queue tail never rejects: the next operation must still run; callers receive the failure via the returned result */ return undefined;
      },
    );

    return result;
  }
  async #dispatch(command: Command, resetState?: PolicyState): Promise<void> {
    if (this.#failed) throw new Error('governance policy snapshot failed; session is unavailable');
    const input = messageSchema.parse({ command });
    this.#run ??= await this.#createRun();
    this.#events = [];
    this.#evaluation = undefined;
    const outputOptions = { includeState: true };

    try {
      const result =
        resetState && this.#started && resetState.activeStage !== this.#snapshot.activeStage
          ? // Explicit SDK policy reset only. No executor, approval consumer or effect exists in this graph.
            await this.#run.timeTravel({
              step: 'policy-stage-0',
              inputData: input,
              resumeData: input,
              initialState: resetState,
              outputOptions,
            })
          : this.#started
            ? await this.#run.resume({ resumeData: input, outputOptions })
            : await this.#run.start({ inputData: input, initialState: resetState ?? this.#snapshot, outputOptions });

      if (result.status !== 'suspended') throw new Error('governance policy did not retain its suspended snapshot');
      this.#snapshot = stateSchema.parse(result.state);
      this.#started = true;
    } catch (error) {
      this.#failed = true;
      throw error;
    }
  }
  #stage(stageId: string): WorkflowStage {
    const stage = this.definition.stages.find((item) => item.id === stageId);

    if (!stage) throw new Error('workflow: unknown stage ' + JSON.stringify(stageId));

    return stage;
  }
  #apply(stage: WorkflowStage | null, index: number, state: PolicyState, command: Command): boolean {
    if (command.kind === 'seek') return stage !== null && stage.id !== command.stageId;

    if (command.kind === 'approval') {
      state.approvals[command.stageId] = 'approved';

      markRecorded(state, command.stageId);
      state.blockedReason = null;
      state.pendingApproval = { required: false };
      state.lastBlockedAction = null;

      return false;
    }

    if (command.kind === 'result') return this.#applyResult(stage, index, state, command);

    return this.#evaluateStage(stage, index, state, command.call);
  }

  #requireResultStage(stageId: string): void {
    const { activeStage, approvals } = this.#snapshot;

    if (activeStage === stageId) return;
    const stages = this.definition.stages;
    const index = stages.findIndex((item) => item.id === activeStage);
    const boundary = stages[index];

    // A consumed approval can be followed directly by its tool result without a second evaluation.
    if (
      boundary?.approval &&
      boundary.tools.length === 0 &&
      boundary.exit.length === 0 &&
      approvals[activeStage] === 'approved' &&
      stages[index + 1]?.id === stageId
    )
      return;
    throw new Error('workflow result stage is not active');
  }

  #applyResult(
    stage: WorkflowStage | null,
    index: number,
    state: PolicyState,
    command: Extract<Command, { kind: 'result' }>,
  ): boolean {
    if (state.activeStage !== this.#snapshot.activeStage)
      throw new Error('workflow result stage changed during dispatch');
    markRecorded(state, command.stageId);

    if (command.result !== undefined)
      appendResult(state.evidence, command.call.toolName, command.stageId, command.result);

    if (!stage || index !== this.definition.stages.length - 1) return false;

    if (!hasBoundary(stage) || !acceptedResult(stage, state) || pendingApproval(stage, state)) return false;
    this.#completeStage(stage, index, state);

    return true;
  }

  #evaluateStage(stage: WorkflowStage | null, index: number, state: PolicyState, call: ToolCall): boolean {
    if (!stage) {
      this.#setEvaluation(state, call, 'allow', '', '', []);

      return false;
    }

    if (stage.tools.length === 0 ? !hasBoundary(stage) : stage.tools.includes(call.toolName)) {
      this.#setEvaluation(state, call, 'allow', '', stage.id, [
        gateRecord(
          this.definition,
          stage,
          'tools',
          true,
          stage.tools.join(',') || 'tools',
          call.toolName,
          'tool allowed in active stage',
        ),
      ]);

      return false;
    }

    return this.#crossBoundary(stage, index, state, call);
  }

  #crossBoundary(stage: WorkflowStage, index: number, state: PolicyState, call: ToolCall): boolean {
    const gates = this.#gates(stage, state);

    if (gates.blocked) {
      this.#setEvaluation(state, call, 'block', gates.evaluation.reason, stage.id, [...gates.evaluation.records]);

      return false;
    }

    const approval = pendingApproval(stage, state);

    if (approval) {
      this.#setEvaluation(state, call, 'pending_approval', approval.message, stage.id, [
        gateRecord(this.definition, stage, 'approval', false, 'stage boundary', '', approval.message),
      ]);

      return false;
    }

    const next = this.definition.stages[index + 1];

    if (!next || (!hasBoundary(stage) && !hasBoundary(next))) {
      this.#setEvaluation(state, call, 'block', 'Tool is not allowed in this workflow stage', stage.id, [
        gateRecord(
          this.definition,
          stage,
          'tools',
          false,
          stage.tools.join(','),
          call.toolName,
          'Tool is not allowed in this workflow stage',
        ),
      ]);

      return false;
    }

    this.#completeStage(stage, index, state);

    return true;
  }
  #completeStage(stage: WorkflowStage, index: number, state: PolicyState): void {
    if (!state.completedStages.includes(stage.id)) state.completedStages.push(stage.id);
    const nextStage = this.definition.stages[index + 1]?.id ?? '';
    state.activeStage = nextStage;

    this.#events.push(
      nextStage
        ? { action: 'workflow_stage_advanced', stageId: stage.id, toStageId: nextStage }
        : { action: 'workflow_completed', stageId: stage.id },
    );
  }
  #setEvaluation(
    state: PolicyState,
    call: ToolCall,
    action: WorkflowEvaluation['action'],
    reason: string,
    stageId: string,
    records: Record<string, CanonicalJsonValue>[],
  ): void {
    state.blockedReason = action === 'block' ? reason : null;
    state.pendingApproval =
      action === 'pending_approval' ? { required: true, stageId, message: reason } : { required: false };

    if (action === 'block')
      state.lastBlockedAction = {
        tool: call.toolName,
        summary: call.toolName,
        message: reason,
        timestamp: new Date().toISOString(),
      };
    else if (action === 'allow') state.lastBlockedAction = null;
    this.#evaluation = {
      action,
      reason,
      stageId,
      records,
      audit: workflowSnapshot(this.definition, state),
      events: [],
    };
  }
  #gates(stage: WorkflowStage, state: WorkflowState): WorkflowGateEvaluation {
    const passed = acceptedResult(stage, state);

    const records = stage.exit.map((gate) =>
      gateRecord(
        this.definition,
        stage,
        'mcp_result_matches',
        passed,
        gate.condition,
        stage.tools[0] ?? '',
        gate.message,
      ),
    );

    return {
      blocked: !passed,
      evaluation: {
        action: passed ? 'allow' : 'block',
        reason: passed ? '' : stage.exit[0]!.message,
        stageId: passed ? '' : stage.id,
        records,
        audit: null,
        events: [],
      },
    };
  }
  #resultEvents(): Record<string, CanonicalJsonValue>[] {
    const snapshot = workflowSnapshot(this.definition, this.#snapshot);

    return this.#events.map((event) => {
      const { action, stageId, toStageId } = event;
      const details = toStageId === undefined ? { stageId } : { stageId, toStageId };

      return { action, workflow: { ...snapshot, ...details } };
    });
  }
  evaluate(session: PolicySession, call: ToolCall): Promise<WorkflowEvaluation> {
    const input = copyCommand({ kind: 'evaluate' as const, call });

    return this.#serialized(session, async () => {
      await this.#dispatch(input);

      if (!this.#evaluation) throw new Error('governance evaluation is unavailable');

      return freezeJsonValue({ ...this.#evaluation, events: this.#resultEvents() });
    });
  }
  state(session: PolicySession): Promise<WorkflowState> {
    return this.#serialized(session, async () => {
      if (this.#failed) throw new Error('governance policy snapshot is unavailable');
      const { recordedStages: _recorded, ...state } = copyState(this.#snapshot);

      return freezeJsonValue(state);
    });
  }
  recordedStages(session: PolicySession): Promise<readonly string[]> {
    return this.#serialized(session, async () => {
      if (this.#failed) throw new Error('governance policy snapshot is unavailable');

      return Object.freeze([...this.#snapshot.recordedStages]);
    });
  }
  recordApproval(session: PolicySession, stageId: string): Promise<void> {
    this.#stage(stageId);

    return this.#serialized(session, () => this.#dispatch({ kind: 'approval', stageId }));
  }
  recordResult(
    session: PolicySession,
    stageId: string,
    call: ToolCall,
    result?: Record<string, CanonicalJsonValue>,
  ): Promise<readonly Record<string, CanonicalJsonValue>[]> {
    const stage = this.#stage(stageId);

    if (!stage.tools.includes(call.toolName)) throw new Error('workflow result tool is not configured for stage');
    const inputDraft = { kind: 'result' as const, stageId, call };

    if (result != null) Object.assign(inputDraft, { result });
    const input = copyCommand(inputDraft);

    return this.#serialized(session, async () => {
      this.#requireResultStage(stageId);
      await this.#dispatch(input);

      return this.#resultEvents();
    });
  }
  reset(session: PolicySession, stageId: string): Promise<readonly Record<string, CanonicalJsonValue>[]> {
    return this.#seek(session, stageId, true);
  }
  setStage(session: PolicySession, stageId: string): Promise<readonly Record<string, CanonicalJsonValue>[]> {
    return this.#seek(session, stageId, false);
  }
  #seek(
    session: PolicySession,
    stageId: string,
    clear: boolean,
  ): Promise<readonly Record<string, CanonicalJsonValue>[]> {
    const stage = this.#stage(stageId);

    return this.#serialized(session, async () => {
      const index = this.definition.stages.indexOf(stage);
      const state = copyState(this.#snapshot);
      state.activeStage = stageId;
      state.completedStages = this.definition.stages.slice(0, index).map((item) => item.id);

      if (clear) {
        const cleared = new Set(this.definition.stages.slice(index).map((item) => item.id));
        state.approvals = Object.fromEntries(Object.entries(state.approvals).filter(([key]) => !cleared.has(key)));
        clearStageResults(state.evidence, cleared);
        state.recordedStages = state.recordedStages.filter((id) => !cleared.has(id));

        if (index === 0) state.evidence.reads = [];
      }

      state.blockedReason = null;
      state.lastBlockedAction = null;
      state.pendingApproval =
        stage.approval && state.approvals[stageId] !== 'approved'
          ? { required: true, stageId, message: stage.approval.message }
          : { required: false };
      await this.#dispatch({ kind: 'seek', stageId, state }, state);

      return [{ action: 'workflow_state_updated', workflow: workflowSnapshot(this.definition, this.#snapshot) }];
    });
  }
  async evaluateWorkflowGates(
    stage: WorkflowStage,
    state: WorkflowState,
    _call: ToolCall,
    gates: readonly WorkflowGate[],
  ): Promise<{ evaluation: WorkflowEvaluation; blocked: boolean }> {
    const configured = this.#stage(stage.id);

    if (canonicalJson(gates) !== canonicalJson(configured.exit)) throw new Error('unsupported governance gates');

    return this.#gates(configured, state);
  }
}
