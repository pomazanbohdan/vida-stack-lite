import { isBigIntValue, isStringValue } from './contracts/predicate-primitives.js';

export const RUNTIME_TIMING_THRESHOLD_MS = 2_000;

export const RUNTIME_TIMING_OPERATIONS = [
  'createRuntimeKernel',
  'readConfig',
  'readProjectContext',
  'evaluateGovernance',
  'runGovernedWrite',
] as const;

export type RuntimeTimingOperation = (typeof RUNTIME_TIMING_OPERATIONS)[number];

export interface RuntimeClock {
  readonly monotonicNs: () => bigint;
}

export interface RuntimeTimingEvent {
  readonly schema: 'RuntimeTiming/v1';
  readonly operation: RuntimeTimingOperation;
  readonly call_id: string;
  readonly started_at_ns: string;
  readonly elapsed_ns: string;
  readonly elapsed_ms: number;
  readonly processing_time_ms: number;
  readonly threshold_ms: number;
  readonly within_budget: boolean;
  readonly optimization_required: boolean;
  readonly optimization_reason?: string;
  readonly outcome: 'success' | 'error';
  readonly error_code?: RuntimeErrorCode;
  readonly clock_error?: 'CLOCK_READ_FAILED' | 'CLOCK_REGRESSION';
}

type RuntimeErrorCode =
  | 'VALIDATION_ERROR'
  | 'DENIED'
  | 'HOST_GAP'
  | 'CONFIG_CHANGED'
  | 'CAS_FAILURE'
  | 'UNEXPECTED_ERROR';

export interface RuntimeTimingSink {
  readonly record: (event: RuntimeTimingEvent) => void | PromiseLike<void>;
}

export interface RuntimeTimingOptions {
  readonly clock?: RuntimeClock;
  readonly sink?: RuntimeTimingSink;
  readonly thresholdMs?: number;
  readonly optimizationReason?: string;
}

class SystemClock implements RuntimeClock {
  readonly monotonicNs = process.hrtime.bigint.bind(process.hrtime);
}

const systemClock: RuntimeClock = Object.freeze(new SystemClock());
let callSequence = 0n;

function nextCallId(): string {
  callSequence += 1n;

  return `runtime-call-${callSequence.toString()}`;
}

interface ClockReading {
  value: bigint;
  error?: 'CLOCK_READ_FAILED';
}

async function readClock(clock: RuntimeClock): Promise<ClockReading> {
  return Promise.resolve()
    .then(() => clock.monotonicNs())
    .then((value): ClockReading => {
      if (!isBigIntValue(value) || value < 0n) return { value: 0n, error: 'CLOCK_READ_FAILED' };

      return { value };
    })
    .catch(() => ({ value: 0n, error: 'CLOCK_READ_FAILED' as const }));
}

function classificationText(value: string): string {
  return value.slice(0, 256).toLowerCase();
}

function ownErrorText(error: unknown, property: 'message' | 'code'): string | undefined {
  const descriptor = Object.getOwnPropertyDescriptor(error ?? {}, property);

  if (!descriptor || !Object.hasOwn(descriptor, 'value')) return undefined;
  const value: unknown = descriptor.value;

  return isStringValue(value) ? classificationText(value) : undefined;
}

function ignoreObservationFailure(): undefined {
  // Missing error metadata and failed sinks must never replace the action's result.
}

async function safeStringProperty(error: unknown, property: 'message' | 'code'): Promise<string | undefined> {
  const read = () => ownErrorText(error, property);

  return Promise.resolve().then(read).catch(ignoreObservationFailure);
}

async function errorCode(error: unknown): Promise<RuntimeErrorCode> {
  const message = await (isStringValue(error)
    ? Promise.resolve(classificationText(error))
    : safeStringProperty(error, 'message'));

  const code = await safeStringProperty(error, 'code');
  const details = [code, message].join(' ');

  const rules: readonly [RuntimeErrorCode, readonly string[]][] = [
    ['DENIED', ['denied', 'authorization', 'approval']],
    ['CONFIG_CHANGED', ['config', 'topology']],
    ['CAS_FAILURE', ['cas', 'revision', 'fencing']],
    ['HOST_GAP', ['host', 'capability', 'native']],
    ['VALIDATION_ERROR', ['invalid', 'required', 'rejected']],
  ];

  const match = rules.find(([, terms]) => terms.some((term) => details.includes(term)));

  return match?.[0] ?? 'UNEXPECTED_ERROR';
}

function elapsedMilliseconds(elapsedNs: bigint): number {
  const elapsedNumber = Number(elapsedNs);

  return Math.min(Number.MAX_VALUE, elapsedNumber / 1_000_000);
}

function emit(sink: RuntimeTimingSink, event: RuntimeTimingEvent): void {
  void Promise.resolve()
    .then(() => sink.record(event))
    .catch(ignoreObservationFailure);
}

function timingInterval(started: ClockReading, ended: ClockReading, thresholdMs: number, optimizationReason: string) {
  const clockError = started.error ?? ended.error ?? (ended.value < started.value ? 'CLOCK_REGRESSION' : undefined);

  if (clockError !== undefined) {
    return {
      elapsed_ns: '0',
      elapsed_ms: 0,
      processing_time_ms: 0,
      threshold_ms: thresholdMs,
      within_budget: false,
      optimization_required: false,
      optimization_reason: 'monotonic clock error',
      clock_error: clockError,
    } as const;
  }

  const elapsedNs = ended.value - started.value;
  const elapsedMs = elapsedMilliseconds(elapsedNs);
  const optimizationRequired = elapsedMs >= thresholdMs;

  const interval = {
    elapsed_ns: elapsedNs.toString(),
    elapsed_ms: elapsedMs,
    processing_time_ms: elapsedMs,
    threshold_ms: thresholdMs,
    within_budget: !optimizationRequired,
    optimization_required: optimizationRequired,
  };

  return optimizationRequired ? { ...interval, optimization_reason: optimizationReason } : interval;
}

function resolveTimingOptions(options: RuntimeTimingOptions): Required<RuntimeTimingOptions> {
  const clock = options.clock ?? systemClock;
  const sink = options.sink ?? defaultRuntimeTimingSink();
  const { thresholdMs = RUNTIME_TIMING_THRESHOLD_MS } = options;

  if (!Number.isFinite(thresholdMs) || thresholdMs <= 0) throw new Error('runtime timing threshold must be positive');

  const optimizationReason = options.optimizationReason ?? `runtime call exceeded ${thresholdMs}ms`;

  return { clock, sink, thresholdMs, optimizationReason };
}

async function finish(
  operation: RuntimeTimingOperation,
  callId: string,
  started: ClockReading,
  options: Required<RuntimeTimingOptions>,
  outcome: RuntimeTimingEvent['outcome'],
  failure: unknown,
): Promise<void> {
  const { clock, sink, thresholdMs, optimizationReason } = options;
  const ended = await readClock(clock);

  const event: RuntimeTimingEvent = {
    schema: 'RuntimeTiming/v1',
    operation,
    call_id: callId,
    started_at_ns: started.value.toString(),
    ...timingInterval(started, ended, thresholdMs, optimizationReason),
    outcome,
  };

  emit(sink, outcome === 'error' ? { ...event, error_code: await errorCode(failure) } : event);
}

export function defaultRuntimeClock(): RuntimeClock {
  return systemClock;
}

export function defaultRuntimeTimingSink(): RuntimeTimingSink {
  return Object.freeze({
    record: (event: RuntimeTimingEvent) => {
      const prefix = event.optimization_required ? 'runtime call requires optimization' : 'runtime call';
      console.error(`${prefix}: ${JSON.stringify(event)}`);
    },
  });
}

export async function invokeTimed<T>(
  operation: RuntimeTimingOperation,
  action: () => T | Promise<T>,
  options: RuntimeTimingOptions = {},
): Promise<T> {
  const timing = resolveTimingOptions(options);
  const callId = nextCallId();
  const started = await readClock(timing.clock);

  return Promise.resolve()
    .then(action)
    .then(
      async (value) => {
        await finish(operation, callId, started, timing, 'success', undefined);

        return value;
      },
      async (error) => {
        await finish(operation, callId, started, timing, 'error', error);
        throw error;
      },
    );
}
