import { isRecord } from './run-request-fields.ts';
import { isAbsolute } from 'node:path';
import type { ZodIssue } from 'zod';
import { productModelSchema, type ProductModelDefinition } from '../src/config/product-model.js';
import { isBooleanValue, isStringValue } from '../src/contracts/predicate-primitives.ts';

export type LegacyProjectIdMap = Readonly<Record<string, string>>;

export interface CompleteInitInput {
  readonly projectRoot: string;
  readonly model: ProductModelDefinition;
  readonly reconcile: boolean;
  readonly legacyProjectIdMap?: LegacyProjectIdMap;
}

export interface SetupInputDraft {
  readonly projectRoot?: unknown;
  readonly model?: unknown;
  readonly reconcile?: unknown;
  readonly legacyProjectIdMap?: unknown;
}

export interface SetupInputIssue {
  readonly pointer: string;
  readonly message: string;
}

export type SetupInputValidation =
  | { readonly status: 'ready'; readonly input: CompleteInitInput }
  | { readonly status: 'missing'; readonly pointers: readonly string[] }
  | {
      readonly status: 'refused';
      readonly reason: 'invalid_project_root' | 'invalid_model' | 'invalid_legacy_project_id_map';
      readonly issues: readonly SetupInputIssue[];
    };

function jsonPointer(path: readonly PropertyKey[]): string {
  if (path.length === 0) return '/model';

  return `/model/${path.map((part) => String(part).replaceAll('~', '~0').replaceAll('/', '~1')).join('/')}`;
}

function isMissingModelIssue(issue: ZodIssue): boolean {
  return (issue.code === 'invalid_type' || issue.code === 'invalid_value') && issue.input === undefined;
}

function missingModelPointers(issue: ZodIssue): string[] {
  if (isMissingModelIssue(issue)) return [jsonPointer(issue.path)];

  if (issue.code !== 'invalid_union') return [];

  const possible = issue.errors
    .filter((branch) => branch.length > 0 && branch.every(isMissingModelIssue))
    .map((branch) => new Set(branch.map((detail) => jsonPointer([...issue.path, ...detail.path]))));

  const [first, ...alternatives] = possible;

  return first ? [...first].filter((pointer) => alternatives.every((branch) => branch.has(pointer))) : [];
}

type LegacyProjectIdMapValidation = {
  readonly value?: LegacyProjectIdMap;
  readonly issues: readonly SetupInputIssue[];
};

function validateLegacyProjectIdMap(
  value: unknown,
  projectIds: ReadonlySet<string> | undefined,
): LegacyProjectIdMapValidation {
  if (!isRecord(value)) return { issues: [{ pointer: '/legacyProjectIdMap', message: 'must be an object map' }] };
  const entries = Object.entries(value);
  const seenTargets = new Set<string>();
  const normalized: Record<string, string> = {};
  const issues: SetupInputIssue[] = [];

  for (const [legacyId, projectId] of entries) {
    const pointer = `/legacyProjectIdMap/${legacyId.replaceAll('~', '~0').replaceAll('/', '~1')}`;

    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(legacyId)) {
      issues.push({ pointer, message: 'legacy project id must be a valid identifier' });
      continue;
    }

    if (!isStringValue(projectId) || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(projectId)) {
      issues.push({ pointer, message: 'mapped project id must be a valid identifier' });
      continue;
    }

    if (projectIds && !projectIds.has(projectId)) {
      issues.push({ pointer, message: 'mapped project id must exist in the product model' });
      continue;
    }

    if (seenTargets.has(projectId)) {
      issues.push({ pointer, message: 'mapped project ids must be unique' });
      continue;
    }

    seenTargets.add(projectId);
    normalized[legacyId] = projectId;
  }

  return issues.length > 0 ? { issues } : { value: normalized, issues };
}

type SetupRefusal = Extract<SetupInputValidation, { status: 'refused' }>;

type CheckedField<T> = { status: 'checked'; value: T | undefined } | SetupRefusal;

function setupRoot(draft: SetupInputDraft, missing: Set<string>): CheckedField<string> {
  if (draft.projectRoot === undefined) {
    missing.add('/projectRoot');

    return { status: 'checked', value: undefined };
  }

  if (!isStringValue(draft.projectRoot) || !isAbsolute(draft.projectRoot) || /\p{Cc}/u.test(draft.projectRoot)) {
    return {
      status: 'refused',
      reason: 'invalid_project_root',
      issues: [{ pointer: '/projectRoot', message: 'must be an explicit absolute path without control characters' }],
    };
  }

  return { status: 'checked', value: draft.projectRoot };
}

function isEmptyProjectList(issue: ZodIssue, draft: SetupInputDraft): boolean {
  return (
    issue.code === 'too_small' &&
    issue.path.length === 1 &&
    issue.path[0] === 'projects' &&
    isRecord(draft.model) &&
    Array.isArray(draft.model.projects) &&
    draft.model.projects.length === 0
  );
}

function setupModel(draft: SetupInputDraft, missing: Set<string>): CheckedField<ProductModelDefinition> {
  if (draft.model === undefined) {
    missing.add('/model');

    return { status: 'checked', value: undefined };
  }

  const parsed = productModelSchema.safeParse(draft.model, { reportInput: true });

  if (parsed.success) return { status: 'checked', value: parsed.data };
  const issues: SetupInputIssue[] = [];

  for (const issue of parsed.error.issues) {
    const pointers = missingModelPointers(issue);

    if (pointers.length > 0) pointers.forEach((pointer) => missing.add(pointer));
    else if (isEmptyProjectList(issue, draft)) missing.add('/model/projects');
    else issues.push({ pointer: jsonPointer(issue.path), message: issue.message });
  }

  return issues.length
    ? { status: 'refused', reason: 'invalid_model', issues }
    : { status: 'checked', value: undefined };
}

function setupReconcile(draft: SetupInputDraft, missing: Set<string>): CheckedField<boolean> {
  if (draft.reconcile === undefined) {
    missing.add('/reconcile');

    return { status: 'checked', value: undefined };
  }

  if (!isBooleanValue(draft.reconcile)) {
    return {
      status: 'refused',
      reason: 'invalid_model',
      issues: [{ pointer: '/reconcile', message: 'must be a boolean' }],
    };
  }

  return { status: 'checked', value: draft.reconcile };
}

function setupMapping(draft: SetupInputDraft, model: ProductModelDefinition | undefined): LegacyProjectIdMapValidation {
  if (draft.legacyProjectIdMap === undefined) return { issues: [] };

  return validateLegacyProjectIdMap(
    draft.legacyProjectIdMap,
    model ? new Set(model.projects.map((project) => project.project_id)) : undefined,
  );
}

export function validateSetupInput(draft: SetupInputDraft): SetupInputValidation {
  const missing = new Set<string>();
  const checkedRoot = setupRoot(draft, missing);

  if (checkedRoot.status === 'refused') return checkedRoot;
  const projectRoot = checkedRoot.value;
  const checkedModel = setupModel(draft, missing);

  if (checkedModel.status === 'refused') return checkedModel;
  const model = checkedModel.value;
  const checkedReconcile = setupReconcile(draft, missing);

  if (checkedReconcile.status === 'refused') return checkedReconcile;
  const reconcile = checkedReconcile.value;
  const { value: legacyProjectIdMap, issues } = setupMapping(draft, model);

  if (issues.length) return { status: 'refused', reason: 'invalid_legacy_project_id_map', issues };

  if (projectRoot === undefined || model === undefined || reconcile === undefined) {
    return { status: 'missing', pointers: [...missing] };
  }

  const input: CompleteInitInput = {
    projectRoot,
    model,
    reconcile,
  };

  if (legacyProjectIdMap !== undefined) Object.assign(input, { legacyProjectIdMap });

  return {
    status: 'ready',
    input,
  };
}
