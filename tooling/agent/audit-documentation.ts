import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { checkDocumentation } from './check-documentation.ts';
import { checkExamples } from './documentation-examples.ts';
import { checkedBlocks, checkConfig } from './documentation-blocks.ts';
import { contextLimits, instructionChecks, symbolIndex } from './instruction-checks.ts';
import agent from '../../packages/agent/package.json' with { type: 'json' };
import repo from '../../package.json' with { type: 'json' };
import lock from '../../.codex/cloud-tooling.lock.json' with { type: 'json' };

export function auditDocumentation(selection?: readonly string[]) {
  const root = path.resolve(import.meta.dir, '../..');
  const files =
    selection ??
    execFileSync('git', ['ls-files', '-z', '--', '.', ':!packages/powers/**', ':!.agents/skills/vp-mode/**'], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    })
      .split('\0')
      .filter(Boolean);
  const paths = new Set<string>();
  for (const file of files) {
    if (!statSync(path.join(root, file), { throwIfNoEntry: false })) continue;
    for (let p = file; p !== '.'; p = path.posix.dirname(p)) paths.add(p);
  }
  const docs = files.filter((p) => /\.md[cx]?$/i.test(p));
  if (!docs.length) throw new Error('Empty documentation corpus');
  const report = checkDocumentation(root, docs, (p) => {
    const stat = statSync(p, { throwIfNoEntry: false });
    if (!stat) return undefined;
    return stat.isFile() && /\.md$/i.test(p) ? readFileSync(p, 'utf8') : '';
  });
  const bun = readFileSync(path.join(root, 'packages/agent/.bun-version'), 'utf8').trim();
  const versions = new Map(lock.tools.map((tool) => [tool.name.toLowerCase(), tool.version] as const));
  versions.set('bun', bun);
  versions.set('node', agent.engines.node);
  if (agent.engines.bun !== bun || agent.packageManager !== 'bun@' + bun)
    report.failures.push('packages/agent/package.json Bun pins disagree with .bun-version');
  const scripts = new Set([...Object.keys(repo.scripts), ...Object.keys(agent.scripts)]);
  const examples = { documents: 0, paths: 0, commands: 0, versions: 2 };
  const verified = { configs: 0, commands: 0 };
  if (!selection) {
    checkConfig('runtime', readFileSync(path.join(root, 'agent-runtime.config.v1.yaml'), 'utf8'));
    verified.configs++;
  }
  const rules = instructionChecks(
    symbolIndex(root, [...paths]),
    selection ? new Map() : contextLimits(root, process.env.DOCS_BASE || 'HEAD'),
  );
  for (const file of docs) {
    if (!paths.has(file)) continue;
    if (
      /^(?:docs\/(?:reports|research_notes|superpowers)\/|\.agent\/work\/|packages\/agent\/docs\/(?:research|plans|decisions)\/)/.test(
        file,
      )
    )
      continue;
    const source = readFileSync(path.join(root, file), 'utf8');
    const blocks = checkedBlocks(file, source);
    verified.commands += blocks.commands;
    verified.configs += blocks.configs;
    report.failures.push(...blocks.failures);
    rules.check(file, source);
    const result = checkExamples(file, source, { paths, scripts, versions });
    examples.documents++;
    examples.paths += result.counts.paths;
    examples.commands += result.counts.commands;
    examples.versions += result.counts.versions;
    report.failures.push(...result.failures);
  }
  report.failures.push(...rules.failures);
  return { ...report, examples, instructions: rules.counts, verified };
}

if (import.meta.main) {
  const cwd = path.resolve(import.meta.dir, '../..');
  const pin = lock.tools.find((tool) => tool.name === 'ast-grep')!.version;
  if (execFileSync('ast-grep', ['--version'], { cwd, encoding: 'utf8' }).trim() !== 'ast-grep ' + pin)
    throw Error('Expected ast-grep ' + pin);
  execFileSync('ast-grep', ['test'], { cwd, stdio: 'inherit' });
  execFileSync(
    'ast-grep',
    ['scan', 'packages/agent/src', 'packages/agent/bin', 'packages/agent/tooling', 'tooling/agent', 'packages/codex'],
    { cwd, stdio: 'inherit' },
  );
  const report = auditDocumentation();
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.failures.length ? 1 : 0;
}
