import { isRecord } from './run-request-fields.ts';
import {
  validateSetupInput,
  type CompleteInitInput,
  type SetupInputDraft,
  type SetupInputIssue,
  type SetupInputValidation,
} from './init-product-input.js';

export type SetupPromptRequest =
  | { readonly field: 'projectRoot'; readonly pointer: '/projectRoot'; readonly currentValue?: unknown }
  | {
      readonly field: 'model';
      readonly pointer: '/model';
      readonly missing: readonly string[];
      readonly currentValue?: unknown;
    }
  | { readonly field: 'reconcile'; readonly pointer: '/reconcile'; readonly currentValue?: unknown };

export type SetupPromptResponse = { readonly kind: 'value'; readonly value: unknown } | { readonly kind: 'cancelled' };

export interface SetupPromptPort {
  readonly interactive: boolean;
  prompt(request: SetupPromptRequest): Promise<unknown>;
}

export type ResolveSetupInputResult =
  | { readonly status: 'ready'; readonly input: CompleteInitInput }
  | { readonly status: 'input_required'; readonly missing: readonly string[] }
  | { readonly status: 'cancelled' }
  | {
      readonly status: 'refused';
      readonly reason:
        | 'invalid_project_root'
        | 'invalid_model'
        | 'invalid_legacy_project_id_map'
        | 'invalid_prompt_response'
        | 'explicit_value_changed'
        | 'prompt_failed';
      readonly issues: readonly SetupInputIssue[];
    };

function preservesExplicitValues(existing: unknown, completed: unknown): boolean {
  if (existing === undefined) return true;

  if (Array.isArray(existing)) {
    return (
      Array.isArray(completed) &&
      existing.length <= completed.length &&
      existing.every((value, index) => preservesExplicitValues(value, completed[index]))
    );
  }

  if (isRecord(existing)) {
    return (
      isRecord(completed) &&
      Object.keys(existing).every(
        (key) => Object.hasOwn(completed, key) && preservesExplicitValues(existing[key], completed[key]),
      )
    );
  }

  return Object.is(existing, completed);
}

function missingForField(field: SetupPromptRequest['field'], missing: readonly string[]): string[] {
  if (field === 'model') return missing.filter((pointer) => pointer === '/model' || pointer.startsWith('/model/'));
  const pointer = `/${field}`;

  return missing.includes(pointer) ? [pointer] : [];
}

function promptRequest(
  field: SetupPromptRequest['field'],
  draft: SetupInputDraft,
  missing: readonly string[],
): SetupPromptRequest {
  if (field === 'model') {
    const request: SetupPromptRequest = {
      field,
      pointer: '/model',
      missing: missingForField(field, missing),
    };

    if (draft.model !== undefined) Object.assign(request, { currentValue: structuredClone(draft.model) });

    return request;
  }

  if (field === 'projectRoot') {
    const request: SetupPromptRequest = {
      field,
      pointer: '/projectRoot',
    };

    if (draft.projectRoot !== undefined) Object.assign(request, { currentValue: draft.projectRoot });

    return request;
  }

  const request: SetupPromptRequest = {
    field,
    pointer: '/reconcile',
  };

  if (draft.reconcile !== undefined) Object.assign(request, { currentValue: draft.reconcile });

  return request;
}

function acceptPromptResponse(
  field: SetupPromptRequest['field'],
  current: SetupInputDraft,
  response: { readonly kind?: unknown; readonly value?: unknown } | null,
): ResolveSetupInputResult | { status: 'accepted'; value: unknown } {
  if (!response || (response.kind !== 'value' && response.kind !== 'cancelled')) {
    return {
      status: 'refused',
      reason: 'invalid_prompt_response',
      issues: [{ pointer: `/${field}`, message: 'prompt returned an invalid response' }],
    };
  }

  if (response.kind === 'cancelled') return { status: 'cancelled' };

  if (!Object.hasOwn(response, 'value')) {
    return {
      status: 'refused',
      reason: 'invalid_prompt_response',
      issues: [{ pointer: `/${field}`, message: 'prompt value response must include a value' }],
    };
  }

  if (field === 'model' && !preservesExplicitValues(current.model, response.value)) {
    return {
      status: 'refused',
      reason: 'explicit_value_changed',
      issues: [{ pointer: '/model', message: 'prompt completion changed an explicit model value' }],
    };
  }

  return { status: 'accepted', value: response.value };
}

function setupResult(validation: SetupInputValidation): ResolveSetupInputResult {
  return validation.status === 'missing' ? { status: 'input_required', missing: validation.pointers } : validation;
}

export async function resolveSetupInput(
  draft: SetupInputDraft,
  port?: SetupPromptPort,
): Promise<ResolveSetupInputResult> {
  const initial = validateSetupInput(draft);

  if (initial.status !== 'missing') return initial;

  if (!port?.interactive) return setupResult(initial);

  const current = { ...draft };
  let validation = validateSetupInput(current);

  for (const field of ['projectRoot', 'model', 'reconcile'] as const) {
    if (validation.status !== 'missing') return validation;

    if (missingForField(field, validation.pointers).length === 0) continue;

    let response: unknown;

    try {
      response = await port.prompt(promptRequest(field, current, validation.pointers));
    } catch (error) {
      return {
        status: 'refused',
        reason: 'prompt_failed',
        issues: [{ pointer: `/${field}`, message: error instanceof Error ? error.message : 'prompt failed' }],
      };
    }

    const result = acceptPromptResponse(field, current, isRecord(response) ? response : null);

    if (result.status !== 'accepted') return result;
    current[field] = result.value;
    validation = validateSetupInput(current);
  }

  return setupResult(validation);
}
