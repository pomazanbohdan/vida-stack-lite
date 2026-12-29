import { createRequire } from 'node:module';
import path from 'node:path';
import { cliMetadataResult } from '../../packages/agent/bin/cli-metadata.ts';
import { validateSetupInput } from '../../packages/agent/bin/init-product-input.ts';
import { isRecord } from '../../packages/agent/bin/run-request-fields.ts';
import agent from '../../packages/agent/package.json' with { type: 'json' };
import product from '../../packages/agent/schemas/product-model.v1.schema.json' with { type: 'json' };
import runtime from '../../packages/agent/schemas/agent-runtime-config.v1.schema.json' with { type: 'json' };

const load = createRequire(new URL('../../packages/agent/package.json', import.meta.url));
const { z } = load('zod') as { z: { looseObject(shape: object): { parse(value: unknown): object } } };
const jsonObject = z.looseObject({});
type Validator = { (data: unknown): boolean; errors?: { instancePath: string; message: string }[] };
const { Ajv2020 } = load('ajv/dist/2020.js') as {
  Ajv2020: new (options: { strict: boolean }) => { compile(schema: object): Validator };
};
const { parseDocument } = load('yaml') as {
  parseDocument(
    text: string,
    options: object,
  ): { errors: unknown[]; warnings: unknown[]; toJS(options: object): unknown };
};
const ajv = new Ajv2020({ strict: true });
const schemas = { setup: ajv.compile(product), runtime: ajv.compile(runtime) };

export function checkConfig(kind: keyof typeof schemas, text: string, json = false) {
  if (kind === 'setup' && Buffer.byteLength(text) > 32768) throw Error('setup exceeds 32768 bytes');
  const doc = parseDocument(text, { uniqueKeys: true, merge: false });
  if (doc.errors.length || doc.warnings.length) throw Error('invalid YAML or duplicate keys');
  const data = json ? jsonObject.parse(JSON.parse(text)) : doc.toJS({ maxAliasCount: 0 });
  if (!isRecord(data)) throw Error('expected configuration object');
  const validate = schemas[kind];
  if (!validate(kind === 'setup' ? data.model : data)) {
    const first = validate.errors?.[0];
    throw Error(kind + ' schema ' + (first?.instancePath ?? '') + ' ' + first?.message);
  }
  if (kind === 'runtime') return;
  if (Object.keys(data).some((k) => !['projectRoot', 'model', 'reconcile', 'legacyProjectIdMap'].includes(k)))
    throw Error('unknown setup field');
  // The installation example targets Windows even on a Linux runner.
  const root = data.projectRoot;
  const projectRoot = typeof root === 'string' && /^[A-Za-z]:[\\/]/.test(root) && path.sep === '/' ? '/' + root : root;
  const result = validateSetupInput({ ...data, projectRoot });
  if (result.status !== 'ready') throw Error('setup input ' + result.status);
}

function runExample(line: string) {
  if (line === 'vida-agent version') {
    const result = cliMetadataResult(['version'], agent);
    if (!result || !('version' in result) || result.version !== agent.version) throw Error('unexpected CLI version');
  } else if (line === 'vida-agent --help') {
    const result = cliMetadataResult(['--help'], agent);
    if (!result || !('commands' in result) || !result.commands.includes('init'))
      throw Error('missing init in CLI help');
  } else throw Error('unsupported executable example');
}

export function checkedBlocks(file: string, source: string) {
  const failures: string[] = [];
  const executed = new Set<string>();
  let configs = 0;
  let setup = false;
  const lines = source.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const open = /^ {0,3}(`{3,}|~{3,})\s*(.*?)\s*$/.exec(lines[i]!);
    if (!open) continue;
    const start = i + 1;
    const close = new RegExp('^ {0,3}' + open[1]![0] + '{' + open[1]!.length + ',}\\s*$');
    while (++i < lines.length && !close.test(lines[i]!)) {}
    const info = open[2]!;
    if (!/\b(verify|setup|runtime)\b/.test(info)) continue;
    const body = lines.slice(start, i);
    try {
      if (i === lines.length) throw Error('unclosed checked block');
      if (info === 'powershell verify') {
        const examples = body.map((s) => s.trim()).filter(Boolean);
        if (!examples.length) throw Error('empty executable example');
        for (const line of examples) {
          runExample(line);
          executed.add(line);
        }
      } else if (/^(json|yaml|yml) (setup|runtime)$/.test(info)) {
        checkConfig(info.endsWith('setup') ? 'setup' : 'runtime', body.join('\n'), info.startsWith('json'));
        if (info.endsWith('setup')) setup = true;
        configs++;
      } else throw Error('unknown checked block');
    } catch (error) {
      failures.push(file + ':' + start + ': ' + (error instanceof Error ? error.message : String(error)));
    }
  }
  if (file === 'README.md' && executed.size < 2) failures.push('README.md: missing version or help check');
  if (file === 'packages/agent/docs/installation.md' && !setup) failures.push(file + ': missing setup check');
  return { configs, commands: executed.size, failures };
}
