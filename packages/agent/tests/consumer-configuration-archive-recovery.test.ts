import { expect, spyOn, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as initializationCore from '../bin/init-core.ts';
import { writeControlledRuntimeInitializationReceipt } from './helpers/controlled-runtime-initialization-fixture.ts';
import { writeLegacyConfigurationFixture } from './helpers/legacy-configuration-fixture.ts';
import { captureConsumerConfiguration } from '../bin/init-configuration.ts';
import { applyConsumerConfiguration, resumeConsumerConfiguration } from '../bin/consumer-configuration-operation.ts';
import { fixtureCaseTimeout } from '../tooling/admission-gate-fixture.js';
import { validateConsumerConfigurationOperation } from '../bin/consumer-configuration-validation.ts';

const scenarioTimeoutMs = fixtureCaseTimeout(30000, 60000);

async function scenario(move: boolean): Promise<void> {
  const deadline = performance.now() + scenarioTimeoutMs;
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'vida-config-archive-')));
  let succeeded = false;

  try {
    await mkdir(path.join(root, 'old/nested'), { recursive: true });
    await mkdir(path.join(root, 'new'));
    const initial = { projectRoot: root, repository: 'example', projectMappings: ['alpha=old'] };
    const { config: initializedConfig } = writeLegacyConfigurationFixture(initial);
    writeControlledRuntimeInitializationReceipt(root, initializedConfig);
    await writeFile(path.join(root, 'old/nested/a.txt'), 'sentinel');

    const request = move
      ? { ...initial, projectMappings: ['alpha=new'], projectMoves: ['alpha=old:new'] }
      : { ...initial, projectMappings: ['alpha=old', 'beta=new'] };

    const plan = captureConsumerConfiguration(request).plan;
    const first = await applyConsumerConfiguration(request, plan.binding, plan.operation_id);
    const archivePath = path.join(root, `.agent/consumer-configuration-operation.${plan.operation_id}.v2.json`);
    const slot = path.join(root, '.agent/runtime-initialization.pending.v1.json');
    const configPath = path.join(root, 'agent-runtime.config.v1.yaml');
    const receiptPath = path.join(root, '.agent/runtime-initialization.v1.json');
    const policyPath = path.join(root, 'docs/agent-instructions/documentation-policy.v1.json');
    const dataPath = path.join(root, move ? 'new/nested/a.txt' : 'old/nested/a.txt');
    const archive = await readFile(archivePath);
    const config = await readFile(configPath);
    const receipt = await readFile(receiptPath);
    const policy = await readFile(policyPath);
    const data = await readFile(dataPath);

    const files = new Map([
      [archivePath, archive],
      [configPath, config],
      [receiptPath, receipt],
      [policyPath, policy],
      [dataPath, data],
    ]);

    const unchanged = async (change?: { file: string; bytes: typeof archive }, location = archivePath) => {
      for (const [file, original] of files) {
        expect(await readFile(file === archivePath ? location : file), file).toEqual(
          file === change?.file ? change.bytes : original,
        );
      }

      if (change?.file === slot) expect(await readFile(slot)).toEqual(change.bytes);
      else expect(await Bun.file(slot).exists()).toBe(false);
    };

    const captureContext = initializationCore.initializationObservationContext;
    const reads = new Map<string, number>();

    const observeContext = spyOn(initializationCore, 'initializationObservationContext').mockImplementation((input) => {
      const context = captureContext(input);

      return {
        ...context,
        observation: {
          ...context.observation,
          readBytes(target, label) {
            reads.set(target, (reads.get(target) ?? 0) + 1);

            return context.observation.readBytes(target, label);
          },
        },
      };
    });

    try {
      expect(await resumeConsumerConfiguration(request, plan.operation_id)).toEqual(first);
    } finally {
      observeContext.mockRestore();
    }

    const recoveryChecks = reads.get('AGENTS.md') ?? 0;
    expect(recoveryChecks).toBeGreaterThanOrEqual(2);
    expect(reads.get('agent-runtime.config.v1.yaml')).toBe(recoveryChecks);
    expect(reads.get('docs/agent-instructions/documentation-policy.v1.json')).toBe(recoveryChecks);
    expect(reads.get('.agent/runtime-initialization.v1.json')).toBe(recoveryChecks);
    await unchanged();
    await Promise.resolve(
      expect(resumeConsumerConfiguration({ ...request, repository: 'foreign' }, plan.operation_id)).rejects.toThrow(),
    );
    await Promise.resolve(expect(resumeConsumerConfiguration(request, `config-${'0'.repeat(64)}`)).rejects.toThrow());
    await Promise.resolve(expect(resumeConsumerConfiguration(request, '../escape')).rejects.toThrow());
    await unchanged();
    const heldArchive = path.join(root, 'held-archive');
    await rename(archivePath, heldArchive);
    await Promise.resolve(expect(resumeConsumerConfiguration(request, plan.operation_id)).rejects.toThrow());
    await unchanged(undefined, heldArchive);
    expect(await Bun.file(archivePath).exists()).toBe(false);
    await rename(heldArchive, archivePath);
    const parsed = validateConsumerConfigurationOperation(JSON.parse(archive.toString('utf8')));

    const incompleteRecords = [
      { ...parsed, progress: 'config_applied' },
      ...(parsed.relocation
        ? [
            {
              ...parsed,
              relocation: { ...parsed.relocation, policy: { ...parsed.relocation.policy, state: 'not-started' } },
            },
            {
              ...parsed,
              relocation: {
                ...parsed.relocation,
                inventory: parsed.relocation.inventory.map((item) => ({ ...item, targetDirectories: [] })),
              },
            },
          ]
        : []),
    ];

    for (const incomplete of incompleteRecords) {
      const incompleteBytes = Buffer.from(JSON.stringify(incomplete) + '\n');
      validateConsumerConfigurationOperation(incomplete);
      await writeFile(archivePath, incompleteBytes);
      await Promise.resolve(
        expect(resumeConsumerConfiguration(request, plan.operation_id)).rejects.toThrow(/not complete/),
      );
      await unchanged({ file: archivePath, bytes: incompleteBytes });
    }

    const tampered = Buffer.from(JSON.stringify({ ...parsed, root_identity: 'foreign' }) + '\n');

    const changes = new Map([
      [archivePath, tampered],
      [configPath, Buffer.from('foreign')],
      [receiptPath, Buffer.from('foreign')],
      [policyPath, Buffer.from('foreign')],
    ]);

    if (move) changes.set(dataPath, Buffer.from('changed'));

    for (const [file, bytes] of changes) {
      await writeFile(file, bytes);
      await Promise.resolve(expect(resumeConsumerConfiguration(request, plan.operation_id)).rejects.toThrow());
      await unchanged({ file, bytes });
      await writeFile(file, files.get(file)!);
    }

    await writeFile(slot, archive);
    await Promise.resolve(expect(resumeConsumerConfiguration(request, plan.operation_id)).rejects.toThrow());
    await unchanged({ file: slot, bytes: archive });
    await rm(slot);
    await unchanged();
    succeeded = true;
  } finally {
    console.info('Retained consumer fixture: ' + root);

    if (succeeded) expect(performance.now()).toBeLessThan(deadline);
  }
}

test(
  'archive-only resume returns the original no-move result with pending receipt',
  async () => {
    await scenario(false);
  },
  scenarioTimeoutMs,
);

test(
  'archive-only resume returns the original relocation result with pending receipt',
  async () => {
    await scenario(true);
  },
  scenarioTimeoutMs,
);
