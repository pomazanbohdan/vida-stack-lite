/**
 * Consumer configuration codec: request types, mapping check, the single
 * operation journal validator and frozen relocation validator. The capture and
 * executor modules both read this contract; it imports neither of them and
 * grants no write permission.
 */
import { Ajv2020 } from 'ajv/dist/2020.js';
import { z } from 'zod';
import schema from '../schemas/consumer-configuration-operation.v2.schema.json' with { type: 'json' };
import productSchema from '../schemas/product-model.v1.schema.json' with { type: 'json' };
import { productModelSchema, type ProductModelDefinition } from '../src/config/product-model.ts';
import { parseRuntimeConfigYaml } from '../src/config/runtime-config.ts';
import { deriveWorkspaceId } from '../src/workspace-identity.ts';
import { isRecord } from './run-request-fields.ts';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';
import { projectMappings } from './project-mapping-contract.ts';
import {
  isRelocationEntryName,
  parseConsumerProjectMoves,
  rebaseDocumentationPolicy,
} from './consumer-project-relocation.ts';
import { sha256Hex } from '../src/contracts/check-primitives.ts';

export interface ConsumerConfigurationRequestV1 {
  readonly schema?: never;
  readonly projectRoot: string;
  readonly repository: string;
  readonly projectMappings: readonly string[];
  readonly teamProjectGrants?: readonly string[];
  readonly projectMoves?: readonly string[];
}

export interface ConsumerConfigurationRequestV2 {
  readonly schema: 'ConsumerConfigurationRequest/v2';
  readonly version: 2;
  readonly projectRoot: string;
  readonly repository: string;
  readonly productModel: ProductModelDefinition;
  readonly legacyProjectIdMap?: Readonly<Record<string, string>>;
  readonly teamProjectGrants?: readonly string[];
  readonly projectMoves?: readonly string[];
}

export type VersionedConsumerConfigurationRequest = ConsumerConfigurationRequestV1 | ConsumerConfigurationRequestV2;

export interface Bytes {
  readonly base64: string;
  readonly sha256: string;
}

type MoveState = 'not-started' | 'issued' | 'completed';

export interface FrozenRelocation {
  readonly inventory: readonly {
    readonly move: { readonly id: string; readonly oldRoot: string; readonly newRoot: string };
    readonly rootIdentity: string;
    readonly destinationIdentity: string;
    readonly directories: readonly {
      readonly path: string;
      readonly identity: string;
      readonly entries: readonly string[];
    }[];
    readonly targetDirectories?: readonly { readonly path: string; readonly identity: string }[];
    readonly pendingDirectory?: string;
    readonly files: readonly {
      readonly source: string;
      readonly destination: string;
      readonly identity: string;
      readonly sha256: string;
      readonly size: number;
      readonly state: MoveState;
    }[];
  }[];
  readonly policy: { readonly before: Bytes; readonly target: Bytes; readonly state: MoveState };
}

export interface ConsumerConfigurationOperation {
  readonly schema: 'ConsumerConfigurationOperation/v2';
  readonly version: 2;
  readonly request: VersionedConsumerConfigurationRequest;
  readonly operation_id: string;
  readonly root: string;
  readonly root_identity: string;
  readonly workspace_id: string;
  readonly binding: string;
  readonly before: readonly Bytes[];
  readonly target: Bytes;
  readonly receipt: { readonly before: Bytes; readonly target: Bytes } | null;
  readonly relocation?: FrozenRelocation;
  readonly progress: 'intent' | 'config_applied' | 'receipt_applied' | 'complete';
}

const validate = new Ajv2020({
  strict: true,
  allErrors: false,
  ownProperties: true,
  schemas: [productSchema],
}).compile<ConsumerConfigurationOperation>(schema);

export const configurationJournalHeader = { schema: 'ConsumerConfigurationOperation/v2', version: 2 } as const;

export const configurationArchivePath = (operationId: string): string =>
  `.agent/consumer-configuration-operation.${operationId}.v2.json`;

/** The retired journal is only recognized to refuse it; it is never read. */
export const retiredConfigurationArchivePath = (operationId: string): string =>
  `.agent/consumer-configuration-operation.${operationId}.v1.json`;

export const retiredConfigurationJournalRefusal =
  'ConsumerConfigurationOperation/v1 journal is no longer supported; finish it with the runtime version that wrote it';

export const retiredConfigurationJournalSchema = z.object({
  schema: z.literal('ConsumerConfigurationOperation/v1'),
});

const validateRelocation = new Ajv2020({
  strict: true,
  allErrors: false,
  ownProperties: true,
}).compile<FrozenRelocation>({ $defs: schema.$defs, $ref: '#/$defs/relocation' });

export const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function verifiedBytes(entry: Bytes, message: string) {
  const bytes = decoded(entry);

  if (bytes.toString('base64') !== entry.base64 || sha(bytes) !== entry.sha256) throw new Error(message);

  return bytes;
}

function validateOperationBytes(value: ConsumerConfigurationOperation) {
  // The shared pending reader accepts at most 8 MiB, including the serialized newline.
  if (Buffer.byteLength(JSON.stringify(value) + '\n') > 8 * 1024 * 1024)
    throw new Error('Configuration operation exceeds pending reader limit');

  for (const entry of [
    ...value.before,
    value.target,
    ...(value.receipt ? [value.receipt.before, value.receipt.target] : []),
  ]) {
    verifiedBytes(entry, 'Consumer configuration operation bytes differ from digest');
  }
}

/** Validate the complete frozen record and each retained byte string. */
export function validateConsumerConfigurationOperation(value: unknown): ConsumerConfigurationOperation {
  if (retiredConfigurationJournalSchema.safeParse(value).success) throw new Error(retiredConfigurationJournalRefusal);

  if (!validate(value)) throw new Error('Invalid consumer configuration operation');
  consumerConfigurationProjectMappings(value.request);

  validateOperationBytes(value);

  if (
    value.request.projectRoot !== value.root ||
    deriveWorkspaceId(value.request.repository, value.root) !== value.workspace_id
  )
    throw new Error('Consumer configuration operation identity differs');

  if (value.relocation) validateFrozenRelocation({ ...value, relocation: value.relocation });
  else if ((value.request.projectMoves ?? []).length) throw new Error('Missing relocation inventory');

  return value;
}

export const sha = (bytes: string | Uint8Array) => sha256Hex(bytes);

export const decoded = (entry: Bytes): Buffer => Buffer.from(entry.base64, 'base64');

type RelocationValidationInput = Pick<
  ConsumerConfigurationOperation,
  'request' | 'before' | 'target' | 'root_identity'
> & { readonly relocation: FrozenRelocation };

type InventoryItem = FrozenRelocation['inventory'][number];

function validateMovePolicy(record: RelocationValidationInput) {
  const journal = record.relocation;
  const checkBytes = (entry: Bytes) => verifiedBytes(entry, 'Relocation bytes differ from digest');
  const beforePolicy = checkBytes(journal.policy.before);
  const targetPolicy = checkBytes(journal.policy.target);

  if (!beforePolicy.equals(decoded(record.before[3]!))) throw new Error('Relocation policy before differs');
  const beforeConfig = parseRuntimeConfigYaml(decoder.decode(decoded(record.before[2]!)));
  const afterConfig = parseRuntimeConfigYaml(decoder.decode(decoded(record.target)));
  const desired = projectMappings(consumerConfigurationProjectMappings(record.request));

  const moves = parseConsumerProjectMoves(
    record.request.projectMoves,
    new Map(beforeConfig.projects.map((project) => [project.project_id, project.project_root])),
    desired,
  );

  if (
    !moves.length ||
    JSON.stringify(moves) !== JSON.stringify(journal.inventory.map((item) => item.move)) ||
    moves.some(
      (move) => afterConfig.projects.find((project) => project.project_id === move.id)?.project_root !== move.newRoot,
    ) ||
    !Buffer.from(rebaseDocumentationPolicy(decoder.decode(beforePolicy), moves)).equals(targetPolicy)
  )
    throw new Error('Relocation request or policy differs');
}

function positiveDecimal(value: unknown): value is string {
  return isStringValue(value) && /^[1-9][0-9]*$/.test(value);
}

function frozenDevice(identity: string, directory: boolean): string {
  const id: unknown = JSON.parse(identity);

  if (!isRecord(id) || !positiveDecimal(id.birthtime_ns) || !positiveDecimal(id.dev) || !positiveDecimal(id.ino))
    throw new Error('Invalid relocation identity');

  const fields = { birthtime_ns: id.birthtime_ns, dev: id.dev, ino: id.ino };

  if (directory && !positiveDecimal(id.mode)) throw new Error('Invalid relocation identity');
  const canonical = directory ? { ...fields, mode: id.mode } : fields;

  if (identity !== JSON.stringify(canonical)) throw new Error('Invalid relocation identity');

  return id.dev;
}

function sourceDirectories(item: InventoryItem, rootDevice: string, paths: Set<string>) {
  const children = new Map<string, string[]>();

  for (const dir of item.directories) {
    if (
      (dir.path !== item.move.oldRoot && !dir.path.startsWith(item.move.oldRoot + '/')) ||
      frozenDevice(dir.identity, true) !== rootDevice ||
      paths.has(dir.path.toLowerCase()) ||
      dir.entries.some((name) => !isRelocationEntryName(name)) ||
      new Set(dir.entries.map((name) => name.toLowerCase())).size !== dir.entries.length ||
      JSON.stringify([...dir.entries].sort()) !== JSON.stringify(dir.entries)
    )
      throw new Error('Invalid relocation directory');
    paths.add(dir.path.toLowerCase());
    children.set(dir.path, []);
  }

  if (!children.has(item.move.oldRoot)) throw new Error('Missing relocation source directory');

  return children;
}

function targetDirectories(item: InventoryItem, rootDevice: string, children: ReadonlyMap<string, string[]>) {
  const targetDirs = new Set<string>([item.move.newRoot.toLowerCase()]);

  for (const dir of item.targetDirectories ?? []) {
    const source = item.move.oldRoot + dir.path.slice(item.move.newRoot.length);

    if (
      !dir.path.startsWith(item.move.newRoot + '/') ||
      !children.has(source) ||
      targetDirs.has(dir.path.toLowerCase()) ||
      frozenDevice(dir.identity, true) !== rootDevice
    )
      throw new Error('Invalid relocation target directory');
    targetDirs.add(dir.path.toLowerCase());
  }

  for (const dir of item.targetDirectories ?? [])
    if (!targetDirs.has(dir.path.slice(0, dir.path.lastIndexOf('/')).toLowerCase()))
      throw new Error('Missing relocation target parent');

  return targetDirs;
}

function checkPendingDirectory(
  item: InventoryItem,
  children: ReadonlyMap<string, string[]>,
  targetDirs: ReadonlySet<string>,
) {
  if (item.pendingDirectory) {
    const pendingDir = item.pendingDirectory;
    const source = item.move.oldRoot + pendingDir.slice(item.move.newRoot.length);

    if (
      !pendingDir.startsWith(item.move.newRoot + '/') ||
      !children.has(source) ||
      targetDirs.has(pendingDir.toLowerCase()) ||
      !targetDirs.has(pendingDir.slice(0, pendingDir.lastIndexOf('/')).toLowerCase())
    )
      throw new Error('Invalid pending relocation directory');
  }
}

function checkFiles(item: InventoryItem, rootDevice: string, paths: Set<string>) {
  let total = 0;

  for (const file of item.files) {
    total += file.size;

    if (
      !file.source.startsWith(item.move.oldRoot + '/') ||
      file.destination !== item.move.newRoot + file.source.slice(item.move.oldRoot.length) ||
      frozenDevice(file.identity, false) !== rootDevice ||
      paths.has(file.source.toLowerCase())
    )
      throw new Error('Invalid relocation file');
    paths.add(file.source.toLowerCase());
  }

  if (total > 32 * 1024 * 1024) throw new Error('Relocation inventory exceeds limit');
}

function checkListing(item: InventoryItem, children: ReadonlyMap<string, string[]>) {
  for (const name of [...item.directories.map((dir) => dir.path), ...item.files.map((file) => file.source)]) {
    if (name === item.move.oldRoot) continue;
    const slash = name.lastIndexOf('/');
    const parent = name.slice(0, slash);
    const leaf = name.slice(slash + 1);

    if (!isRelocationEntryName(leaf) || !children.has(parent)) throw new Error('Invalid relocation tree');
    children.get(parent)!.push(leaf);
  }

  for (const dir of item.directories)
    if (JSON.stringify(children.get(dir.path)!.sort()) !== JSON.stringify(dir.entries))
      throw new Error('Relocation listing differs');
}

function validateInventory(item: InventoryItem, rootIdentity: string) {
  if (item.rootIdentity !== rootIdentity) throw new Error('Invalid relocation inventory');
  const destinationDevice = frozenDevice(item.destinationIdentity, true);
  const rootDevice = frozenDevice(item.rootIdentity, true);

  if (destinationDevice !== rootDevice || item.directories.length + item.files.length > 10000)
    throw new Error('Invalid relocation inventory');
  const paths = new Set<string>();
  const children = sourceDirectories(item, rootDevice, paths);
  const targets = targetDirectories(item, rootDevice, children);
  checkPendingDirectory(item, children, targets);
  checkFiles(item, rootDevice, paths);
  checkListing(item, children);
}

export function validateFrozenRelocation(record: RelocationValidationInput): void {
  const journal = record.relocation;

  if (!validateRelocation(journal)) throw new Error('Invalid relocation schema');

  validateMovePolicy(record);

  for (const item of journal.inventory) validateInventory(item, record.root_identity);

  if (journal.inventory.filter((item) => item.pendingDirectory).length > 1)
    throw new Error('Multiple relocation directories are pending');

  if (
    journal.policy.state !== 'not-started' &&
    journal.inventory.some((item) => item.pendingDirectory || item.files.some((file) => file.state !== 'completed'))
  )
    throw new Error('Relocation policy precedes file completion');
}

export const productRequestSchema = z.strictObject({
  schema: z.literal('ConsumerConfigurationRequest/v2'),
  version: z.literal(2),
  projectRoot: z.string().min(1),
  repository: z.string().min(1),
  productModel: productModelSchema,
  legacyProjectIdMap: z
    .record(z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/), z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/))
    .optional(),
  teamProjectGrants: z.array(z.string()).optional(),
  projectMoves: z.array(z.string()).optional(),
});

/** Derive the existing context owner's mappings from the single admitted model. */
export function consumerConfigurationProjectMappings(
  request: VersionedConsumerConfigurationRequest,
): readonly string[] {
  if (request.schema === 'ConsumerConfigurationRequest/v2') {
    const checked = productRequestSchema.parse(request);

    if (checked.repository !== checked.productModel.repository.repository_id)
      throw new Error('Product model repository differs from request');

    return checked.productModel.projects.map((project) => `${project.project_id}=${project.project_root}`);
  }

  if (request.schema !== undefined || 'productModel' in request || 'legacyProjectIdMap' in request)
    throw new Error('Invalid consumer configuration request version');

  return request.projectMappings;
}
