import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { instructionSections } from '../../packages/agent/bin/instruction-sections.ts';
import { cliMetadataResult } from '../../packages/agent/bin/cli-metadata.ts';
import { cliCommandNames, parseInitArguments } from '../../packages/agent/bin/cli-command-contracts.ts';
import { markdownText } from './check-documentation.ts';

type Option = { name: string; arity: number; modes?: string[]; required?: boolean; values?: string[] };
type Help = { options?: Option[]; modes?: string[] };

export function argumentErrors(command: string, args: string[]) {
  if (!cliCommandNames.includes(command)) return ['unknown command ' + command];
  if (!args.length) return command === 'instructions' ? ['missing --path'] : [];
  const help = cliMetadataResult([command, '--help'], { name: 'vida-agent' }) as Help;
  if (args[0] === '--help')
    return args.length === 1 || (args.length === 2 && help.modes?.includes(args[1]!)) ? [] : ['invalid help selector'];
  const mode = args[0]!.startsWith('-') ? undefined : args[0];
  const errors: string[] = [];
  if (mode && !help.modes?.includes(mode)) return ['unexpected argument ' + mode];
  const selector = command === 'run' && help.modes?.includes(args[0]!) ? args[0] : undefined;
  const detail = selector ? (cliMetadataResult([command, '--help', selector], {}) as Help) : help;
  const options = new Map((detail.options ?? []).map((o) => [o.name, o]));
  if (selector?.startsWith('--')) options.set(selector, { name: selector, arity: 1, values: ['true'] });
  const seen = new Set<string>();
  for (let i = mode ? 1 : 0; i < args.length; i++) {
    const flag = args[i]!;
    const option = options.get(flag);
    if (!option || (mode && option.modes && !option.modes.includes(mode))) {
      errors.push('unexpected argument ' + flag);
      continue;
    }
    seen.add(flag);
    if (option.arity === 1) {
      if (!args[i + 1] || args[i + 1]!.startsWith('--')) errors.push('missing value for ' + flag);
      else {
        const value = args[++i]!.replace(/^['"]|['"]$/g, '');
        if (option.values?.length && !value.split('|').every((v) => option.values!.includes(v)))
          errors.push('invalid value for ' + flag);
      }
    }
  }
  for (const option of options.values())
    if (option.required === true && !seen.has(option.name)) errors.push('missing ' + option.name);
  if (command === 'init' && !errors.length && !parseInitArguments(args)) errors.push('invalid init arguments');
  return errors;
}

export function contextLimits(root: string, base: string) {
  if (!/^(?:HEAD|[a-f0-9]{40})$/.test(base)) throw Error('Invalid documentation base');
  const rows = execFileSync('git', ['ls-tree', '-rlz', base, '--', 'AGENTS.md', '.agents/skills'], {
    cwd: root,
    encoding: 'utf8',
  });
  const limits = new Map<string, number>();
  for (const row of rows.split('\0')) {
    const [meta, file] = row.split('\t');
    if (file && !file.startsWith('.agents/skills/vp-mode/') && file.endsWith('.md'))
      limits.set(file, Number(meta!.trim().split(/\s+/).pop()));
  }
  return limits;
}

export function symbolIndex(root: string, files: readonly string[]) {
  const names = new Set<string>();
  for (const file of files) {
    if (!/^(?:packages\/(?:agent|codex)\/(?:src|bin|tooling)|tooling\/agent)\/.*\.ts$/.test(file)) continue;
    const source = readFileSync(path.join(root, file), 'utf8');
    for (const m of source.matchAll(
      /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:abstract\s+)?(?:function\*?|class|interface|enum|type|const)\s+([a-zA-Z_$][\w$]*)/gm,
    ))
      names.add(m[1]!);
  }
  return names;
}

export function instructionChecks(symbols: Set<string>, limits: Map<string, number>) {
  const owners = new Map<string, string>();
  const counts = { invocations: 0, symbols: 0, paragraphs: 0, budgets: 0, sections: 0, maxSectionBytes: 0 };
  const failures: string[] = [];
  function check(file: string, source: string) {
    if (/^packages\/agent\/instructions\/[^/]+\.md$/.test(file)) {
      const limit = 3072;
      for (const [slug, content] of instructionSections(source)) {
        const bytes = Buffer.byteLength(content);
        counts.sections++;
        counts.maxSectionBytes = Math.max(counts.maxSectionBytes, bytes);
        if (bytes > limit) failures.push(file + '#' + slug + ': section budget ' + bytes + ' > ' + limit + ' bytes');
      }
    }
    if (file === 'AGENTS.md' || file.startsWith('.agents/skills/')) {
      counts.budgets++;
      const size = Buffer.byteLength(source.replaceAll('\r\n', '\n'));
      const limit = limits.get(file) ?? 0;
      if (size > limit) failures.push(file + ': context budget ' + size + ' > ' + limit + ' bytes');
    }
    const prose = markdownText(source);
    if (file !== 'packages/agent/templates/AGENTS.template.md') {
      for (const block of prose.split(/\n\s*\n/)) {
        const key = block.trim().replace(/\s+/g, ' ');
        if (key.length < 120 || /^[#|<]/.test(key)) continue;
        counts.paragraphs++;
        const owner = owners.get(key);
        if (owner && owner !== file) failures.push(file + ': duplicate of ' + owner + ' — ' + key.slice(0, 55));
        else owners.set(key, file);
      }
    }
    for (const match of prose.matchAll(
      /(?:\b(?:function|type|interface|class|API|fn|функція|тип)\s+\x60([A-Za-z_$][\w$]*)\x60|\x60([A-Za-z_$][\w$]*)\(\)\x60)/gi,
    )) {
      const name = match[1] ?? match[2]!;
      if (/\bT3 $/.test(prose.slice(0, match.index))) continue;
      counts.symbols++;
      if (!symbols.has(name)) failures.push(file + ': unknown symbol ' + name);
    }
    const joined = source
      .replace(/\x60vida-agent [^\x60]+\x60/g, (s) => s.replace(/\r?\n/g, ' '))
      .replace(/(?:\\|\x60)\r?\n\s*(?=--)/g, ' ');
    for (const match of joined.matchAll(/(?:^\s*|\x60)vida-agent (--[\w-]+)/gm)) {
      if (match[1] !== '--help') failures.push(file + ': unknown global option ' + match[1]);
    }
    for (const m of joined.matchAll(/(?:^\s*|\x60)vida-agent ([\w-]+)([ \t]+[^\x60\r\n;&]+)/gm)) {
      const args = m[2]!.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
      counts.invocations++;
      for (const error of argumentErrors(m[1]!, args)) failures.push(file + ': ' + m[1] + ' ' + error);
    }
  }
  return { check, counts, failures };
}
