#!/usr/bin/env bun
import { isRecord } from './run-request-fields.ts';
import {
  createCliHostStateStore,
  closeWorkspaceDatabaseWithAdmission,
  openCliHostStateDatabase,
  openCliWorkspaceDatabase,
} from './workspace-database-cli.ts';
import { reconcileCliContracts, reconcileExpectedOptions } from './reconcile-cli-contracts.ts';
import { lstatSync, type BigIntStats } from 'node:fs';
import path from 'node:path';
import { canonicalJsonDigest, rfc3339TimestampMilliseconds } from '../src/contracts/public-ingress.ts';
import { structuredJsonValue, type CanonicalJsonValue } from '../src/contracts/canonical-json-core.ts';
import { loadRuntimeConfig } from '../src/config/runtime-config.ts';
import { loadProjectSetContext } from '../src/config/project-context.ts';
import { requireSafeRepositoryAccess, type SafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import { sessionHandoffDatabasePath, sessionHandoffDatabaseRelativePath } from '../src/config/project-paths.ts';
import { deriveWorkspaceId } from '../src/workspace-identity.ts';
import { withWorkspaceDatabaseClose } from '../src/config/workspace-database-raw.js';

function required(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(`vida repair delivered-work-continuation: ${message}`);
}

const same = (a: unknown, b: unknown): boolean => canonicalJsonDigest(a) === canonicalJsonDigest(b);

type CliValues = Readonly<Record<string, string>>;

function value(values: CliValues, key: string): string {
  const found = values[key];
  required(isStringValue(found), `missing ${key}`);

  return found;
}

function expectedRepairOptions(values: CliValues): string[] {
  const expected = reconcileExpectedOptions('delivered-work-continuation', value(values, '--mode'), values);
  required(expected !== undefined, 'repair mode has no declared option set');

  return expected;
}

function isValidPlanningAttribution(values: CliValues): boolean {
  const actor = value(values, '--actor');
  const timestamp = value(values, '--timestamp');

  return (
    actor.trim().length > 0 &&
    timestamp.trim().length > 0 &&
    actor === actor.trim() &&
    actor.length <= 256 &&
    !/\p{Cc}/u.test(actor) &&
    rfc3339TimestampMilliseconds(timestamp) !== null
  );
}

function isValidPlanningIdentity(values: CliValues): boolean {
  const projectIds = value(values, '--projects').split(',');
  const attempt = value(values, '--attempt');

  return (
    value(values, '--work-id').length > 0 &&
    /^[1-9][0-9]*$/.test(attempt) &&
    Number.isSafeInteger(Number(attempt)) &&
    digestPattern.test(value(values, '--action-id')) &&
    projectIds.every((id) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)) &&
    new Set(projectIds).size === projectIds.length
  );
}

function validatePlanningArgs(values: CliValues): void {
  required(
    isValidPlanningAttribution(values) && isValidPlanningIdentity(values),
    'inspect/plan identity or attribution missing',
  );
}

function pairedArguments(args: readonly string[]) {
  const values: Record<string, string> = {};
  required(args.length % 2 === 0, 'repair arguments must be paired');

  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    const argument = args[i + 1];
    required(
      isStringValue(key) &&
        key.startsWith('--') &&
        isStringValue(argument) &&
        argument.length > 0 &&
        !Object.hasOwn(values, key),
      'invalid arguments',
    );
    values[key] = argument;
  }

  return values;
}

function parse(args: readonly string[]) {
  const values = pairedArguments(args);
  const mode = value(values, '--mode');
  required(
    value(values, '--kind') === 'delivered-work-continuation' &&
      reconcileCliContracts['delivered-work-continuation']?.modes.includes(mode) === true &&
      path.isAbsolute(value(values, '--project-root')) &&
      path.resolve(value(values, '--project-root')) === value(values, '--project-root') &&
      /^[a-z0-9][a-z0-9._-]{0,79}$/.test(value(values, '--repair-id')),
    'mode, project root or repair id invalid',
  );
  required(same(Object.keys(values).sort(), expectedRepairOptions(values).sort()), 'missing or unexpected arguments');

  if (mode === 'inspect' || mode === 'plan') validatePlanningArgs(values);

  return values;
}

const maxPlanBytes = 64 * 1024 * 1024;

function singleLinkFile(info: BigIntStats): boolean {
  return info.isFile() && !info.isSymbolicLink() && info.nlink === 1n;
}

function safeIdentity(file: string, label: string) {
  const info = lstatSync(file, { bigint: true });
  required(singleLinkFile(info), `${label} must be a single-link regular file`);

  return { dev: info.dev, ino: info.ino };
}

function readPlan(access: SafeRepositoryAccess, root: string, repairId: string): CanonicalJsonValue {
  const relative = `.agent/work/${repairId}/repair-plan.v1.json`;
  const file = path.join(root, relative);
  const before = lstatSync(file, { bigint: true });
  required(singleLinkFile(before) && before.size <= BigInt(maxPlanBytes), 'repair plan path or size is unsafe');
  const bytes = access.readBytes(relative, 'delivered-work continuation repair plan');
  const after = lstatSync(file, { bigint: true });
  required(
    singleLinkFile(after) &&
      before.dev === after.dev &&
      before.ino === after.ino &&
      before.size === after.size &&
      before.mtimeNs === after.mtimeNs &&
      BigInt(bytes.length) === before.size &&
      bytes.length <= maxPlanBytes,
    'repair plan identity changed or bounded read exceeded',
  );
  const plan: unknown = JSON.parse(bytes.toString('utf8'));
  required(bytes.equals(Buffer.from(`${JSON.stringify(plan, null, 2)}\n`)), 'repair plan bytes are not canonical');

  return structuredJsonValue(plan);
}

function writePlan(access: SafeRepositoryAccess, repairId: string, plan: unknown): void {
  const relative = `.agent/work/${repairId}/repair-plan.v1.json`;
  const bytes = Buffer.from(`${JSON.stringify(plan, null, 2)}\n`);
  required(bytes.length <= maxPlanBytes, 'repair plan exceeds the bounded artifact size');
  access.ensureDirectory(`.agent/work/${repairId}`, 'delivered-work continuation repair work root');
  access.writeExclusive(relative, bytes.toString('utf8'), 'delivered-work continuation repair plan');
}

type RepairBranch = 'historical_terminal_review' | 'configured_frontier';

function requirePlanBranch(branch: unknown): RepairBranch {
  required(
    branch === 'historical_terminal_review' || branch === 'configured_frontier',
    'repair plan branch is unsupported',
  );

  return branch;
}

function validatePlan(planValue: unknown, workspaceId: string): Record<string, unknown> & { branch: RepairBranch } {
  required(isRecord(planValue), 'repair plan must be an object');
  const plan = planValue;
  required(plan.schema === 'DeliveredWorkContinuationIntegrityRepairPlan/v1', 'repair plan schema differs');
  const digest = plan.digest;
  const { digest: _digest, ...body } = plan;
  required(isStringValue(digest), 'frozen repair plan digest differs');
  required(digestPattern.test(digest), 'frozen repair plan digest differs');
  required(canonicalJsonDigest(body) === digest, 'frozen repair plan digest differs');
  const inspection = plan.inspection;
  required(isRecord(inspection), 'repair plan belongs to another workspace');
  required(inspection.workspace_id === workspaceId, 'repair plan belongs to another workspace');
  const branch = requirePlanBranch(plan.branch);

  return { ...plan, branch };
}

type DeliveredWorkContinuationRepairResult =
  | { status: 'repairable_current_v1'; repair_id: string; plan_digest: string; branch: RepairBranch }
  | { status: 'planned'; repair_id: string; plan_digest: string; branch: RepairBranch }
  | ReturnType<ReturnType<typeof createCliHostStateStore>['applyDeliveredWorkContinuationRepair']>;

export {
  validateConfiguredFrontierReceiptStructure,
  validateConfiguredFrontierRepairReceipt,
  assertApplicableRepairBranch,
} from '../src/orchestration/delivered-work-continuation-repair.ts';

import { assertApplicableRepairBranch } from '../src/orchestration/delivered-work-continuation-repair.ts';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';
import { SHA256_HEX as digestPattern } from '../src/contracts/check-primitives.ts';

export async function runDeliveredWorkContinuationRepair(
  args: Parameters<typeof parse>[0],
): Promise<DeliveredWorkContinuationRepairResult> {
  const values = parse(args);
  const root = value(values, '--project-root');
  const access = requireSafeRepositoryAccess(root);
  const config = loadRuntimeConfig(root);
  const repairId = value(values, '--repair-id');
  const workspaceId = deriveWorkspaceId(config.repository.repository_id, root);
  const relativeDatabasePath = sessionHandoffDatabaseRelativePath(config);
  access.assertDirectory(config.control.work_root, 'configured Host work root');
  required(
    access.fileExists(relativeDatabasePath, 'configured Host database'),
    'configured Host database is absent or unsafe',
  );
  const databasePath = sessionHandoffDatabasePath(root, config);
  const databaseIdentity = safeIdentity(databasePath, 'configured Host database');
  const mode = value(values, '--mode');
  const readonly = ['inspect', 'plan'].includes(mode);

  const database = readonly
    ? openCliWorkspaceDatabase(root, databasePath, workspaceId, true)
    : openCliHostStateDatabase(root, databasePath, workspaceId);

  return withWorkspaceDatabaseClose(
    database,
    () => {
      const store = createCliHostStateStore(
        database,
        workspaceId,
        undefined,
        undefined,
        undefined,
        undefined,
        root,
        undefined,
        undefined,
        undefined,
        readonly,
      );

      if (readonly) {
        const projectIds = value(values, '--projects').split(',').sort();
        const project = loadProjectSetContext(root, config, config.repository.repository_id, projectIds);

        const inspection = store.inspectDeliveredWorkContinuationRepair(
          {
            repository_id: config.repository.repository_id,
            project_ids: projectIds,
            integrations_digest: project.integrations_digest,
            work_id: value(values, '--work-id'),
          },
          Number(value(values, '--attempt')),
          value(values, '--action-id'),
        );

        const branch = repairBranchFromInspectionPayload(inspection.row.payload);

        const planBody = {
          schema: 'DeliveredWorkContinuationIntegrityRepairPlan/v1',
          branch,
          repair_id: repairId,
          actor: value(values, '--actor'),
          timestamp: value(values, '--timestamp'),
          inspection,
        };

        if (mode === 'inspect')
          return {
            status: 'repairable_current_v1',
            repair_id: repairId,
            plan_digest: canonicalJsonDigest(planBody),
            branch: planBody.branch,
          };
        const plan = { ...planBody, digest: canonicalJsonDigest(planBody) };
        writePlan(access, repairId, plan);

        return { status: 'planned', repair_id: repairId, plan_digest: plan.digest, branch: plan.branch };
      }

      const plan = validatePlan(readPlan(access, root, repairId), workspaceId);
      assertApplicableRepairBranch(plan.branch);

      if (mode === 'apply') store.reserveDeliveredWorkContinuationRepair(plan);

      return store.applyDeliveredWorkContinuationRepair(plan);
    },
    (closedDatabase) => {
      closeWorkspaceDatabaseWithAdmission(closedDatabase);
      const afterIdentity = safeIdentity(databasePath, 'configured Host database');
      required(
        databaseIdentity.dev === afterIdentity.dev && databaseIdentity.ino === afterIdentity.ino,
        'configured Host database identity changed',
      );
    },
    'Delivered work continuation repair and admitted database close failed',
  );
}

function repairBranchFromInspectionPayload(payload: string): RepairBranch {
  const receipt: unknown = JSON.parse(payload);
  required(
    isRecord(receipt) && isRecord(receipt.request) && isRecord(receipt.request.action),
    'repair receipt action is malformed',
  );

  return requirePlanBranch(receipt.request.action.kind);
}
