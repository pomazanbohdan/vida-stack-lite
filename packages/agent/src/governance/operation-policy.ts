import { canonicalJson, freezeJsonValue, isPlainRecord } from '../contracts/public-ingress.js';
import { structuredJsonValue, type CanonicalJsonValue } from '../contracts/canonical-json-core.js';
import { isRecord as isNonArrayRecord } from '../contracts/forward-controller-values.js';
import { isBooleanValue, isNumberValue, isStringValue } from '../contracts/predicate-primitives.js';

interface PolicyRuleResult {
  readonly ruleId: string;
  readonly contractType: string;
  readonly passed: boolean;
  readonly message: string | null;
  readonly tags: readonly string[];
  readonly observed: boolean;
  readonly effect: string;
  readonly policyError: boolean;
}

export interface EvaluationResult {
  readonly decision: string;
  readonly toolName: string;
  readonly rules: readonly PolicyRuleResult[];
  readonly denyReasons: readonly string[];
  readonly warnReasons: readonly string[];
  readonly contractsEvaluated: number;
  readonly policyError: boolean;
  readonly workflowSkipped: boolean;
  readonly workflowReason: string | null;
}

export interface OperationPolicy {
  readonly policyVersion: string;
  readonly maxAttempts: number;
  readonly maxToolCalls: number;
  readonly maxCallsPerTool: Readonly<Record<string, number>>;
  readonly tools: Readonly<Record<string, { readonly side_effect: 'read' | 'write'; readonly idempotent: boolean }>>;
}

type OperationToolPolicy = OperationPolicy['tools'][string];

function parseJsonValue(raw: string): CanonicalJsonValue {
  const parsed: unknown = JSON.parse(raw);

  return structuredJsonValue(parsed);
}

function parseJsonRecord(value: unknown): Record<string, CanonicalJsonValue> {
  if (!isPlainRecord(value)) throw new Error('governance JSON object is invalid');

  // SAFETY: callers pass only parseJsonValue output (canonicalJson -> JSON.parse -> structuredJsonValue);
  // guarded record members are JSON-representable by construction.
  return value as Record<string, CanonicalJsonValue>;
}

function operationToolPolicyFrom(candidate: CanonicalJsonValue): OperationToolPolicy {
  if (!isPlainRecord(candidate)) throw new Error('governance operation policy is invalid');
  const sideEffect = candidate.side_effect;
  const idempotent = candidate.idempotent;

  if ((sideEffect !== 'read' && sideEffect !== 'write') || !isBooleanValue(idempotent))
    throw new Error('governance operation policy is invalid');

  return { side_effect: sideEffect, idempotent };
}

function operationPolicyFrom(value: unknown): OperationPolicy {
  const record = parseJsonRecord(value);
  const maxCallsPerTool = record.maxCallsPerTool;
  const tools = record.tools;

  if (
    !isStringValue(record.policyVersion) ||
    !isNumberValue(record.maxAttempts) ||
    !isNumberValue(record.maxToolCalls) ||
    !isPlainRecord(maxCallsPerTool) ||
    !isPlainRecord(tools)
  )
    throw new Error('governance operation policy is invalid');

  const callEntries: Array<[string, number]> = [];

  for (const [tool, count] of Object.entries(maxCallsPerTool)) {
    if (!isNumberValue(count)) throw new Error('governance operation policy is invalid');
    callEntries.push([tool, count]);
  }

  const toolEntries: Array<[string, OperationToolPolicy]> = [];

  for (const [tool, candidate] of Object.entries(tools)) {
    toolEntries.push([tool, operationToolPolicyFrom(candidate)]);
  }

  return {
    policyVersion: record.policyVersion,
    maxAttempts: record.maxAttempts,
    maxToolCalls: record.maxToolCalls,
    maxCallsPerTool: Object.fromEntries(callEntries),
    tools: Object.fromEntries(toolEntries),
  };
}

/** Counters belong to this policy session. HostState owns durable operation custody. */
export class PolicySession {
  readonly sessionId: string;
  readonly #values = new Map<string, string>();
  #attempts = 0;
  #executions = 0;
  #failures = 0;
  readonly #tools = new Map<string, number>();

  constructor(sessionId: string) {
    this.sessionId = sessionId;
  }
  async getValue(name: string): Promise<string | null> {
    return this.#values.get(name) ?? null;
  }
  async setValue(name: string, value: string): Promise<void> {
    this.#values.set(name, value);
  }
  async deleteValue(name: string): Promise<void> {
    this.#values.delete(name);
  }
  async incrementAttempts(): Promise<number> {
    return ++this.#attempts;
  }
  async attemptCount(): Promise<number> {
    return this.#attempts;
  }
  async executionCount(): Promise<number> {
    return this.#executions;
  }
  async toolExecutionCount(tool: string): Promise<number> {
    return this.#tools.get(tool) ?? 0;
  }
  async consecutiveFailures(): Promise<number> {
    return this.#failures;
  }
  async recordExecution(tool: string, success: boolean): Promise<void> {
    this.#executions += 1;
    this.#tools.set(tool, (this.#tools.get(tool) ?? 0) + 1);
    this.#failures = success ? 0 : this.#failures + 1;
  }
  async batchGetCounters(options?: { readonly includeTool?: string }): Promise<Record<string, number>> {
    const result = {
      attempts: this.#attempts,
      execs: this.#executions,
      consec_fail: this.#failures,
    };

    if (options?.includeTool !== undefined)
      Object.assign(result, { ['tool:' + options.includeTool]: this.#tools.get(options.includeTool) ?? 0 });

    return result;
  }
}

export class GovernanceDenied extends Error {
  constructor(
    readonly reason: string,
    readonly decisionSource: string | null = null,
    readonly decisionName: string | null = null,
    options?: ErrorOptions,
  ) {
    super(reason, options);
    this.name = 'EdictumDenied';
  }
}

class GovernanceToolError extends Error {
  constructor(result: unknown) {
    super(String(result));
    this.name = 'EdictumToolError';
  }
}

function isErrorResult(result: unknown): boolean {
  if (isNonArrayRecord(result)) return Boolean(result.is_error);

  return isStringValue(result) && /^(error:|fatal:)/i.test(result);
}

function toolName(value: string): void {
  if (!isStringValue(value) || !value || /[\p{Cc}\u2028\u2029/\\]/u.test(value))
    throw new Error('governance tool name is invalid');
}

/** Only the configured VIDA precondition, result contract and counters; no rule interpreter. */
export class OperationPolicyGuard {
  readonly #session = new PolicySession(crypto.randomUUID());
  readonly #policy: OperationPolicy;
  readonly #validateWrite: (args: Readonly<Record<string, CanonicalJsonValue>>) => void;
  #queue: Promise<void> = Promise.resolve();
  #inFlight = 0;
  readonly #runningTools = new Map<string, number>();

  constructor(policy: OperationPolicy, validateWrite: (args: Readonly<Record<string, CanonicalJsonValue>>) => void) {
    this.#policy = freezeJsonValue(operationPolicyFrom(parseJsonValue(canonicalJson(policy))));
    this.#validateWrite = validateWrite;
  }

  async evaluate(tool: string, args: Record<string, CanonicalJsonValue>): Promise<EvaluationResult> {
    toolName(tool);
    const rules: PolicyRuleResult[] = [];
    const denyReasons: string[] = [];

    if (!Object.hasOwn(this.#policy.tools, tool)) denyReasons.push('tool is not configured: ' + tool);

    if (tool === 'runtime.write') {
      let message: string | null = null;

      try {
        this.#validateWrite(args);
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }

      rules.push(
        Object.freeze({
          ruleId: 'anonymous',
          contractType: 'precondition',
          passed: message === null,
          message,
          tags: Object.freeze([]),
          observed: false,
          effect: 'warn',
          policyError: false,
        }),
      );

      if (message !== null) denyReasons.push(message);
    }

    return Object.freeze({
      decision: denyReasons.length ? 'deny' : 'allow',
      toolName: tool,
      rules: Object.freeze(rules),
      denyReasons: Object.freeze(denyReasons),
      warnReasons: Object.freeze([]),
      contractsEvaluated: rules.length,
      policyError: false,
      workflowSkipped: false,
      workflowReason: null,
    });
  }

  run(
    tool: string,
    args: Record<string, CanonicalJsonValue>,
    execute: (args: Record<string, CanonicalJsonValue>) => unknown,
  ): Promise<unknown> {
    toolName(tool);
    const snapshot = freezeJsonValue(parseJsonRecord(parseJsonValue(canonicalJson(args))));
    // Serialize admission, not the effect. Reserve capacity before releasing the queue.
    const admitted = this.#enqueueAdmission(() => this.#admit(tool, snapshot));

    return admitted.then(async () => {
      let succeeded = false;

      try {
        const raw = await execute(snapshot);
        const output: unknown = freezeJsonValue(JSON.parse(canonicalJson(raw)));

        if (isErrorResult(output)) throw new GovernanceToolError(output);
        succeeded = true;

        return output;
      } finally {
        this.#inFlight -= 1;
        this.#runningTools.set(tool, this.#runningTools.get(tool)! - 1);
        // Postcondition failure follows an effect; it is not pre-effect denial.
        await this.#session.recordExecution(tool, succeeded);
      }
    });
  }

  /** Preparation denial consumes one attempt, without invoking policy or tool effects. */
  rejectPreparation(error: GovernanceDenied): Promise<never> {
    return this.#enqueueAdmission(async () => {
      await this.#recordAttempt(error);
      throw error;
    });
  }

  #enqueueAdmission<T>(action: () => Promise<T>): Promise<T> {
    const admitted = this.#queue.then(action);
    this.#queue = admitted.then(
      () => undefined,
      () => {
        /* admission queue tail never rejects so later admissions still run; the caller receives the failure via the returned promise */ return undefined;
      },
    );

    return admitted;
  }

  async #recordAttempt(cause?: GovernanceDenied): Promise<void> {
    if ((await this.#session.incrementAttempts()) >= this.#policy.maxAttempts)
      throw new GovernanceDenied('governed write attempt limit reached', 'attempt_limit', 'max_attempts', { cause });
  }

  async #admit(tool: string, args: Record<string, CanonicalJsonValue>): Promise<void> {
    await this.#recordAttempt();
    const evaluation = await this.evaluate(tool, args);

    if (evaluation.decision !== 'allow')
      throw new GovernanceDenied(evaluation.denyReasons.join('; '), 'precondition', 'anonymous');

    if ((await this.#session.executionCount()) + this.#inFlight >= this.#policy.maxToolCalls)
      throw new GovernanceDenied('governed write session execution limit reached', 'operation_limit', 'max_tool_calls');
    const toolLimit = this.#policy.maxCallsPerTool[tool];

    if (
      toolLimit !== undefined &&
      (await this.#session.toolExecutionCount(tool)) + (this.#runningTools.get(tool) ?? 0) >= toolLimit
    )
      throw new GovernanceDenied(
        'governed write tool execution limit reached',
        'operation_limit',
        'max_calls_per_tool:' + tool,
      );
    this.#inFlight += 1;
    this.#runningTools.set(tool, (this.#runningTools.get(tool) ?? 0) + 1);
  }
}
