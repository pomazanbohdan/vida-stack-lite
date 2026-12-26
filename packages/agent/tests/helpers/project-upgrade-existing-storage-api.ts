import { expectAsyncReturned, expectRejection } from './expect-rejection.ts';
import { Database } from 'bun:sqlite';
import { createRequire } from 'node:module';
import { expect } from 'bun:test';
import { z } from 'zod';
import {
  type ClosedDatabaseImage,
  type ExistingMergeBinding,
  type UnifiedDatabaseImage,
} from '../../src/config/project-upgrade-existing-storage.js';
import { makeMastra, binding } from './project-upgrade-existing-storage-images.ts';

const requireStorageImage = createRequire(import.meta.url);
const imageHash = z.string().regex(/^[a-f0-9]{64}$/u);

const existingMergeBindingSchema = z.strictObject({
  schema: z.literal('VidaExistingStorageMerge/v1'),
  operation_id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,79}$/u),
  workspace_id: imageHash,
  plan_digest: imageHash,
  held_fence_token_digest: imageHash,
  source_host_digest: imageHash,
  source_mastra_digest: imageHash,
}) satisfies z.ZodType<ExistingMergeBinding>;

const unifiedDatabaseImageContract = z.strictObject({
  schema: z.literal('VidaUnifiedWorkspaceImage/v1'),
  binding: existingMergeBindingSchema,
  size: z
    .number()
    .int()
    .positive()
    .max(4 * 1024 * 1024),
  sha256: imageHash,
  bytes_base64: z
    .string()
    .min(1)
    .max(6 * 1024 * 1024),
  schema_digest: imageHash,
  host_rows_digest: imageHash,
  mastra_rows_digest: imageHash,
}) satisfies z.ZodType<UnifiedDatabaseImage>;

const preparedDatabaseImageSchema = z.custom<z.output<typeof unifiedDatabaseImageContract>>(
  (value) => unifiedDatabaseImageContract.safeParse(value).success,
);

const freshStorageImageSchema = z.object({
  prepareUnifiedExistingStorageImage: z.function({
    input: z.tuple([z.unknown(), z.unknown(), z.unknown()]),
    output: z.promise(z.unknown()),
  }),
  validateUnifiedDatabaseImage: z.function({
    input: z.tuple([z.unknown()]),
    output: z.unknown(),
  }),
});

type FreshStoragePreparation = z.infer<typeof freshStorageImageSchema>['prepareUnifiedExistingStorageImage'];

export function loadFreshStorageImage(): z.infer<typeof freshStorageImageSchema> {
  const file = requireStorageImage.resolve('../../src/config/project-upgrade-existing-storage.ts');
  delete requireStorageImage.cache[file];
  const loadedModule: unknown = requireStorageImage(file);

  return freshStorageImageSchema.parse(loadedModule);
}

export type PrepareUnifiedExistingStorageImage =
  typeof import('../../src/config/project-upgrade-existing-storage.ts').prepareUnifiedExistingStorageImage;

export function prepareUnifiedExistingStorageImage(
  ...args: Parameters<PrepareUnifiedExistingStorageImage>
): ReturnType<FreshStoragePreparation> {
  return loadFreshStorageImage().prepareUnifiedExistingStorageImage(...args);
}

export async function expectPreparedImage(
  operation: () => ReturnType<FreshStoragePreparation>,
): ReturnType<PrepareUnifiedExistingStorageImage> {
  const image = preparedDatabaseImageSchema.parse(await expectAsyncReturned(operation));
  expect(image.schema).toBe('VidaUnifiedWorkspaceImage/v1');
  expect(Number.isSafeInteger(image.size)).toBe(true);

  return image;
}

export function prepare(host: ClosedDatabaseImage, mastra: ClosedDatabaseImage) {
  return prepareUnifiedExistingStorageImage(host, mastra, binding(host, mastra));
}

export function preserveMergeFixture(merged: Database): void {
  const rows = merged
    .query<{ group_id: string; ordinal: number | bigint; body: Uint8Array }, []>(
      'SELECT group_id,ordinal,body FROM merge_sequence_fixture ORDER BY id',
    )
    .all();

  expect(
    rows.map((row) => ({
      group_id: row.group_id,
      ordinal: row.ordinal,
      body_base64: Buffer.from(row.body).toString('base64'),
    })),
  ).toEqual([
    { group_id: 'same-group', ordinal: 9007199254740993n, body_base64: 'AAF/gP8=' },
    { group_id: 'same-group', ordinal: 9007199254740993n, body_base64: 'AAF/gP8=' },
  ]);
  expect(
    merged
      .query<{ seq: number | bigint }, []>("SELECT seq FROM sqlite_sequence WHERE name='merge_sequence_fixture'")
      .get()?.seq,
  ).toBe(9007199254740993n);
  expect(
    merged
      .query<{ seq: number | bigint }, []>(
        "SELECT seq FROM sqlite_sequence WHERE name='merge_sequence_secondary_fixture'",
      )
      .get()?.seq,
  ).toBe(41n);
  expect(merged.query<{ label: string }, []>('SELECT label FROM merge_sequence_secondary_fixture').get()?.label).toBe(
    'secondary-sequence',
  );

  const thread = merged
    .query<{ id: string; title: string; resourceId: string }, [string]>(
      'SELECT id,title,"resourceId" FROM mastra_threads WHERE id=?',
    )
    .get('merge-thread-1');

  expect(thread).toEqual({
    id: 'merge-thread-1',
    title: 'merge preservation fixture',
    resourceId: 'merge-resource-1',
  });
}

export function prepared(host: ClosedDatabaseImage, mastra: ClosedDatabaseImage, expected = binding(host, mastra)) {
  return expectPreparedImage(() => prepareUnifiedExistingStorageImage(host, mastra, expected));
}

export async function rejectHost(host: ClosedDatabaseImage, diagnostic: RegExp) {
  await expectRejection(prepare(host, await makeMastra()), diagnostic);
}
