import { test, describe } from 'bun:test';
import * as pinned from './helpers/project-upgrade-existing-storage-pinned.ts';
import * as catalog from './helpers/project-upgrade-existing-storage-catalog.ts';
import * as handles from './helpers/project-upgrade-existing-storage-handles.ts';
import * as wal from './helpers/project-upgrade-existing-storage-wal.ts';
import * as rows from './helpers/project-upgrade-existing-storage-rows.ts';
import * as schema from './helpers/project-upgrade-existing-storage-schema.ts';
import * as mastra from './helpers/project-upgrade-existing-storage-mastra.ts';
import * as size from './helpers/project-upgrade-existing-storage-size.ts';
import * as limits from './helpers/project-upgrade-existing-storage-limits.ts';

type StorageCase = readonly [string, () => Promise<void>];

test.each(['inventory', 'Host clone'] as const)(
  'rejects and closes a real transaction opened after the owned %s client settles',
  pinned.transactions,
);

test.each(['inventory', 'Host clone'] as const)(
  'force-closes the owned %s cursor when SDK close fails before native close',
  pinned.closeFailures,
);

test.each([
  ['inventory / clean teardown', 'inventory', true, false, false],
  ['inventory / cleanup failures', 'inventory', true, true, true],
  ['Host clone / clean teardown', 'Host clone', true, false, false],
  ['Host clone / cleanup failures', 'Host clone', true, true, true],
  ['inventory / store close only', 'inventory', false, true, false],
  ['inventory / database close only', 'inventory', false, false, true],
  ['inventory / both closes only', 'inventory', false, true, true],
  ['Host clone / store close only', 'Host clone', false, true, false],
  ['Host clone / database close only', 'Host clone', false, false, true],
  ['Host clone / both closes only', 'Host clone', false, true, true],
] as const)('%s retains body and close errors', pinned.phaseFailures);

test.each([
  ['inventory', 1],
  ['Host clone', 2],
] as const)('closes the owned %s database when memory-client setup fails', pinned.setupFailures);

test.each([
  ['body and close failures', true, true, 'native', 'undefined'],
  ['close failure only', false, true, 'native', 'undefined'],
  ['body failure only', true, false, 'native', 'undefined'],
  ['body Error and close failures', true, true, 'native', 'error'],
  ['body Error only', true, false, 'native', 'error'],
  ['empty inventory bound denial', false, false, 'empty', 'undefined'],
  ['inventory at its exact bound', false, false, 'exact-bound', 'undefined'],
  ['inventory above its exact bound', false, false, 'over-bound', 'undefined'],
] as const)('retains pinned catalog causes for %s', catalog.catalogFailures);

for (const [name, run] of [
  ['rejects an extra table on the observed Host clone before importing rows', catalog.extraTable],
  [
    'reports an outer close acknowledgement error after a successful merge and attempts every close',
    catalog.outerClose,
  ],
  ['rejects an unsupported image binding before opening either SQLite image', catalog.unsupportedBinding],
  ['preserves strict named bindings and exact integer reads on every prepared SQLite handle', handles.strictBindings],
  ['imports an owned Mastra sqlite_sequence row from the serialized Mastra image', handles.ownedSequence],
  ...[false, true].map<StorageCase>((cleanupFails) => [
    `existing merge closes the first image on second-open failure, cleanup failure=${cleanupFails}`,
    () => handles.secondOpen(cleanupFails),
  ]),
  ['existing merge preserves a thrown undefined inspection cause while closing both images', handles.undefinedCause],
] as const)
  test(name, run);

describe('existing storage image preparation', () => {
  for (const [name, run] of [
    ...(
      [
        ['Host', 3, 3],
        ['Mastra', 3, 3],
        ['Host', 2, 3],
        ['Mastra', 2, 3],
      ] as const
    ).map<StorageCase>(([label, writeVersion, readVersion]) => [
      `rejects malformed SQLite journal versions ${label} ${writeVersion}/${readVersion} without rewriting either source image`,
      () => wal.malformedJournal(label, writeVersion, readVersion),
    ]),
    ...(
      [
        ['Host', 'source_host_digest'],
        ['Mastra', 'source_mastra_digest'],
      ] as const
    ).map<StorageCase>(([label, field]) => [
      `rejects a ${label} source binding mismatch before opening either SQLite image`,
      () => wal.bindingMismatch(label, field),
    ]),
    [
      'preserves source rows including duplicate values, exact BLOBs, large integers, and AUTOINCREMENT sequence',
      rows.preserveRows,
    ],
    ['distinguishes Host row digests when only a large integer value changes', rows.largeIntegers],
    ['preserves the same Host logical rows across different physical insertion orders', rows.insertionOrder],
    ['preserves Host tables whose names start with sqlite plus a non-underscore character', rows.sqlitePrefix],
    ...(['UTF-8', 'UTF-16le', 'UTF-16be'] as const).map<StorageCase>((encoding) => [
      `preserves native ${encoding} Host schema ordering and Unicode table rows`,
      () => rows.supportedEncoding(encoding),
    ]),
    ['rejects unsupported native schema encoding without changing either input image', rows.unsupportedEncoding],
  ] as const)
    test(name, run);
  test.each([
    [
      'a missing input integrity row',
      'PRAGMA integrity_check',
      'get',
      null,
      1,
      'Existing storage merge: an input image fails integrity_check',
      false,
    ],
    [
      'a missing service custody count row',
      'SELECT COUNT(*) AS count FROM agent_host_service_operation_custody',
      'get',
      null,
      2,
      'Existing storage merge: new service custody table contains operational rows',
      true,
    ],
    [
      'a missing Host table count row',
      'SELECT COUNT(*) AS count FROM "agent_host_state"',
      'get',
      null,
      1,
      'Existing storage merge: table count unavailable: agent_host_state',
      false,
    ],
    [
      'an empty Host table_xinfo result',
      'PRAGMA table_xinfo("agent_host_state")',
      'all',
      [],
      1,
      'Existing storage merge: table has no columns: agent_host_state',
      false,
    ],
    [
      'an empty Mastra insertable table_xinfo result',
      'PRAGMA table_xinfo("mastra_threads")',
      'all',
      [],
      2,
      'Existing storage merge: table has no insertable columns: mastra_threads',
      false,
    ],
    [
      'a missing target encoding row',
      'PRAGMA encoding',
      'get',
      null,
      1,
      'Existing storage merge: SQLite schema encoding is unsupported',
      false,
    ],
  ] as const)(
    'fails closed and closes owned databases for %s without changing either input image',
    schema.missingInputs,
  );

  for (const [name, run] of [
    ['ignores dependency-injected hidden table_xinfo columns in Host digest and Mastra import', schema.hiddenColumns],
    ['accepts a healthy Host schema above sixteen objects within the supported bounds', schema.healthySchema],
    ['accepts exactly 1024 input schema objects and preserves the added views', schema.exactBound],
    ...(['unplanned_mastra_fixture', 'sqliteXledger', 'SQLiteXarchive'] as const).map<StorageCase>((tableName) => [
      `rejects a valid Mastra image containing unplanned table ${tableName} without changing its source bytes`,
      () => mastra.unknownTable(tableName),
    ]),
    [
      'rejects a valid but empty Mastra database image before comparing it with the pinned inventory',
      mastra.emptyImage,
    ],
  ] as const)
    test(name, run);
  test.each([
    [
      'extra target table',
      'CREATE TABLE unexpected_private_target_fixture(id INTEGER PRIMARY KEY)',
      "SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name='unexpected_private_target_fixture'",
      1n,
      /Host schema changed during merge/u,
    ],
    [
      'missing custody table',
      'DROP TABLE agent_host_service_operation_custody',
      "SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name='agent_host_service_operation_custody'",
      0n,
      /Service operation custody: owned service table is absent or differs/u,
    ],
    [
      'changed ID sequence',
      "UPDATE sqlite_sequence SET seq=seq+1 WHERE name='merge_sequence_fixture'",
      "SELECT seq AS count FROM sqlite_sequence WHERE name='merge_sequence_fixture'",
      9007199254740994n,
      /Host and Mastra ID sequences changed during merge/u,
    ],
  ] as const)('rejects %s on the owned private target after the cloned-schema check', mastra.targetMutation);
  test.each([
    ['Host', /Host logical rows changed during merge/u],
    ['Mastra', /Mastra logical rows differ after import/u],
    ['new service custody', /new service custody table contains operational rows/u],
  ] as const)(
    'rejects %s state changed or seeded in the private target before returning the unified image',
    mastra.privateState,
  );
  test.each([
    ['body and finalize failures', true, true, 'undefined'],
    ['finalize failure only', false, true, 'undefined'],
    ['body failure only', true, false, 'undefined'],
    ['body Error and finalize failures', true, true, 'error'],
    ['body Error only', true, false, 'error'],
  ] as const)('retains Mastra import causes for %s', mastra.importCauses);

  for (const [name, run] of [
    ['normalizes a WAL Host image copy while binding unchanged raw bytes', wal.walHost],
    ['normalizes a WAL Mastra image copy while binding unchanged raw bytes', wal.walMastra],
    ['normalizes both WAL image copies while binding unchanged raw bytes', wal.bothWal],
    ...(['Host', 'Mastra'] as const).map<StorageCase>((label) => [
      `accepts a readable ${label} 2/1 header without changing either input image`,
      () => wal.readableHeader(label),
    ]),
    ...(
      [
        ['fractional REAL', 1.5],
        ['unsafe Number integer', 9007199254740992],
        ['text value', '9007199254740993'],
      ] as const
    ).map<StorageCase>(([_label, sequenceValue]) => [
      `rejects a ${_label} sqlite_sequence value through the public image preparation API`,
      () => wal.invalidSequence(sequenceValue),
    ]),
    ['rejects a Host table name colliding with the initialized pinned Mastra schema', size.nameCollision],
    ['rejects a Host schema using the reserved migration sentinel name', size.sentinel],
    ['accepts a real 4 MiB Host image and reuses its free pages for the merge', size.inputAtLimit],
    [
      'rejects a correctly hashed source image larger than the 4 MiB input bound before SQLite deserialization',
      size.oversized,
    ],
    ...(['Host', 'Mastra'] as const).map<StorageCase>((label) => [
      `rejects a correctly described empty ${label} image before deserializing that image`,
      () => size.invalidHeader(label),
    ]),
    ...(
      [
        ['Host', 'digest', 0],
        ['Mastra', 'digest', 1],
        ['Host', 'size', 0],
        ['Mastra', 'size', 1],
      ] as const
    ).map<StorageCase>(([label, mismatch, expectedOpens]) => [
      `rejects an image with stale ${label} ${mismatch} metadata before deserializing it`,
      () => size.staleMetadata(label, mismatch, expectedOpens),
    ]),
    ...(['Host', 'Mastra'] as const).map<StorageCase>((label) => [
      `rejects a mixed rollback/WAL ${label} header without repairing raw bytes`,
      () => size.mixedHeader(label),
    ]),
    [
      'rejects a Host schema exceeding the 1024-object inventory bound within the image byte limit',
      size.tooManyObjects,
    ],
  ] as const)
    test(name, run);
  test.each([
    ['1024', 1024],
    ['1025', 1025],
  ] as const)('checks the exact Mastra schema bound at %s objects and preserves its source bytes', size.mastraLimit);

  for (const [name, run] of [
    [
      'rejects a merged serialized image above 4 MiB when both source images are below the input bound',
      size.outputOverflow,
    ],
    ['rejects 100001 rows in one table at the per-table count guard', limits.tooManyRows],
    [
      'accepts exactly 100000 rows at the per-table guard before enforcing the combined row bound',
      limits.exactTableCount,
    ],
    [
      'rejects a combined Host and Mastra row count above 100000 with each Host table within its individual bound',
      limits.combinedLimit,
    ],
    ['accepts exactly 100000 Host and Mastra rows and preserves the boundary rows', limits.exactRowCount],
    [
      'rejects an input with a foreign-key violation even when SQLite integrity_check accepts its pages',
      limits.foreignKey,
    ],
    ['rejects a Host CHECK constraint violation reported by SQLite integrity_check', limits.checkConstraint],
    ['rejects an unowned sqlite_sequence row alongside the owned Host rows', limits.unownedSequence],
    ['checks the final target integrity after earlier merge checks', limits.targetIntegrity],
    [
      'retains the outer merge-and-close diagnostic when a body failure and target close failure coincide',
      limits.mergeAndClose,
    ],
    ['validates serialized unified image shape, canonical base64, size, and byte digest', limits.serializedContract],
  ] as const)
    test(name, run);
});
