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

export function validateSetupInput(draft: SetupInputDraft): SetupInputValidation {
  const missing = new Set<string>();
  const issues: SetupInputIssue[] = [];
  let projectRoot: string | undefined;
  let model: ProductModelDefinition | undefined;
  let reconcile: boolean | undefined;
  let legacyProjectIdMap: LegacyProjectIdMap | undefined;

  if (draft.projectRoot === undefined) {
    missing.add('/projectRoot');
  } else if (!isStringValue(draft.projectRoot) || !isAbsolute(draft.projectRoot) || /\p{Cc}/u.test(draft.projectRoot)) {
    return {
      status: 'refused',
      reason: 'invalid_project_root',
      issues: [{ pointer: '/projectRoot', message: 'must be an explicit absolute path without control characters' }],
    };
  } else {
    projectRoot = draft.projectRoot;
  }

  if (draft.model === undefined) {
    missing.add('/model');
  } else {
    const parsed = productModelSchema.safeParse(draft.model, { reportInput: true });

    if (parsed.success) {
      model = parsed.data;
    } else {
      let hasInvalidModelIssue = false;

      for (const issue of parsed.error.issues) {
        const pointers = missingModelPointers(issue);

        if (pointers.length > 0) {
          pointers.forEach((pointer) => missing.add(pointer));
        } else if (
          issue.code === 'too_small' &&
          issue.path.length === 1 &&
          issue.path[0] === 'projects' &&
          isRecord(draft.model) &&
          Array.isArray(draft.model.projects) &&
          draft.model.projects.length === 0
        ) {
          missing.add('/model/projects');
        } else {
          hasInvalidModelIssue = true;
          issues.push({ pointer: jsonPointer(issue.path), message: issue.message });
        }
      }

      if (hasInvalidModelIssue) return { status: 'refused', reason: 'invalid_model', issues };
    }
  }

  if (draft.reconcile === undefined) {
    missing.add('/reconcile');
  } else if (!isBooleanValue(draft.reconcile)) {
    return {
      status: 'refused',
      reason: 'invalid_model',
      issues: [{ pointer: '/reconcile', message: 'must be a boolean' }],
    };
  } else {
    reconcile = draft.reconcile;
  }

  if (draft.legacyProjectIdMap !== undefined) {
    const checkedMap = validateLegacyProjectIdMap(
      draft.legacyProjectIdMap,
      model ? new Set(model.projects.map((project) => project.project_id)) : undefined,
    );

    if (checkedMap.issues.length > 0) {
      return { status: 'refused', reason: 'invalid_legacy_project_id_map', issues: checkedMap.issues };
    }

    legacyProjectIdMap = checkedMap.value;
  }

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
