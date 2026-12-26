import { expect, test } from 'bun:test';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { parse } from 'yaml';
import { productModelSchema } from '../src/config/product-model.ts';
import { isPlainRecord } from '../src/contracts/public-ingress.ts';
import { createTerminalSetupPort } from '../bin/init-terminal.ts';
import { resolveCliSetup } from '../bin/init-cli-input.ts';
import { resolveSetupInput } from '../bin/init-prompt.ts';

function loadModel() {
  const value: unknown = parse(
    readFileSync(new URL('../docs/decisions/configuration/project-config.proposed.yaml', import.meta.url), 'utf8'),
  );

  if (!isPlainRecord(value)) throw Error('Expected approved model');

  return productModelSchema.parse({ schema: 'ProductModel/v1', version: 1, ...value });
}

const approved = loadModel();
const model = () => structuredClone(approved);

test('terminal builds three full products without guessed paths or business defaults', async () => {
  const expected = model();

  const answers = [
    expected.repository.repository_id,
    expected.repository.prefix,
    JSON.stringify(expected.projects.map((p) => p.project_id)),
  ];

  for (const product of expected.projects) {
    answers.push(
      product.title,
      product.prefix,
      product.project_root,
      JSON.stringify(product.code_selectors),
      product.documents.root,
      product.documents.index,
      product.documents.requirements.root,
      JSON.stringify(product.documents.requirements.areas),
      product.documents.research,
      product.documents.decisions,
      product.work_items.storage_root,
      JSON.stringify(product.work_items.enabled_types),
      product.work_items.hierarchy.mode,
    );

    if (product.work_items.hierarchy.mode === 'custom')
      answers.push(JSON.stringify(product.work_items.hierarchy.allowed_children));
  }

  const labels: string[] = [];

  const port = createTerminalSetupPort(async (label) => {
    labels.push(label);

    return answers.shift();
  });

  try {
    const result = await resolveCliSetup({ projectRoot: path.resolve('.'), reconcile: false }, port);
    expect(result).toEqual({
      status: 'ready',
      input: { projectRoot: path.resolve('.'), model: expected, reconcile: false },
    });
    expect(answers).toEqual([]);
    expect(labels.join('\n')).toContain('Wiki root');
    expect(labels.join('\n')).toContain('Allowed children');
  } finally {
    port.close();
  }
});

test('terminal completes one missing nested path while preserving explicit values and empty selectors', async () => {
  const expected = model();
  expected.projects.forEach((product) => {
    product.code_selectors = [];
    product.documents.research = 'shared/research';
    product.work_items.hierarchy = { mode: 'any' };
  });
  const draft = structuredClone(expected);
  const entry = Object.values(draft.projects[0]!.documents.requirements.areas)[0];

  if (!entry) throw Error('Fixture must contain a requirements area');
  const business = entry.business;
  Reflect.deleteProperty(entry, 'business');
  const labels: string[] = [];

  const port = createTerminalSetupPort(async (label) => {
    labels.push(label);

    return String(business);
  });

  try {
    expect(await resolveCliSetup({ projectRoot: path.resolve('.'), model: draft, reconcile: true }, port)).toEqual({
      status: 'ready',
      input: { projectRoot: path.resolve('.'), model: expected, reconcile: true },
    });
    expect(labels).toHaveLength(1);
    expect(labels[0]).toContain('business');
    expect(entry.business).toBeUndefined();
  } finally {
    port.close();
  }
});

test.each(['EOF', 'throw', 'invalid JSON', 'invalid catalog'])(
  'terminal %s refuses or cancels without effects',
  async (kind) => {
    const questions: string[] = [];

    const port = createTerminalSetupPort(async (label) => {
      questions.push(label);

      if (kind === 'throw') throw Error('Question transport closed');

      if (kind === 'EOF') return undefined;

      return kind === 'invalid JSON' ? '{' : '["NOT_A_TYPE"]';
    });

    try {
      let draft;

      if (kind === 'invalid catalog') {
        const first = model().projects[0]!;
        draft = {
          ...approved,
          projects: [
            {
              ...first,
              work_items: { storage_root: first.work_items.storage_root, hierarchy: first.work_items.hierarchy },
            },
          ],
        };
      } else if (kind === 'invalid JSON') {
        draft = { ...model(), projects: [] };
      }

      const setupInput = { projectRoot: path.resolve('.'), reconcile: false, model: draft };
      const result = await resolveCliSetup(setupInput, port);

      expect(questions).toHaveLength(1);

      if (kind === 'invalid catalog') {
        expect(questions[0]).toMatch(/^Enabled types/);
        expect(result).toMatchObject({ status: 'refused', reason: 'invalid_model' });
      } else {
        expect(questions[0]).toBe(kind === 'invalid JSON' ? 'Selected product IDs (JSON array): ' : 'Repository ID: ');

        if (kind === 'EOF') expect(result).toEqual({ status: 'cancelled' });
        else
          expect(result).toMatchObject({ status: 'refused', reason: 'prompt_failed', issues: [{ pointer: '/model' }] });
      }
    } finally {
      port.close();
    }
  },
);

async function nativeAnswer(draft: Parameters<typeof resolveCliSetup>[0], keys: string) {
  const input = new PassThrough();
  const output = new PassThrough();
  const port = createTerminalSetupPort({ input, output });

  try {
    const result = resolveCliSetup(draft, port);
    input.write(keys);

    return await result;
  } finally {
    port.close();
    input.destroy();
    output.destroy();
  }
}

test.each([
  ['EOF while waiting', '\x04'],
  ['Ctrl+C while waiting', '\x03'],
  ['EOF after an answer', 'vida-case\r\x04'],
  ['Ctrl+C after an answer', 'vida-case\r\x03'],
])('native terminal cancels on %s', async (_action, keys) => {
  expect(await nativeAnswer({ projectRoot: path.resolve('.'), reconcile: false }, keys)).toEqual({
    status: 'cancelled',
  });
});

test('native terminal completes a valid final answer', async () => {
  const expected = model();
  const draft = { ...expected, repository: { repository_id: expected.repository.repository_id } };
  const projectRoot = path.resolve('.');
  const result = await nativeAnswer({ projectRoot, model: draft, reconcile: false }, expected.repository.prefix + '\r');
  expect(result).toEqual({ status: 'ready', input: { projectRoot, model: expected, reconcile: false } });
});

test('complete model bypasses terminal questions and explicit invalid values refuse first', async () => {
  const current = model();
  let calls = 0;

  const port = createTerminalSetupPort(async () => {
    calls++;

    return undefined;
  });

  try {
    expect(
      (await resolveCliSetup({ projectRoot: path.resolve('.'), model: current, reconcile: false }, port)).status,
    ).toBe('ready');
    current.repository.prefix = 'bad';
    expect(
      (await resolveCliSetup({ projectRoot: path.resolve('.'), model: current, reconcile: false }, port)).status,
    ).toBe('refused');
    expect(calls).toBe(0);
  } finally {
    port.close();
  }
});

function withFirstHierarchy(
  current: ReturnType<typeof model>,
  hierarchy: { mode?: string; allowed_children?: object },
) {
  const [first, ...remaining] = current.projects;

  if (!first) throw Error('Fixture must contain a first product');

  return {
    ...current,
    projects: [{ ...first, work_items: { ...first.work_items, hierarchy } }, ...remaining],
  };
}

test.each(['allowed_children', 'mode', 'both'] as const)(
  'setup completes partial hierarchy fields (%s)',
  async (missingField) => {
    const expected = model();
    const hierarchy = expected.projects[0]?.work_items.hierarchy;

    if (hierarchy?.mode !== 'custom') throw Error('Fixture must supply a custom hierarchy');

    const initial = {};

    if (missingField === 'allowed_children') Object.assign(initial, { mode: hierarchy.mode });

    if (missingField === 'mode') Object.assign(initial, { allowed_children: hierarchy.allowed_children });

    const draft = { projectRoot: path.resolve('.'), model: withFirstHierarchy(expected, initial), reconcile: false };
    expect(await resolveSetupInput(draft)).toEqual({
      status: 'input_required',
      missing: [
        '/model/projects/0/work_items/hierarchy/' + (missingField === 'allowed_children' ? missingField : 'mode'),
      ],
    });

    const prompts: string[] = [];

    const port = createTerminalSetupPort(async (label) => {
      prompts.push(label);

      return label.startsWith('Hierarchy mode') ? hierarchy.mode : JSON.stringify(hierarchy.allowed_children);
    });

    try {
      expect(await resolveCliSetup(draft, port)).toEqual({ status: 'ready', input: { ...draft, model: expected } });
      expect(prompts).toEqual([
        ...(missingField === 'allowed_children' ? [] : ['Hierarchy mode (any or custom): ']),
        ...(missingField === 'mode' ? [] : ['Allowed children by type (JSON object of arrays): ']),
      ]);
    } finally {
      port.close();
    }
  },
);

test('setup completes absent model identity literals', async () => {
  const expected = model();

  const draft = {
    projectRoot: path.resolve('.'),
    model: { repository: expected.repository, projects: expected.projects },
    reconcile: false,
  };

  expect(await resolveSetupInput(draft)).toEqual({
    status: 'input_required',
    missing: ['/model/schema', '/model/version'],
  });

  const port = createTerminalSetupPort(async () => {
    throw Error('Fixed schema identity needs no question');
  });

  try {
    expect(await resolveCliSetup(draft, port)).toEqual({ status: 'ready', input: { ...draft, model: expected } });
  } finally {
    port.close();
  }
});

test.each([
  { mode: 'unknown' },
  { mode: 'any', allowed_children: {} },
  { mode: 'custom', allowed_children: { TASK: false } },
  { allowed_children: { TASK: false } },
])('setup refuses a malformed hierarchy before prompting (%j)', async (hierarchy) => {
  const port = createTerminalSetupPort(async () => {
    throw Error('Malformed supplied fields must be refused');
  });

  try {
    expect(
      await resolveCliSetup(
        { projectRoot: path.resolve('.'), model: withFirstHierarchy(model(), hierarchy), reconcile: false },
        port,
      ),
    ).toMatchObject({ status: 'refused', reason: 'invalid_model' });
  } finally {
    port.close();
  }
});

test('setup rejects unknown hierarchy rules after completing their missing mode', async () => {
  const prompts: string[] = [];

  const port = createTerminalSetupPort(async (label) => {
    prompts.push(label);

    return 'custom';
  });

  try {
    expect(
      await resolveCliSetup(
        {
          projectRoot: path.resolve('.'),
          model: withFirstHierarchy(model(), { allowed_children: { UNKNOWN: [] } }),
          reconcile: false,
        },
        port,
      ),
    ).toMatchObject({
      status: 'refused',
      reason: 'invalid_model',
      issues: [{ pointer: '/model/projects/0/work_items/hierarchy/allowed_children/UNKNOWN' }],
    });
    expect(prompts).toEqual(['Hierarchy mode (any or custom): ']);
  } finally {
    port.close();
  }
});
