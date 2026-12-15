import { createHash } from 'node:crypto';
import { closeSync, fsyncSync, openSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { MutantResult, schema } from '@stryker-mutator/api/core';
import { declareFactoryPlugin, PluginKind } from '@stryker-mutator/api/plugin';
import type { DryRunCompletedEvent, MutationTestingPlanReadyEvent, Reporter } from '@stryker-mutator/api/report';
import { readBoundedInput } from './bun-coverage-evidence.ts';
import { isMutationInputDescriptorSchema, mutationPartitionSourceBinding } from './mutation-command-runner.ts';
import {
  mutationPartitionMap,
  mutationResultMapRow,
  writeMutationMapArtifact,
  type MutationMapBinding,
} from './mutation-map.ts';
import { isBooleanValue, isNumberValue, isObjectValue, isStringValue } from '../src/contracts/predicate-primitives.js';

type DescriptorJsonValue =
  | string
  | number
  | boolean
  | null
  | readonly DescriptorJsonValue[]
  | { readonly [key: string]: DescriptorJsonValue };

function isDescriptorJsonValue(value: unknown): value is DescriptorJsonValue {
  if (value === null || isStringValue(value) || isNumberValue(value) || isBooleanValue(value)) return true;

  if (Array.isArray(value)) return value.every((item) => isDescriptorJsonValue(item));

  if (isObjectValue(value)) return Object.values(value).every((item) => isDescriptorJsonValue(item));

  return false;
}

function isSourceInputEntry(value: unknown): value is { path: string; sha256: string } {
  return (
    isObjectValue(value) &&
    value !== null &&
    !Array.isArray(value) &&
    'path' in value &&
    isStringValue(value.path) &&
    'sha256' in value &&
    isStringValue(value.sha256)
  );
}

function reporterBinding(directory: string, partition: string): MutationMapBinding {
  const bytes = readBoundedInput(
    path.join(directory, `${partition}.inputs.json`),
    directory,
    'Mutation map descriptor',
    false,
  );

  const descriptor: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes!));

  if (!descriptor || !isObjectValue(descriptor) || Array.isArray(descriptor))
    throw new Error('Mutation map descriptor is invalid.');

  const read = (key: string): DescriptorJsonValue | undefined => {
    const value: unknown = Object.getOwnPropertyDescriptor(descriptor, key)?.value;

    return isDescriptorJsonValue(value) ? value : undefined;
  };

  const partitionSourcesValue = read('partition_sources');
  const partitionSourceInputsValue = read('partition_source_inputs');

  if (
    !isMutationInputDescriptorSchema(read('schema')) ||
    read('partition') !== partition ||
    !Array.isArray(partitionSourcesValue) ||
    !Array.isArray(partitionSourceInputsValue)
  )
    throw new Error('Mutation map descriptor binding is invalid.');

  const partitionSources: string[] = partitionSourcesValue.every((value) => isStringValue(value))
    ? partitionSourcesValue.filter((value): value is string => isStringValue(value))
    : [];

  const partitionSourceInputs: { path: string; sha256: string }[] = [];

  for (const entry of partitionSourceInputsValue) {
    if (!isSourceInputEntry(entry)) {
      partitionSourceInputs.length = 0;
      break;
    }

    partitionSourceInputs.push({ path: entry.path, sha256: entry.sha256 });
  }

  const sourceBinding = mutationPartitionSourceBinding(partition, partitionSources, partitionSourceInputs);

  if (!sourceBinding || sourceBinding.fingerprint !== process.env.AGENT_RUNTIME_MUTATION_PARTITION_SOURCE_FINGERPRINT)
    throw new Error('Mutation map Source binding differs from its parent.');

  const readFingerprint = (name: string): string => {
    const value = read(`${name}_fingerprint`);

    if (
      !isStringValue(value) ||
      !/^[a-f0-9]{64}$/u.test(value) ||
      value !== process.env[`AGENT_RUNTIME_${name.toUpperCase()}_FINGERPRINT`]
    )
      throw new Error('Mutation map input fingerprints differ from their parent.');

    return value;
  };

  const hashes: Pick<
    MutationMapBinding,
    'input_fingerprint' | 'source_fingerprint' | 'test_fingerprint' | 'tool_fingerprint'
  > = {
    input_fingerprint: readFingerprint('input'),
    source_fingerprint: readFingerprint('source'),
    test_fingerprint: readFingerprint('test'),
    tool_fingerprint: readFingerprint('tool'),
  };

  const runId = process.env.AGENT_RUNTIME_MUTATION_RUN_ID;

  if (!runId || !/^[a-f0-9-]{36}$/u.test(runId)) throw new Error('Mutation map run ID is invalid.');

  return { run_id: runId, partition, ...hashes, partition_sources: sourceBinding.sourceInputs };
}

/** Public reporter observations only; the parent remains the assertion/custody owner. */
class MutationMapReporter implements Reporter {
  readonly #binding: MutationMapBinding;
  readonly #root = process.cwd();
  readonly #identities = new Map<string, string>();
  readonly #observed = new Set<string>();
  readonly #journalHash = createHash('sha256');
  #journalFd: number | undefined;
  #journalBytes = 0;
  #plan: ReturnType<typeof writeMutationMapArtifact> | undefined;
  #failed = false;

  constructor(
    readonly directory: string,
    readonly partition: string,
  ) {
    this.#binding = reporterBinding(directory, partition);
  }

  #capture(action: () => void): void {
    try {
      action();
    } catch (error) {
      this.#failed = true;
      throw error;
    }
  }

  onDryRunCompleted(event: DryRunCompletedEvent): void {
    this.#capture(() => {
      writeMutationMapArtifact(this.directory, `${this.partition}.map-dry-run.json`, {
        schema: 'MutationMapDryRun/v1',
        binding: this.#binding,
        result: event.result,
        timing: event.timing,
        capabilities: event.capabilities,
        confirmed_status: 'unconfirmed',
      });
    });
  }

  onMutationTestingPlanReady(event: MutationTestingPlanReadyEvent): void {
    this.#capture(() => {
      if (this.#plan) throw new Error('Mutation map plan was already captured.');
      const map = mutationPartitionMap(this.#root, this.#binding, event.mutantPlans);
      this.#plan = writeMutationMapArtifact(this.directory, `${this.partition}.map-plan.json`, map);

      for (const mutant of map.mutants) this.#identities.set(mutant.local_id, mutant.identity);
      this.#journalFd = openSync(path.join(this.directory, `${this.partition}.map-events.jsonl`), 'wx', 0o600);
    });
  }

  onMutantTested(result: MutantResult): void {
    this.#capture(() => {
      const row = mutationResultMapRow(this.#root, this.#binding, result);

      if (
        this.#journalFd === undefined ||
        this.#observed.has(result.id) ||
        this.#identities.get(result.id) !== row.identity
      )
        throw new Error('Mutation map event has no unique matching plan.');
      const bytes = Buffer.from(JSON.stringify(row) + '\n');

      if (this.#journalBytes + bytes.length > 32 * 1024 * 1024)
        throw new Error('Mutation map journal exceeds its byte bound.');
      writeFileSync(this.#journalFd, bytes);
      this.#journalBytes += bytes.length;
      this.#journalHash.update(bytes);
      this.#observed.add(result.id);
    });
  }

  onMutationTestReportReady(_report: Readonly<schema.MutationTestResult>): void {
    if (this.#failed || !this.#plan || this.#journalFd === undefined || this.#observed.size !== this.#identities.size)
      throw new Error('Mutation map final report has incomplete event accounting.');
    fsyncSync(this.#journalFd);
    writeMutationMapArtifact(this.directory, `${this.partition}.map-terminal.json`, {
      schema: 'MutationMapTerminal/v1',
      binding: this.#binding,
      plan: this.#plan,
      events: {
        file: `${this.partition}.map-events.jsonl`,
        bytes: this.#journalBytes,
        sha256: this.#journalHash.digest('hex'),
      },
      mutants: this.#identities.size,
      confirmed_status: 'unconfirmed',
    });
  }

  wrapUp(): void {
    const fd = this.#journalFd;
    this.#journalFd = undefined;

    if (fd !== undefined) closeSync(fd);
  }
}

function createMutationMapReporter(): Reporter {
  const directory = process.env.AGENT_RUNTIME_MUTATION_DIRECTORY;
  const partition = process.env.AGENT_RUNTIME_MUTATION_PARTITION;

  if (!directory || !path.isAbsolute(directory) || !partition || !/^[a-z0-9-]+$/u.test(partition))
    throw new Error('Mutation map reporter requires its parent-issued directory and partition.');

  return new MutationMapReporter(directory, partition);
}

export const strykerPlugins = [declareFactoryPlugin(PluginKind.Reporter, 'vida-mutant-map', createMutationMapReporter)];
