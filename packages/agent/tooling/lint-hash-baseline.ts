/**
 * Pattern-hash lint baseline (Phase 0, second ratchet layer).
 *
 * Native oxlint suppressions are count-based per (file, rule) and blind to
 * same-count swaps (fix one site + regress another = invisible). This
 * comparator keys findings by (relative file, rule, sha256 of the
 * normalized source snippet at the diagnostic span — oxlint byte offsets,
 * sliced from raw file bytes so keys are position-invariant) with multiset
 * semantics, so moved/renamed code hashes stable while genuinely new or
 * removed patterns surface.
 *
 * Usage:
 *   bun tooling/lint-hash-baseline.ts generate <lint.json> <baseline-out.json>
 *   bun tooling/lint-hash-baseline.ts check <lint.json> <baseline.json> [--strict-stale]
 *
 * <lint.json> is `oxlint --format=json` output (error severity only is
 * baselined; warnings are non-gating). Generate requires the native
 * suppressions file to be absent so findings are raw.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const AGENT_ROOT = path.join(import.meta.dir, '..');

interface Span {
  offset: number;
  length: number;
}

interface Diagnostic {
  code?: string;
  severity?: string;
  filename?: string;
  labels?: Array<{ span?: Span }>;
}

interface LintJson {
  diagnostics?: Diagnostic[];
}

interface BaselineEntry {
  count: number;
  owner?: string;
  until?: string;
}

interface BaselineFile {
  version: 1;
  generatedFrom: string;
  entries: Record<string, BaselineEntry>;
}

const KEYWORDS = new Set([
  'typeof',
  'new',
  'function',
  'return',
  'true',
  'false',
  'null',
  'undefined',
  'instanceof',
  'in',
  'of',
  'as',
  'satisfies',
  'await',
  'yield',
  'void',
  'delete',
]);

function sha8(s: string): string {
  return createHash('sha256').update(s).digest('hex').slice(0, 12);
}

/** Strip block/line comments (snippets are short; string-aware enough for spans). */
function stripComments(s: string): string {
  return s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
}

/**
 * Normalize a source snippet for hashing: collapse whitespace, mask
 * identifiers to `_` (except keywords), replace each string/template
 * literal with a content hash so distinct literals stay distinct.
 */
export function normalizeSnippet(raw: string): string {
  const s = stripComments(raw);
  let out = '';
  let i = 0;

  const pushSpace = (): void => {
    if (out.length > 0 && !out.endsWith(' ')) out += ' ';
  };

  while (i < s.length) {
    const c = s.charAt(i);

    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      let content = '';

      if (c === '`') {
        let depth = 0;

        while (j < s.length) {
          const ch = s.charAt(j);

          if (ch === '\\') {
            content += s[j + 1] ?? '';
            j += 2;
            continue;
          }

          if (ch === '$' && s[j + 1] === '{') {
            depth++;
            content += '${';
            j += 2;
            continue;
          }

          if (ch === '}' && depth > 0) {
            depth--;
            content += '}';
            j++;
            continue;
          }

          if (ch === '`' && depth === 0) break;
          content += ch;
          j++;
        }
      } else {
        while (j < s.length) {
          const ch = s.charAt(j);

          if (ch === '\\') {
            content += s[j + 1] ?? '';
            j += 2;
            continue;
          }

          if (ch === c) break;
          content += ch;
          j++;
        }
      }

      out += `"${sha8(content)}"`;
      i = j + 1;
      continue;
    }

    if (/\s/.test(c)) {
      pushSpace();
      i++;
      continue;
    }

    if (/[A-Za-z_$]/.test(c)) {
      let j = i;

      while (j < s.length && /[\w$]/.test(s.charAt(j))) j++;
      const w = s.slice(i, j);
      out += KEYWORDS.has(w) ? w : '_';
      i = j;
      continue;
    }

    if (/[0-9]/.test(c)) {
      let j = i;

      while (j < s.length && /[\w.]/.test(s.charAt(j))) j++;
      out += s.slice(i, j);
      i = j;
      continue;
    }

    out += c;
    i++;
  }

  return out.trim();
}

function loadLint(file: string): Diagnostic[] {
  const raw = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  // SAFETY: oxlint --format=json output is the tool's own contract; shape drift degrades to empty diagnostics via ?? below.
  const parsed = JSON.parse(raw) as LintJson;

  return (parsed.diagnostics ?? []).filter((d) => d.severity === 'error');
}

function buildMultiset(diags: Diagnostic[]): Map<string, number> {
  const cache = new Map<string, Buffer>();

  // oxlint reports diagnostic spans as BYTE offsets into the source file.
  // Slicing the utf8 string with char indexes shifts every snippet after the
  // first multibyte char (e.g. Cyrillic comments), producing position-fragile
  // fragment keys; slice the raw bytes so snippets are position-invariant.
  const readRel = (rel: string): Buffer => {
    const hit = cache.get(rel);

    if (hit !== undefined) return hit;
    const buf = readFileSync(path.join(AGENT_ROOT, rel));
    cache.set(rel, buf);

    return buf;
  };

  const map = new Map<string, number>();

  for (const d of diags) {
    const span = d.labels?.[0]?.span;

    if (!span || !d.filename || !d.code) continue;

    const snip = readRel(d.filename)
      .subarray(span.offset, span.offset + span.length)
      .toString('utf8');

    const key = `${d.filename}|${d.code}|${sha8(normalizeSnippet(snip))}`;
    map.set(key, (map.get(key) ?? 0) + 1);
  }

  return map;
}

function sortedEntries(map: Map<string, number>) {
  return Object.fromEntries([...map.keys()].sort().map((key) => [key, { count: map.get(key) ?? 0 }] as const));
}

if (import.meta.main) {
  const [mode, lintFile, baselineFile, ...flags] = process.argv.slice(2);

  if ((mode !== 'generate' && mode !== 'check') || !lintFile || !baselineFile) {
    console.error('usage: lint-hash-baseline.ts generate|check <lint.json> <baseline.json> [--strict-stale]');
    process.exit(2);
  }

  const diags = loadLint(lintFile);
  const current = buildMultiset(diags);

  if (mode === 'generate') {
    const baseline: BaselineFile = {
      version: 1,
      generatedFrom: `oxlint json ${new Date().toISOString().slice(0, 10)} errors=${diags.length}`,
      entries: sortedEntries(current),
    };

    writeFileSync(baselineFile, JSON.stringify(baseline, null, 2) + '\n');
    const total = [...current.values()].reduce((a, b) => a + b, 0);
    console.log(`baseline written: keys=${current.size} total=${total} -> ${baselineFile}`);
  } else {
    // SAFETY: baseline file is generated by this tool's generate mode; entries consumed defensively via Object.entries below.
    const baseline = JSON.parse(readFileSync(baselineFile, 'utf8')) as BaselineFile;
    const base = new Map<string, number>();

    for (const [k, v] of Object.entries(baseline.entries)) base.set(k, v.count);

    let newCount = 0,
      staleCount = 0;

    const examples: string[] = [];

    for (const key of new Set([...base.keys(), ...current.keys()])) {
      const delta = (current.get(key) ?? 0) - (base.get(key) ?? 0);

      if (delta > 0) {
        newCount += delta;

        if (examples.length < 10) examples.push(`NEW x${delta} ${key}`);
      }

      if (delta < 0) {
        staleCount += -delta;

        if (examples.length < 10) examples.push(`STALE x${-delta} ${key}`);
      }
    }

    console.log(`check: errors=${diags.length} new=${newCount} stale=${staleCount}`);

    for (const e of examples) console.log(' ', e);
    const strictStale = flags.includes('--strict-stale');

    if (newCount > 0 || (strictStale && staleCount > 0)) process.exitCode = 1;
  }
}
