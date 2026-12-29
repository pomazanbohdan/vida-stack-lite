import { cliCommandNames } from '../../packages/agent/bin/cli-command-contracts.ts';

export type DocContracts = {
  paths: ReadonlySet<string>;
  scripts: ReadonlySet<string>;
  versions: ReadonlyMap<string, string>;
};

export function checkExamples(file: string, source: string, contracts: DocContracts) {
  const failures: string[] = [];
  const counts = { paths: 0, commands: 0, versions: 0 };
  for (const [index, line] of source.split(/\r?\n/).entries()) {
    const fail = (message: string) => failures.push(file + ':' + (index + 1) + ': ' + message);
    for (const match of line.matchAll(/(?:^\s*|\x60|&&\s+|\$ )(vida-agent|bun run)\s+([\w][\w:.-]*)(?![\w:./-])/g)) {
      const name = match[2]!;
      if (match[1] === 'bun run' && /\.[cm]?[jt]s$/.test(name)) continue;
      counts.commands++;
      const known = match[1] === 'vida-agent' ? cliCommandNames.includes(name) : contracts.scripts.has(name);
      if (!known) fail('unknown command ' + match[0].trim());
    }
    if (file.startsWith('packages/agent/') || file.startsWith('.agents/skills/bun-test/')) {
      for (const match of line.matchAll(/(?:\s|\x60)(?:\.\/)?((?:tests|src|bin)\/[\w./-]+\.ts)(?=\x60|\s|$)/g)) {
        if (match[1]!.includes('...') || /\/FILE\.test\.ts$|^tests\/agent\//.test(match[1]!)) continue;
        if (line.includes(match[1] + '.bak')) continue;
        counts.paths++;
        if (!contracts.paths.has('packages/agent/' + match[1])) fail('unknown Agent path ' + match[1]);
      }
    }
    for (const match of line.matchAll(
      /(?:\x60|\bbun (?:run )?)((?:packages\/(?:agent|codex)|tooling\/agent|tests\/agent|\.codex|\.agents\/skills)\/[\w./-]+)(?=\x60|\s|$)/g,
    )) {
      const name = match[1]!.replace(/\/$/, '');
      if (name.startsWith('.agents/skills/vp-mode') || name.includes('...') || name.endsWith('/node_modules')) continue;
      counts.paths++;
      if (!contracts.paths.has(name)) fail('unknown repository path ' + name);
    }
    for (const match of line.matchAll(/\b([\w-]+)(?:@|\s+v?)(\d+\.\d+\.\d+)\b/gi)) {
      const name = match[1]!.toLowerCase();
      const pin = contracts.versions.get(name);
      if (!pin) continue;
      if (/(?:completed in [\d.]+ s on|retained WSL run on|On the qualified) $/i.test(line.slice(0, match.index)))
        continue;
      counts.versions++;
      if (pin !== match[2]) fail(match[0] + ' expected ' + pin);
    }
  }
  return { counts, failures };
}
