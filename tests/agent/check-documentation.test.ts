import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { INITIALIZED_PROJECT_PATHS } from '../../packages/agent/src/config/project-paths.ts';
import { checkDocumentation, headingAnchors } from '../../tooling/agent/check-documentation.ts';
import { checkExamples } from '../../tooling/agent/documentation-examples.ts';
import { auditDocumentation } from '../../tooling/agent/audit-documentation.ts';
import { checkedBlocks, checkConfig } from '../../tooling/agent/documentation-blocks.ts';

test('documented setup must satisfy both JSON Schema and CLI semantics', () => {
  const source = readFileSync(path.resolve(import.meta.dir, '../../packages/agent/docs/installation.md'), 'utf8');
  const yaml = /\x60{3}yaml setup\r?\n([\s\S]*?)\r?\n\x60{3}/.exec(source)![1]!;
  expect(() => checkConfig('setup', yaml)).not.toThrow();
  expect(() => checkConfig('setup', yaml.replace('version: 1', 'version: 9'))).toThrow('setup schema');
  expect(() => checkConfig('setup', yaml.replace('C:/workspace/example', 'relative'))).toThrow('setup input');
  expect(() => checkConfig('setup', yaml + '\nreconcile: true')).toThrow('duplicate keys');
  expect(() => checkConfig('runtime', '{}', true)).toThrow('runtime schema');
  expect(() => checkConfig('runtime', 'schema: AgentRuntimeConfig/v1', true)).toThrow();
});

test('verified fences execute only fixed metadata calls and reject shell syntax', () => {
  const block = (code: string) => checkedBlocks('example.md', '~~~powershell verify\n' + code + '\n~~~');
  expect(block('vida-agent version\nvida-agent --help')).toEqual({ commands: 2, configs: 0, failures: [] });
  for (const command of ['vida-agent init', 'vida-agent version && echo bad', '$(echo bad)', '']) {
    expect(block(command).failures).toHaveLength(1);
  }
  expect(checkedBlocks('example.md', '~~~powershell\nvida-agent init\n~~~').commands).toBe(0);
  expect(checkedBlocks('example.md', '~~~yaml setup\nmodel: {}').failures).toHaveLength(1);
  expect(
    checkedBlocks('README.md', '~~~powershell verify\nvida-agent version\nvida-agent version\n~~~').failures,
  ).toHaveLength(1);
});
import { argumentErrors, instructionChecks } from '../../tooling/agent/instruction-checks.ts';

test('documented arguments follow command arity, selectors and modes', () => {
  expect(argumentErrors('configure', ['apply', '--repository', 'slug'])).toContain('unexpected argument --repository');
  expect(argumentErrors('init', ['--project-root'])).toEqual(['missing value for --project-root']);
  expect(argumentErrors('instructions', ['--paths', 'example'])).toContain('missing --path');
  expect(argumentErrors('configure', ['--help', 'typo'])).toEqual(['invalid help selector']);
  expect(argumentErrors('instructions', ['--path', 'development-lifecycle'])).toEqual([]);
});

test('wrapped invocations and explicit symbol references are checked outside code fences', () => {
  const rules = instructionChecks(new Set(['Known']), new Map());
  rules.check('a.md', 'type `Known` and `unknownFn()`\n\n`vida-agent init\n--bad-flag`\n~~~ts\n`ignored()`\n~~~');
  expect(rules.failures).toEqual(['a.md: unknown symbol unknownFn', 'a.md: init unexpected argument --bad-flag']);
});

test('duplicate paragraphs survive line wrapping and exclude the rendered template pair', () => {
  const rules = instructionChecks(new Set(), new Map([['AGENTS.md', 500]]));
  const paragraph = 'Check the result before continuing. '.repeat(5);
  rules.check('AGENTS.md', paragraph);
  rules.check('packages/agent/templates/AGENTS.template.md', paragraph);
  rules.check('other.md', paragraph.replaceAll('. ', '.\n'));
  expect(rules.failures).toHaveLength(1);
  expect(rules.failures[0]).toContain('other.md: duplicate of AGENTS.md');
});

test('CLI sections charge headings and UTF-8 bytes independently after CRLF normalization', () => {
  const rules = instructionChecks(new Set(), new Map());
  const file = 'packages/agent/instructions/example.md';
  const body = 'і'.repeat(1533);
  rules.check(file, '# Intro\r\ntext\r\n## A\r\n' + body + 'x\r\n## B\r\n' + body + 'xx');
  expect(rules.counts.sections).toBe(3);
  expect(rules.counts.maxSectionBytes).toBe(3073);
  expect(rules.failures).toEqual([file + '#b: section budget 3073 > 3072 bytes']);
});

test('context ceilings count UTF-8 bytes per file without charging Windows line endings', () => {
  const rules = instructionChecks(new Set(), new Map([['AGENTS.md', 3]]));
  rules.check('AGENTS.md', 'і\r\n');
  rules.check('AGENTS.md', 'іі');
  rules.check('.agents/skills/new/SKILL.md', 'x');
  expect(rules.failures).toEqual([
    'AGENTS.md: context budget 4 > 3 bytes',
    '.agents/skills/new/SKILL.md: context budget 1 > 0 bytes',
  ]);
});

test('audit rejects empty selections and reports missing documents without Git metadata', () => {
  expect(() => auditDocumentation([])).toThrow('Empty documentation corpus');
  expect(auditDocumentation(['missing-document-fixture.md']).failures).toContain(
    'missing-document-fixture.md: missing selected document',
  );
});

test('examples reject stale paths, scripts, CLI names and pins without executing snippets', () => {
  const contracts = {
    paths: new Set(['packages/agent/src']),
    scripts: new Set(['test']),
    versions: new Map([
      ['bun', '1.5.0'],
      ['vex', '1.27.4'],
    ]),
  };
  const source = [
    '`packages/agent/src` `bun run test` `vida-agent version` Bun 1.5.0',
    '~~~sh',
    'vida-agent nonexistent',
    'bun run typo',
    '~~~',
    '`packages/agent/missing.ts` Vex 0.0.1',
    'A retained WSL run on Bun 1.4.5',
  ].join('\n');
  const result = checkExamples('example.md', source, contracts);
  expect(result.counts).toEqual({ paths: 2, commands: 4, versions: 2 });
  expect(result.failures).toEqual([
    'example.md:3: unknown command vida-agent nonexistent',
    'example.md:4: unknown command bun run typo',
    'example.md:6: unknown repository path packages/agent/missing.ts',
    'example.md:6: Vex 0.0.1 expected 1.27.4',
  ]);
});

const root = path.resolve('/repo');
const a = path.join(root, 'a.md');

function checkRootSidecar(source: string, sidecar: string) {
  expect(/^project-sidecar: (.+)$/m.exec(source)?.[1]).toBe(sidecar);
  const references = [...source.matchAll(/\x60([^\x60\r\n]*agent\.sidecar\.md)\x60/gi)];
  expect(references.length).toBeGreaterThan(0);
  for (const [, reference] of references) expect(reference?.replace(/^\.\//, '')).toBe(sidecar);
}

test('source bootstrap and initialized project use their own canonical paths', () => {
  const read = (file: string) => readFileSync(path.resolve(import.meta.dir, '../..', file), 'utf8');
  const config = Bun.YAML.parse(read('agent-runtime.config.v1.yaml')) as {
    repository: { policy: string; sidecar: string };
  };
  const { policy, sidecar } = config.repository;
  expect([policy, sidecar]).toEqual(['AGENTS.md', 'AGENT.sidecar.md']);
  expect(read(sidecar).trim()).not.toBe('');
  checkRootSidecar(read(policy), sidecar);
  const spec = read('packages/agent/docs/system-specification.md');
  for (const key of ['instructions', 'sidecar'] as const) {
    expect(spec).toContain('`' + INITIALIZED_PROJECT_PATHS[key] + '`');
  }
});

test('a valid initialized path cannot replace the source sidecar', () => {
  const name = 'AGENT.sidecar.md';
  const nested = INITIALIZED_PROJECT_PATHS.sidecar;
  for (const [header, reference] of [[nested, name], [name, nested], [name, '.vida\\\\AGENT.sidecar.md']]) {
    expect(() => checkRootSidecar('project-sidecar: ' + header + '\nRead `' + reference + '`', name)).toThrow();
  }
});

test('root instructions match the rendered Agent template', () => {
  const read = (file: string) =>
    readFileSync(path.resolve(import.meta.dir, '../..', file), 'utf8').replaceAll('\r\n', '\n');
  expect(read('AGENTS.md')).toBe(
    read('packages/agent/templates/AGENTS.template.md').replaceAll('{{BUNDLE}}', 'vida-agent'),
  );
});

test('documentation anchors preserve Unicode and duplicate heading identity', () => {
  expect([...headingAnchors('# Привіт світ\n## Policy\n## Policy\n```md\n# Ignored\n```')]).toEqual([
    'привіт-світ',
    'policy',
    'policy-1',
  ]);
});

test('documentation check detects lost headings and targets without rereading shared targets', () => {
  const b = path.join(root, 'b.md');
  const files = new Map([
    [
      a,
      '[good](b.md#policy) [lost](b.md#old) [missing](missing.md) [external](https://example.test/)\n```md\n[x](ignored.md)\n```',
    ],
    [b, '## Policy'],
  ]);
  const reads: string[] = [];
  const report = checkDocumentation(root, ['a.md', 'a.md'], (file) => {
    reads.push(file);
    return files.get(file);
  });
  expect(report.selectedDocuments).toBe(1);
  expect(report.localLinks).toBe(3);
  expect(report.failures).toEqual(['a.md: missing heading b.md#old', 'a.md: missing target missing.md']);
  expect(reads.sort()).toEqual([a, b, path.join(root, 'missing.md')].sort());
});

test('documentation check bounds local references and handles encoded spaces', () => {
  const spaced = path.join(root, 'my doc.md');
  const files = new Map([
    [a, '# Here\n[same](#here) [space](<my%20doc.md#title>) [outside](../private.md) [invalid](%QQ.md)'],
    [spaced, '## Title'],
  ]);
  const reads: string[] = [];
  const report = checkDocumentation(root, ['a.md'], (file) => {
    reads.push(file);
    return files.get(file);
  });
  expect(report.localLinks).toBe(4);
  expect(reads.sort()).toEqual([a, spaced].sort());
  expect(report.failures).toEqual(['a.md: link leaves repository ../private.md', 'a.md: malformed link %QQ.md']);
});
