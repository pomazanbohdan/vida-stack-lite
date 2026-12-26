import { expect, test } from 'bun:test';
import {
  readProjectInitializationReceipt,
  validateProjectInitializationReceipt,
} from '../src/config/project-initialization-record.js';
import type { ProjectInitializationReceipt } from '../src/config/project-initialization-record.js';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.js';
import {
  PROJECT_CONFIGURATION_PATHS,
  PROJECT_INITIALIZATION_PATH,
  PROJECT_WORKSPACE_DATABASE_PATH,
} from '../src/config/project-paths.js';

const digest = (value: string): string => value.repeat(64);

type PreparedArtifact = ProjectInitializationReceipt['prepared_artifacts'][number];

type ReceiptFixture = Omit<ProjectInitializationReceipt, 'prepared_artifacts'> & {
  prepared_artifacts: [PreparedArtifact, PreparedArtifact, ...PreparedArtifact[]];
};

function preparedArtifact(index: number): PreparedArtifact {
  return {
    path: `runtime/artifact-${index}.json`,
    sha256: digest('1'),
  };
}

function validReceipt(): ReceiptFixture {
  return {
    schema: 'RuntimeInitialization/v2',
    version: 2,
    provenance: 'project-upgrade',
    repository_id: 'vida-repository',
    project_ids: ['alpha', 'beta'],
    workspace_id: digest('a'),
    workspace_binding_status: 'bound',
    bundle: 'vida-agent@1.2.3',
    bundle_digest: digest('b'),
    config_digest: digest('c'),
    input_digest: digest('d'),
    current_config_digest: digest('e'),
    current_input_digest: digest('f'),
    configuration_rebind_id: null,
    operation_id: 'upgrade-1',
    database_path: PROJECT_WORKSPACE_DATABASE_PATH,
    configuration_inputs: {
      project: PROJECT_CONFIGURATION_PATHS.project,
      agents: PROJECT_CONFIGURATION_PATHS.agents,
      flows: PROJECT_CONFIGURATION_PATHS.flows,
    },
    prepared_artifacts: [
      preparedArtifact(0),
      preparedArtifact(1),
      ...Array.from({ length: 6 }, (_, index) => preparedArtifact(index + 2)),
    ],
    created_at: '2026-10-10T00:00:00.000Z',
  };
}

test('validates a complete sorted receipt and freezes an owned snapshot', () => {
  const input = validReceipt();
  const result = validateProjectInitializationReceipt(input);

  expect(result.project_ids).toEqual(['alpha', 'beta']);
  expect(Object.isFrozen(result)).toBe(true);
  expect(Object.isFrozen(result.project_ids)).toBe(true);
  expect(Object.isFrozen(result.configuration_inputs)).toBe(true);
  expect(Object.isFrozen(result.prepared_artifacts)).toBe(true);
  expect(Object.isFrozen(result.prepared_artifacts[0])).toBe(true);
  input.project_ids = ['caller-mutated'];
  expect(result.project_ids).toEqual(['alpha', 'beta']);
  expect(Reflect.set(result.project_ids, 2, 'gamma')).toBe(false);
});

test('rejects schema drift, malformed digests, unsorted or duplicate identities, and duplicate artifact paths', () => {
  const receipt = validReceipt();

  const invalidFields: readonly (readonly [string, unknown])[] = [
    ['schema', 'RuntimeInitialization/v1'],
    ['version', 1],
    ['provenance', 'init'],
    ['workspace_id', 'A'.repeat(64)],
    ['bundle_digest', 'g'.repeat(64)],
    ['database_path', '../workspace.db'],
    ['unexpected', true],
  ];

  for (const [key, value] of invalidFields)
    expect(() => validateProjectInitializationReceipt({ ...receipt, [key]: value }), key).toThrow();

  for (const project_ids of [
    ['beta', 'alpha'],
    ['alpha', 'alpha'],
  ]) {
    expect(() => validateProjectInitializationReceipt({ ...receipt, project_ids })).toThrow('sorted and unique');
  }

  const duplicate = validReceipt();
  duplicate.prepared_artifacts[1].path = duplicate.prepared_artifacts[0].path;
  expect(() => validateProjectInitializationReceipt(duplicate)).toThrow('artifact identities must be unique');

  const unsafeArtifactPaths = [
    '../outside.json',
    '/absolute.json',
    'a//b.json',
    'a/./b.json',
    'a/../b.json',
    'a\\b.json',
  ];

  for (const artifactPath of unsafeArtifactPaths) {
    const value = validReceipt();
    value.prepared_artifacts[0].path = artifactPath;
    expect(() => validateProjectInitializationReceipt(value), artifactPath).toThrow();
  }

  expect(() => validateProjectInitializationReceipt(null)).toThrow();
  expect(() => validateProjectInitializationReceipt({ ...receipt, project_ids: [] })).toThrow();

  for (const length of [0, 7])
    expect(() =>
      validateProjectInitializationReceipt({
        ...receipt,
        prepared_artifacts: receipt.prepared_artifacts.slice(0, length),
      }),
    ).toThrow();
});

test('reads only the canonical receipt, validates fatal UTF-8 and preserves the exact source bytes', () => {
  const access = requireSafeRepositoryAccess(process.cwd());

  const read = (bytes: Buffer) =>
    readProjectInitializationReceipt({
      ...access,
      readBytes(target, label) {
        expect(target).toBe(PROJECT_INITIALIZATION_PATH);
        expect(label).toBe('project initialization receipt');

        return bytes;
      },
    });

  const original = JSON.stringify(validReceipt());
  const serialized = Buffer.from(original);
  const result = read(serialized);
  expect(result.bytes).toBe(serialized);
  expect(result.bytes).toEqual(Buffer.from(original));
  expect(result.receipt.operation_id).toBe('upgrade-1');
  expect(() => read(Buffer.from('{'))).toThrow(SyntaxError);
  const malformed = Buffer.from(original);
  const offset = malformed.indexOf('vida-agent@');
  expect(offset).toBeGreaterThan(0);
  malformed[offset] = 0xff;
  expect(() => read(malformed)).toThrow(TypeError);
});
