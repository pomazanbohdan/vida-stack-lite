import { expect } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { mutationToolInputs } from '../../tooling/mutation-evidence.js';
import { expectRejection } from './expect-rejection.ts';
import {
  coverageToolInputs,
  type CoverageInputs,
  qualityFingerprint,
  qualityInputProjections,
} from '../../tooling/bun-coverage-evidence.ts';

const temporaryRoots = new Set<string>();

export function temporaryRoot(): string {
  const base = mkdtempSync(path.join(os.tmpdir(), 'quality-input-projections-'));
  temporaryRoots.add(base);

  return base;
}

export function fixtureRoot(repositoryLayout = false): string {
  const base = temporaryRoot();
  const root = repositoryLayout ? path.join(base, 'packages/agent') : base;

  const directories = new Set<string>();

  const write = (relative: string, contents = 'fixture\n'): void => {
    const file = path.join(root, relative);
    const directory = path.dirname(file);

    if (!directories.has(directory)) {
      mkdirSync(directory, { recursive: true });
      directories.add(directory);
    }

    writeFileSync(file, contents);
  };

  write('package.json', JSON.stringify({ files: ['src/**', 'bin/**'], scripts: {} }));

  for (const source of [
    'src/host-state.ts',
    'src/lifecycle/lifecycle-state.ts',
    'src/orchestration/persistent-session-handoff.ts',
    'src/orchestration/session-handoff.ts',
    'src/runtime-kernel.ts',
  ])
    write(source, 'export const fixture = true;\n');
  write('bin/cli-metadata.ts', 'export const fixture = true;\n');
  write('tests/fixture.test.mjs', "test('inert fixture', () => {});\n");

  for (const file of new Set([...coverageToolInputs, ...mutationToolInputs, 'tooling/quality-final.ts']))
    if (file !== 'package.json') write(file);
  write('schemas/fixture.schema.json', '{}\n');
  write('templates/fixture.template.yaml', 'fixture: true\n');
  write('instructions/fixture.md', 'fixture\n');

  return root;
}

export function cleanup() {
  for (const root of temporaryRoots) rmSync(root, { recursive: true, force: true });
  temporaryRoots.clear();
}

export async function expectRejected<T>(action: () => Promise<T>, expected: RegExp): Promise<void> {
  await expectRejection(Promise.resolve().then(action), expected);
}

export const projectionNames = ['coverage', 'mutation', 'guard'] as const;

export function defaultProjections(root: string) {
  return qualityInputProjections(root, { coverage: [], mutation: [], guard: [] });
}

export function focused(contour: string, testFile = 'tests/fixture.test.mjs', source = 'src/host-state.ts') {
  return { mode: 'focused-diagnostic' as const, contour, sources: [source], tests: [testFile] };
}

export function expectFocusedSelection(before: CoverageInputs, selection: ReturnType<typeof focused>) {
  expect(before.sources.map(({ path: file }) => file)).toEqual(selection.sources);
  expect(before.tests).toEqual(selection.tests);
}

export function expectToolDrift(before: CoverageInputs, after: CoverageInputs) {
  expect(after.source_fingerprint).toBe(before.source_fingerprint);
  expect(after.test_fingerprint).toBe(before.test_fingerprint);
  expect(after.tool_fingerprint).not.toBe(before.tool_fingerprint);
}

export function expectQualityDrift(before: CoverageInputs, after: CoverageInputs) {
  expectToolDrift(before, after);
  expect(qualityFingerprint(after)).not.toBe(qualityFingerprint(before));
}

export function hashBytes(bytes: string | Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex');
}

export const contextFiles = [
  'agent-runtime.config.v1.yaml',
  'AGENTS.md',
  'AGENT.sidecar.md',
  'docs/agent-instructions/documentation-policy.v1.json',
];

export function paths(rows: readonly { path: string }[]) {
  return rows.map((row) => row.path);
}

export function packageFixture(repository = false) {
  const root = fixtureRoot(repository);

  return { root, write: (file: string, data: string | Buffer) => writeFileSync(path.join(root, file), data) };
}

export async function retainOnFailure(root: string, reason: string, run: () => Promise<void>) {
  try {
    await run();
  } catch (error) {
    temporaryRoots.delete(root);
    console.error(`Retained failed ${reason}: ${root}`);
    throw error;
  }
}
