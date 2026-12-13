import { randomUUID } from 'node:crypto';
import { expect, test } from 'bun:test';
import { z } from 'zod';
import { observeAjvCompiles } from './helpers/ajv-compile-observer.ts';

type AcceptanceFixture = {
  schema: 'AcceptanceManifest/v1';
  id: string;
  version: number;
  ac_ids: string[];
  source: string;
  scope?: string;
  source_revision: string;
  contracts: Array<{
    id: string;
    definition: string;
    sr: string;
    evidence: string[];
  }>;
};

const acceptance = (): AcceptanceFixture => ({
  schema: 'AcceptanceManifest/v1',
  id: 'acceptance-schema-test',
  version: 1,
  ac_ids: ['AC-1'],
  source: 'test fixture',
  scope: 'scope-1',
  source_revision: 'revision-1',
  contracts: [
    {
      id: 'AC-1',
      definition: 'The accepted behavior is observable.',
      sr: 'The system reports the behavior.',
      evidence: ['focused test'],
    },
  ],
});

const acceptanceSchemaIdentifier = z.object({ $id: z.string() });

const acceptanceValidatorModule = z.object({
  validateAcceptanceManifestSchema: z.function({
    input: [z.unknown()],
    output: z.boolean(),
  }),
});

const acceptanceRequiredFields = z.object({ required: z.array(z.string()) });

const acceptanceRequiredFieldsReference = z.custom<z.infer<typeof acceptanceRequiredFields>>(
  (value) => acceptanceRequiredFields.safeParse(value).success,
);

test('acceptance schema compilation is lazy, shared, and validates each value', async () => {
  const compilation = observeAjvCompiles((schema) => {
    const identifiedSchema = acceptanceSchemaIdentifier.safeParse(schema);

    if (!identifiedSchema.success) return false;

    return identifiedSchema.data.$id === 'https://vida-agent.invalid/schemas/acceptance-manifest.v1.schema.json';
  });

  try {
    const query = randomUUID();
    await import('../src/orchestration/local-work-admission.ts');
    await import(`../src/orchestration/admitted-development-packet.ts?acceptance=${query}`);
    await import(`../src/orchestration/local-work-admission.ts?acceptance=${query}`);
    await import(`../src/orchestration/observed-synthesis-result.ts?acceptance=${query}`);
    await import(`../src/orchestration/observed-research-result.ts?acceptance=${query}`);
    expect(compilation.schemas).toHaveLength(0);

    const validatorModule = acceptanceValidatorModule.parse(
      await import(`../src/contracts/acceptance-manifest-schema.ts?acceptance=${query}`),
    );

    expect(compilation.schemas).toHaveLength(0);

    const valid = acceptance();
    expect(validatorModule.validateAcceptanceManifestSchema(valid)).toBe(true);
    expect(compilation.schemas).toHaveLength(1);
    expect(validatorModule.validateAcceptanceManifestSchema(valid)).toBe(true);
    expect(compilation.schemas).toHaveLength(1);

    const mutated = valid;
    delete mutated.scope;
    expect(validatorModule.validateAcceptanceManifestSchema(mutated)).toBe(false);
    expect(compilation.schemas).toHaveLength(1);
    mutated.scope = 'scope-1';
    expect(validatorModule.validateAcceptanceManifestSchema(mutated)).toBe(true);
    expect(compilation.schemas).toHaveLength(1);
  } finally {
    compilation.restore();
  }
});

test('acceptance schema predicate captures its schema before callers can mutate the imported JSON', async () => {
  const schemaModule = await import('../schemas/acceptance-manifest.v1.schema.json', {
    with: { type: 'json' },
  });

  const schema = acceptanceRequiredFieldsReference.parse(schemaModule.default);
  const originalRequired = schema.required;

  const compilation = observeAjvCompiles((candidate) => {
    const identifiedSchema = acceptanceSchemaIdentifier.safeParse(candidate);

    if (!identifiedSchema.success) return false;

    return identifiedSchema.data.$id === 'https://vida-agent.invalid/schemas/acceptance-manifest.v1.schema.json';
  });

  try {
    const validatorModule = acceptanceValidatorModule.parse(
      await import(`../src/contracts/acceptance-manifest-schema.ts?capture=${randomUUID()}`),
    );

    schema.required = [];

    const missingScope = acceptance();
    delete missingScope.scope;
    expect(validatorModule.validateAcceptanceManifestSchema(missingScope)).toBe(false);
    expect(compilation.schemas).toHaveLength(1);
  } finally {
    schema.required = originalRequired;
    compilation.restore();
  }
});
