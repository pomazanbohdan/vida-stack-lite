import { appendFileSync, statSync } from 'node:fs';
import { bodyContext, mutationCoverage, type MutationBodyState } from './mutation-assertion-context.ts';
import assertStrict from 'node:assert/strict';
import {
  assertCliSubprocess as assertUnobservedCli,
  observeMutationCliSubprocess,
  type CliAssertion,
  type CliInvocation,
} from './mutation-cli-child.ts';
import type { MutationBodyEvent } from './mutation-evidence.ts';
import {
  afterAll as bunAfterAll,
  afterEach as bunAfterEach,
  beforeAll as bunBeforeAll,
  beforeEach as bunBeforeEach,
  describe as bunDescribe,
  expect as bunExpect,
  it as bunIt,
  test as bunTest,
} from 'bun:test';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import { isFunctionValue, isNumberValue, isObjectValue, isStringValue } from '../src/contracts/predicate-primitives.js';

type AssertionSource = 'bun-expect' | 'node-assert';

type BodyState = MutationBodyState;

type MutationBodyReceiptInput =
  | Omit<Extract<MutationBodyEvent, { kind: 'body' }>, 'schema' | 'test_file' | 'activation'>
  | Omit<Extract<MutationBodyEvent, { kind: 'hook' }>, 'schema' | 'test_file'>;

type Callable = (this: unknown, ...args: unknown[]) => unknown;

type TestCallback = Callable;

type CallableBinding = { index: number; callback: Callable };

type EachInput =
  | { kind: 'array'; tableRows: unknown[][] }
  | { kind: 'object'; key: string; tableRows: Array<{ copy: object; row: unknown }> };

type BoundEachInput =
  | { kind: 'array'; ids: Set<number> }
  | { kind: 'object'; key: string; rows: WeakMap<object, { id: number; row: unknown }>; ids: Set<number> };

type EachFactory = { method: Callable; receiver: unknown; args: unknown[] };

type InstrumentEachTableResult = { args: unknown[]; input: EachInput };

const receiptFile = process.env.AGENT_MUTATION_BODY_RECEIPTS;
const nativeCliDirectory: string | undefined = undefined;
let bodyId = 0;
let describeId = 0;
let hookId = 0;
let describeIds: number[] = [];
const file = new URL(import.meta.url).searchParams.get('file');
let receiptBytes = 0;

function append(event: MutationBodyReceiptInput): void {
  if (!receiptFile || !file) throw new Error('Mutation body receipt channel is not configured.');
  const activationId = event.kind === 'body' ? process.env.__STRYKER_ACTIVE_MUTANT__ : undefined;
  const state = bodyContext.getStore();
  const childAssertion = state?.childAssertion;
  const childHits = childAssertion && childAssertion.error === state?.assertionError ? childAssertion.hitCount : 0;

  const hitCount =
    state?.testFile === file && state.id === (event.kind === 'body' ? event.body_id : undefined)
      ? state.activationHits + childHits
      : undefined;

  const activation =
    activationId !== undefined && activationId.length > 0 && Number.isSafeInteger(hitCount) && Number(hitCount) >= 0
      ? { activation: { mutant_id: activationId, hit_count: hitCount } }
      : {};

  const line = `${JSON.stringify({ schema: 'MutationBodyEvent/v1', test_file: file, ...event, ...activation })}\n`;
  receiptBytes += Buffer.byteLength(line);

  if (receiptBytes + statSync(receiptFile).size > 4 * 1024 * 1024)
    throw new Error('Mutation body receipts exceeded their size bound.');
  appendFileSync(receiptFile, line, { encoding: 'utf8' });
}

export function assertCliSubprocess(input: CliInvocation, check: CliAssertion): void {
  const mutantId = process.env.__STRYKER_ACTIVE_MUTANT__;

  if (!nativeCliDirectory || !mutantId) return assertUnobservedCli(input, check);
  const body = bodyContext.getStore();

  if (!body?.active || body.testFile !== file)
    throw new Error('Mutation CLI activation must run inside its asserting test.');
  const { result, hitCount } = observeMutationCliSubprocess(input, nativeCliDirectory, mutantId);

  try {
    check(result);
  } catch (error) {
    if (hitCount > 0 && body.assertionSource !== null && body.assertionError === error)
      body.childAssertion = { error, hitCount };
    throw error;
  }
}

function noteAssertion(error: unknown, source: AssertionSource): void {
  const current = bodyContext.getStore();

  if (current) {
    current.assertionError = error;
    current.assertionSource = source;
  }
}

function clearAssertion(): void {
  const current = bodyContext.getStore();

  if (current) {
    current.assertionError = null;
    current.assertionSource = null;
  }
}

function readProperty(target: unknown, key: PropertyKey, receiver: unknown): unknown {
  let current: object | null = (isObjectValue(target) && target !== null) || isFunctionValue(target) ? target : null;

  while (current !== null) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key);

    if (descriptor !== undefined) {
      if ('value' in descriptor) return descriptor.value;
      const getterValue: unknown = descriptor.get?.call(receiver);

      return getterValue;
    }

    const prototype: unknown = Object.getPrototypeOf(current);

    current = prototype !== null && (isObjectValue(prototype) || isFunctionValue(prototype)) ? prototype : null;
  }

  return undefined;
}

function matcherTree(value: unknown) {
  if ((!isObjectValue(value) && !isFunctionValue(value)) || value === null) return value;
  const target = value;

  return new Proxy(target, {
    get(current, key) {
      const member: unknown = readProperty(current, key, current);

      if (!isCallable(member)) return matcherTree(member);

      const callMatcher = (...args: unknown[]) => {
        const state = bodyContext.getStore();

        const clearConsumedEvidence = (): void => {
          if (state) {
            state.assertionError = null;
            state.assertionSource = null;
          }
        };

        const result = callAssertion(member, target, args, 'bun-expect');
        // Successful matchers consume assertion failures; ambiguous overlap remains unproven.

        if (result !== null && (isObjectValue(result) || isFunctionValue(result)) && 'then' in result) {
          void Promise.resolve(result).then(clearConsumedEvidence, () => {
            /* assertion failure is carried by the returned result; this drain only clears consumed evidence */ return undefined;
          });

          return result;
        }

        clearConsumedEvidence();

        return matcherTree(result);
      };

      return callMatcher;
    },
  });
}

function callAssertion(
  target: Callable,
  receiver: unknown,
  args: unknown[],
  source: AssertionSource = 'node-assert',
  consumesThrownError = false,
): unknown {
  try {
    const result: unknown = target.call(receiver, ...args);

    if (result !== null && (isObjectValue(result) || isFunctionValue(result)) && 'then' in result) {
      return Promise.resolve(result)
        .catch((error: unknown) => {
          noteAssertion(error, source);
          throw error;
        })
        .then((value: unknown) => {
          if (consumesThrownError) clearAssertion();

          return value;
        });
    }

    if (consumesThrownError) clearAssertion();

    return result;
  } catch (error) {
    noteAssertion(error, source);
    throw error;
  }
}

function assertionTree(value: unknown) {
  if ((!isObjectValue(value) && !isFunctionValue(value)) || value === null) return value;
  const target = value;

  const assertionMember = (key: PropertyKey) => {
    const member: unknown = readProperty(target, key, target);

    if (isCallable(member)) {
      const consumesThrownError = key === 'throws' || key === 'rejects';

      const callMethod = (...args: unknown[]) =>
        callAssertion(member, target, args, 'node-assert', consumesThrownError);

      return callMethod;
    }

    return assertionTree(member);
  };

  if (isCallable(target))
    return new Proxy(target, {
      apply(_target, thisArg, args) {
        return callAssertion(target, thisArg, args);
      },
      get(_current, key) {
        return assertionMember(key);
      },
    });

  return new Proxy(target, {
    get(_current, key) {
      return assertionMember(key);
    },
  });
}

const assert = assertionTree(assertStrict);

const expect = new Proxy(bunExpect, {
  apply(target, thisArg, args) {
    const callableTarget: unknown = target;
    const callArguments: unknown = args;
    const capturedThisArgument: unknown = thisArg;

    if (!isCallable(callableTarget) || !isUnknownArray(callArguments))
      throw new Error('Mutation expect target is not callable.');

    return matcherTree(callableTarget.call(capturedThisArgument, ...callArguments));
  },
  get(target, key) {
    if (key === 'extend')
      return () => {
        throw new Error('Mutation body adapter does not support expect.extend.');
      };

    const member: unknown = readProperty(target, key, target);

    if (!isCallable(member)) return member;

    const callStatic = (...args: unknown[]): unknown => {
      const result: unknown = member.call(target, ...args);

      return result;
    };

    return callStatic;
  },
});

function withBody(
  callback: TestCallback,
  id: number,
  expectedFailure: boolean,
  eachInput?: BoundEachInput,
): TestCallback {
  return function mutationBody(this: unknown, ...args: unknown[]) {
    let bodyId = id;
    let bodyArgs = args;

    if (eachInput?.kind === 'array') {
      const candidate = args[0];

      if (!isNumberValue(candidate) || !Number.isSafeInteger(candidate) || !eachInput.ids.has(candidate))
        throw new Error('Mutation body adapter could not bind a parametrized array row.');
      bodyId = candidate;
      bodyArgs = args.slice(1);
    } else if (eachInput?.kind === 'object') {
      const candidate = args[0];
      const binding = candidate !== null && isObjectValue(candidate) ? eachInput.rows.get(candidate) : undefined;

      if (!binding) throw new Error('Mutation body adapter could not bind a parametrized object row.');
      bodyId = binding.id;
      bodyArgs = [binding.row, ...args.slice(1)];
    }

    if (!file) throw new Error('Mutation body file is not configured.');

    const state: BodyState = {
      id: bodyId,
      testFile: file,
      active: true,
      activationHits: 0,
      assertionError: null,
      assertionSource: null,
    };

    const run = () => {
      let result;

      try {
        result = callback.apply(this, bodyArgs);
      } catch (error) {
        if (!expectedFailure)
          append({
            kind: 'body',
            body_id: bodyId,
            assertion_cause: state.assertionError === error,
            assertion_source: state.assertionSource,
          });
        throw error;
      }

      if (result !== null && (isObjectValue(result) || isFunctionValue(result)) && 'then' in result) {
        return Promise.resolve(result).catch((error: unknown) => {
          if (!expectedFailure)
            append({
              kind: 'body',
              body_id: bodyId,
              assertion_cause: state.assertionError === error,
              assertion_source: state.assertionSource,
            });
          throw error;
        });
      }

      return result;
    };

    const invoke = () => {
      try {
        const result = bodyContext.run(state, run);

        if (result !== null && (isObjectValue(result) || isFunctionValue(result)) && 'then' in result)
          return Promise.resolve(result).finally(() => {
            state.active = false;
          });
        state.active = false;

        return result;
      } catch (error) {
        state.active = false;
        throw error;
      }
    };

    return mutationCoverage ? mutationCoverage.body(state, invoke) : invoke();
  };
}

function withHook(callback: TestCallback, hook: string, hookId: number): TestCallback {
  return function mutationHook(this: unknown, ...args: unknown[]) {
    const recordFailure = (error: unknown): never => {
      append({ kind: 'hook', hook, error_observed: true });
      throw error;
    };

    const invoke = () => {
      try {
        const result = callback.apply(this, args);

        return result !== null && (isObjectValue(result) || isFunctionValue(result)) && 'then' in result
          ? Promise.resolve(result).catch(recordFailure)
          : result;
      } catch (error) {
        return recordFailure(error);
      }
    };

    if (!file) throw new Error('Mutation hook file is not configured.');

    return mutationCoverage ? mutationCoverage.hook(file, hookId, invoke) : bodyContext.exit(invoke);
  };
}

function registerArgs(
  args: unknown[],
  bodies: boolean,
  expectedFailure: boolean,
  eachArgumentCount: number | null,
  eachInput?: BoundEachInput,
): unknown[] {
  const next = [...args];

  if (!bodies) return describeArgs(next);
  const callbackBinding = findLastCallable(next);

  if (!callbackBinding) {
    // Boolean modifier setup returns a registrar; a title is the registration itself.
    if (mutationCoverage && isStringValue(next[0]))
      mutationCoverage.unsupported('Mutation per-test capture requires a callback for every test registration.');

    return next;
  }

  const { index: callbackIndex, callback } = callbackBinding;

  if (eachArgumentCount === null ? callback.length > 0 : callback.length > eachArgumentCount)
    throw new Error('Mutation body adapter does not support Bun done-callback test forms.');

  const initialTitle = next[0];

  if (!isStringValue(initialTitle)) throw new Error('Mutation body adapter requires a test title string.');
  let title = initialTitle;
  const id = eachInput ? 0 : ++bodyId;

  if (eachInput?.kind === 'array') title = `[mutation-body:%i] ${title}`;
  else if (eachInput?.kind === 'object') title = `[mutation-body:$${eachInput.key}] ${title}`;
  else title = `[mutation-body:${id}] ${title}`;
  next[0] = title;

  if (mutationCoverage) {
    if (!file) throw new Error('Mutation registration file is not configured.');
    const ids = eachInput ? [...eachInput.ids] : [id];

    for (const bodyId of ids) mutationCoverage.register(file, bodyId, expectedFailure, describeIds);
    next[0] = title.replace(
      /^(\[mutation-body:[^\]]+\] )/u,
      `$1[mutation-file:${Buffer.from(file).toString('base64url')}] `,
    );
  }

  next[callbackIndex] = withBody(callback, id, expectedFailure, eachInput);

  return next;
}

function describeArgs(args: unknown[]): unknown[] {
  const capture = mutationCoverage;

  if (!capture) return args;
  const callbackBinding = findLastCallable(args);

  if (!file || !isStringValue(args[0]) || !callbackBinding)
    return capture.unsupported('Mutation per-test capture requires a plain synchronous describe.');
  const { index: callbackIndex, callback } = callbackBinding;
  const parentIds = [...describeIds];
  const id = ++describeId;
  capture.describe(file, id, parentIds, args[0]);
  args[callbackIndex] = function mutationDescribe(this: unknown, ...values: unknown[]) {
    const previous = describeIds;
    describeIds = [...parentIds, id];

    try {
      const result = callback.apply(this, values);

      if (result !== null && (isObjectValue(result) || isFunctionValue(result)) && 'then' in result)
        return capture.unsupported('Mutation per-test capture does not support async describe.');

      return result;
    } finally {
      describeIds = previous;
    }
  };

  return args;
}

function bindEachInput(input: EachInput): BoundEachInput {
  if (input.kind === 'array') {
    const ids = new Set<number>();

    for (const row of input.tableRows) {
      const id = ++bodyId;
      row[0] = id;
      ids.add(id);
    }

    return { kind: 'array', ids };
  }

  const rows = new WeakMap<object, { id: number; row: unknown }>();
  const ids = new Set<number>();

  for (const { copy, row } of input.tableRows) {
    const id = ++bodyId;
    ids.add(id);
    Object.defineProperty(copy, input.key, { value: id, enumerable: true, configurable: true });
    rows.set(copy, { id, row });
  }

  return { kind: 'object', key: input.key, rows, ids };
}

function tableArgumentCount(args: unknown[]): number | null {
  const table = args[0];

  if (!Array.isArray(table)) return null;
  const rows: unknown[] = table;
  const first = rows[0];

  if (first === undefined) return 0;

  return Array.isArray(first) ? first.length : 1;
}

function instrumentEachTable(args: unknown[]): InstrumentEachTableResult {
  const table = args[0];

  if (!Array.isArray(table)) throw new Error('Mutation body adapter requires a Bun test.each table.');
  const rows: unknown[] = table;
  const next = [...args];

  if (!rows.length) return { args: next, input: { kind: 'array', tableRows: [] } };
  const first = rows[0];

  if (Array.isArray(first)) {
    if (!rows.every(isUnknownArray))
      throw new Error('Mutation body adapter does not support mixed Bun test.each row shapes.');
    const tableRows = rows.map((row) => [0, ...row]);
    next[0] = tableRows;

    return { args: next, input: { kind: 'array', tableRows } };
  }

  if (first !== null && isObjectValue(first)) {
    if (!rows.every(isObjectRow))
      throw new Error('Mutation body adapter does not support mixed Bun test.each row shapes.');
    let key = '__vidaMutationBodyId';

    while (rows.some((row) => key in row)) key += '_';

    const tableRows = rows.map((original) => {
      const prototype = Reflect.getPrototypeOf(original);
      const copy = {};

      if (!Reflect.setPrototypeOf(copy, prototype))
        throw new TypeError('Mutation test.each row prototype could not be preserved.');
      Object.defineProperties(copy, Object.getOwnPropertyDescriptors(original));
      Object.defineProperty(copy, key, { value: 0, enumerable: true, configurable: true });

      return { copy, row: original };
    });

    next[0] = tableRows.map(({ copy }) => copy);

    return { args: next, input: { kind: 'object', key, tableRows } };
  }

  if (rows.some((row) => row !== null && isObjectValue(row)))
    throw new Error('Mutation body adapter does not support mixed Bun test.each row shapes.');
  const tableRows = rows.map((row) => [0, row]);
  next[0] = tableRows;

  return { args: next, input: { kind: 'array', tableRows } };
}

function registrationProxy(
  target: unknown,
  bodies: boolean,
  expectedFailure = false,
  eachArgumentCount: number | null = null,
  eachFactory?: EachFactory,
) {
  if (!isFunctionValue(target)) return target;

  return new Proxy(target, {
    apply(fn, thisArg, args) {
      const registration = eachFactory ? makeEachRegistration(eachFactory) : { target: fn, input: undefined };
      const registrationTarget: unknown = registration.target;

      if (!isCallable(registrationTarget)) throw new Error('Mutation registration target is not callable.');

      const result: unknown = registrationTarget.call(
        thisArg,
        ...registerArgs(args, bodies, expectedFailure, eachArgumentCount, registration.input),
      );

      return result;
    },
    get(fn, key) {
      const member: unknown = readProperty(fn, key, fn);

      if (key === 'each' && isCallable(member)) {
        const each = (...args: unknown[]) => {
          if (!bodies && mutationCoverage)
            return mutationCoverage.unsupported('Mutation per-test capture does not support describe.each.');

          if (!bodies) {
            const registrar: unknown = member.call(fn, ...args);

            return registrationProxy(registrar, bodies);
          }

          const registrar: unknown = member.call(fn, ...args);

          return registrationProxy(registrar, bodies, expectedFailure, tableArgumentCount(args), {
            method: member,
            receiver: fn,
            args: [...args],
          });
        };

        return each;
      }

      if (isCallable(member)) {
        const callModifier = (...args: unknown[]) => {
          if (!bodies && mutationCoverage)
            return mutationCoverage.unsupported('Mutation per-test capture does not support describe modifiers.');
          const failingMethod = key === 'failing' || (key === 'failingIf' && args[0] === true);
          const registration = eachFactory ? makeEachRegistration(eachFactory) : { target: fn, input: undefined };

          const registrationMember: unknown = eachFactory
            ? readProperty(registration.target, key, registration.target)
            : member;

          if (!isCallable(registrationMember)) return registrationMember;

          const result: unknown = registrationMember.call(
            registration.target,
            ...(bodies
              ? registerArgs(args, true, expectedFailure || failingMethod, eachArgumentCount, registration.input)
              : args),
          );

          return isFunctionValue(result)
            ? registrationProxy(result, bodies, expectedFailure || failingMethod, eachArgumentCount, eachFactory)
            : result;
        };

        return callModifier;
      }

      return member;
    },
  });
}

function isCallable(value: unknown): value is Callable {
  return isFunctionValue(value);
}

function findLastCallable(args: unknown[]): CallableBinding | undefined {
  for (let index = args.length - 1; index >= 0; index -= 1) {
    const callback = args[index];

    if (isCallable(callback)) return { index, callback };
  }

  return undefined;
}

function isObjectRow(value: unknown): value is object {
  return isRecord(value);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function makeEachRegistration(factory: EachFactory) {
  const instrumented = instrumentEachTable(factory.args);
  const input = bindEachInput(instrumented.input);
  const value: unknown = factory.method.call(factory.receiver, ...instrumented.args);

  if (!isCallable(value)) throw new Error('Mutation body adapter requires Bun test.each to return a registrar.');

  return { target: value, input };
}

function lifecycle(register: unknown, name: string) {
  if (!isCallable(register)) throw new Error(`Bun lifecycle hook ${name} is unavailable.`);

  const registerLifecycle = (...args: unknown[]) => {
    const next = [...args];
    const callbackBinding = findLastCallable(next);

    if (callbackBinding) {
      const { index: callbackIndex, callback } = callbackBinding;
      const id = ++hookId;

      if (mutationCoverage) {
        if (!file) throw new Error('Mutation hook registration file is not configured.');
        mutationCoverage.registerHook(file, id, name, describeIds);
      }

      next[callbackIndex] = withHook(callback, name, id);
    }

    const result: unknown = register.call(undefined, ...next);

    return result;
  };

  return registerLifecycle;
}

export const test = registrationProxy(bunTest, true);
export const it = registrationProxy(bunIt, true);
export const describe = registrationProxy(bunDescribe, false);

export { expect };

export default assert;

export const beforeAll = lifecycle(bunBeforeAll, 'beforeAll');
export const beforeEach = lifecycle(bunBeforeEach, 'beforeEach');
export const afterAll = lifecycle(bunAfterAll, 'afterAll');
export const afterEach = lifecycle(bunAfterEach, 'afterEach');

export * from 'bun:test';
