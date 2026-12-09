/**
 * Read-only audit reports over the canonical corpus.
 *
 * The converter stays the single writer of the corpus files; this module only
 * reads and reports. Every report is a set of counters plus named sections of
 * rows, so the CLI can render a bounded view of a large report
 * (packages/powers/scripts/audit.ts).
 *
 * The reports check the contracts the decisions state:
 *   - map:      the processing map and the instruction provenance agree (SR-66)
 *   - pairs:    an opposing pair is declared mutually and carries a theme tag (D12)
 *   - fidelity: an instruction body carries the donor's own text (D11)
 *   - specs:    a repair specification is consistent with the corpus (D11, D13)
 *   - finding-severity: an explicit Findings by severity section uses the D13 buckets (D13)
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parseFrontmatter } from '../skills/vp-mode/scripts/frontmatter.ts';
import { CatalogError } from '../skills/vp-mode/scripts/catalog.ts';
import { parseInstructionSpec } from './convert.ts';

export type SectionKind = 'finding' | 'info';
export type Section = { name: string; kind: SectionKind; rows: string[] };
export type Counter = { label: string; value: string };
export type Report = { command: string; counters: Counter[]; sections: Section[] };

export type ProvenanceView = { donor: string; license: string; revision: string; path: string };
export type InstructionView = {
  id: string;
  body: string;
  capabilityTags: string[];
  patternTags: string[];
  excludes: string[];
  requires: string[];
  revision: number;
  provenance: ProvenanceView[];
};
export type MapRecordView = {
  donor: string;
  path: string;
  status: string;
  instructionIds: string[];
  contributedSources: string[];
};
export type CorpusView = {
  root: string;
  instructions: Map<string, InstructionView>;
  mapRecords: Map<string, MapRecordView>;
  knownTags: Set<string>;
};
export type DonorClone = { donor: string; contentRoot: string; paths: string[]; relativePaths: Set<string> };
export type DonorClones = { available: boolean; note: string; donors: Map<string, DonorClone> };
export type Carrier = { donor: string; path: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

const PROVENANCE_PATTERN = /^donor=([^;]+); license=([^;]+); revision=([^;]+); path=(.+)$/;

function parseProvenanceLine(line: string): ProvenanceView | undefined {
  const match = PROVENANCE_PATTERN.exec(line.trim().replace(/^-\s*/, ''));
  if (match === null) return undefined;
  return {
    donor: (match[1] ?? '').trim(),
    license: (match[2] ?? '').trim(),
    revision: (match[3] ?? '').trim(),
    path: (match[4] ?? '').trim(),
  };
}

function readJsonFile(path: string): Record<string, unknown> {
  const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
  return isRecord(value) ? value : {};
}

/**
 * A source of the processing map is written `donor:path`, `donor::path` or as a
 * bare `path`; a claim of the instruction provenance is written `donor::path`.
 * A bare path belongs to the donor of the record that names it.
 */
function normalizeSource(source: string, donor: string): string {
  const separator = source.indexOf(':');
  if (separator < 0) return `${donor}::${source}`;
  return `${source.slice(0, separator)}::${source.slice(separator + 1)}`;
}

/**
 * The path of a source, without its donor.
 *
 * The donors ship the same file under several names, so a source of the map
 * and a claim of the provenance can name the same path under different
 * donors. The path alone says whether they are the same file.
 */
function sourcePath(source: string): string {
  const separator = source.indexOf(':');
  return separator < 0 ? source : source.slice(separator + 1);
}

/** The instruction set of a corpus root, with the frontmatter the reports read. */
export function loadCorpus(root: string): CorpusView {
  const instructions = new Map<string, InstructionView>();
  const instructionsRoot = join(root, 'instructions');
  for (const file of readdirSync(instructionsRoot).sort()) {
    if (!file.endsWith('.md')) continue;
    const raw = readFileSync(join(instructionsRoot, file), 'utf8');
    const { data, body } = parseFrontmatter(raw);
    if (data.schema === 'VPInstruction/v3') throw new Error(`audit-report does not support VPInstruction/v3: instructions/${file}`);
    const id = typeof data.instruction_id === 'string' ? data.instruction_id : file.replace(/\.md$/, '');
    const provenance = stringList(data.provenance)
      .map((line) => parseProvenanceLine(line))
      .filter((entry): entry is ProvenanceView => entry !== undefined);
    instructions.set(id, {
      id,
      body,
      capabilityTags: stringList(data.capability_tags),
      patternTags: stringList(data.pattern_tags),
      excludes: stringList(data.compatibility_excludes),
      requires: stringList(data.compatibility_requires),
      revision: typeof data.revision === 'number' ? data.revision : 0,
      provenance,
    });
  }

  const mapRecords = new Map<string, MapRecordView>();
  const map = readJsonFile(join(root, 'corpus-map.json'));
  if (map.schema !== 'VPCorpusMap/v1' && map.schema !== 'VPCorpusMap/v2' && map.schema !== 'VPCorpusMap/v3') {
    throw new Error(`audit-report does not support ${String(map.schema)}: corpus-map.json`);
  }
  const donors = isRecord(map.donors) ? map.donors : {};
  for (const [donorId, rawDonor] of Object.entries(donors)) {
    if (!isRecord(rawDonor)) continue;
    const files = isRecord(rawDonor.files) ? rawDonor.files : {};
    for (const [path, rawRecord] of Object.entries(files)) {
      if (!isRecord(rawRecord)) continue;
      mapRecords.set(`${donorId}::${path}`, {
        donor: donorId,
        path,
        status: typeof rawRecord.status === 'string' ? rawRecord.status : '',
        instructionIds: stringList(rawRecord.instruction_ids),
        contributedSources: stringList(rawRecord.contributed_sources),
      });
    }
  }

  const catalog = readJsonFile(join(root, 'catalog.json'));
  const dictionary = isRecord(catalog.tag_dictionary) ? catalog.tag_dictionary : {};
  const knownTags = new Set<string>();
  for (const dimension of ['capability', 'pattern']) {
    const entries = isRecord(dictionary[dimension]) ? dictionary[dimension] : {};
    for (const tag of Object.keys(entries)) knownTags.add(tag);
  }

  return { root, instructions, mapRecords, knownTags };
}

/** The pinned donor clones of a corpus root, as the manifest declares them. */
export function loadDonorClones(root: string): DonorClones {
  const manifestPath = join(root, 'donors.yaml');
  if (!existsSync(manifestPath)) {
    return { available: false, note: `no donor manifest at ${manifestPath}`, donors: new Map() };
  }
  const manifest = Bun.YAML.parse(readFileSync(manifestPath, 'utf8')) as unknown;
  if (!isRecord(manifest)) {
    return { available: false, note: 'the donor manifest is not an object', donors: new Map() };
  }
  const declared = typeof manifest.local_root === 'string' ? manifest.local_root : '';
  const localRoot = declared.startsWith('packages/powers/')
    ? resolve(root, '..', '..', declared)
    : resolve(root, declared);
  const donors = new Map<string, DonorClone>();
  const list = Array.isArray(manifest.donors) ? manifest.donors : [];
  for (const item of list) {
    if (!isRecord(item) || typeof item.id !== 'string') continue;
    const cloneRoot = resolve(localRoot, typeof item.local_path === 'string' ? item.local_path : '');
    const contentRoot = resolve(cloneRoot, typeof item.content_path === 'string' ? item.content_path : '');
    if (!existsSync(contentRoot)) continue;
    const paths: string[] = [];
    const visit = (directory: string): void => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        if (entry.name === '.git' || entry.name === 'node_modules') continue;
        const absolute = join(directory, entry.name);
        if (entry.isDirectory()) visit(absolute);
        else if (entry.isFile() && entry.name.endsWith('.md')) paths.push(absolute);
      }
    };
    visit(contentRoot);
    const relativePaths = new Set(paths.map((path) => relative(contentRoot, path).split('\\').join('/')));
    donors.set(item.id, { donor: item.id, contentRoot, paths, relativePaths });
  }
  if (donors.size === 0) {
    return { available: false, note: `no pinned donor clone under ${localRoot}`, donors };
  }
  return { available: true, note: `${String(donors.size)} donor clones under ${localRoot}`, donors };
}

export function countFindings(report: Report): number {
  return report.sections
    .filter((section) => section.kind === 'finding')
    .reduce((total, section) => total + section.rows.length, 0);
}

/** The processing map and the instruction provenance must name each other. */
export function mapReport(corpus: CorpusView): Report {
  const claims = new Map<string, Set<string>>();
  for (const instruction of corpus.instructions.values()) {
    for (const source of instruction.provenance) {
      const key = `${source.donor}::${source.path}`;
      const ids = claims.get(key) ?? new Set<string>();
      ids.add(instruction.id);
      claims.set(key, ids);
    }
  }

  const withoutRecord: string[] = [];
  const notListed: string[] = [];
  const rejectedButCited: string[] = [];
  const withoutClaim: string[] = [];
  const mergedMismatch: string[] = [];

  for (const [key, ids] of claims) {
    const record = corpus.mapRecords.get(key);
    if (record === undefined) {
      withoutRecord.push(`${key} -> ${[...ids].sort().join(', ')}`);
      continue;
    }
    if (record.status === 'rejected') {
      rejectedButCited.push(`${key} -> ${[...ids].sort().join(', ')}`);
      continue;
    }
    for (const id of [...ids].sort()) {
      if (!record.instructionIds.includes(id)) notListed.push(`${key} -> ${id}`);
    }
  }

  for (const [key, record] of corpus.mapRecords) {
    if (record.status === 'rejected') continue;
    const ids = claims.get(key) ?? new Set<string>();
    for (const id of record.instructionIds) {
      if (!ids.has(id)) withoutClaim.push(`${key} -> ${id}`);
    }
    if (record.status === 'merged') {
      const target = record.instructionIds[0];
      const targetInstruction = target === undefined ? undefined : corpus.instructions.get(target);
      if (targetInstruction === undefined) {
        mergedMismatch.push(`${key} -> target ${String(target)} is unknown`);
        continue;
      }
      const carried = new Set(targetInstruction.provenance.map((source) => `${source.donor}::${source.path}`));
      const carriedPaths = new Set(targetInstruction.provenance.map((source) => source.path));
      const missing = record.contributedSources
        .filter((source) => !carried.has(normalizeSource(source, record.donor)))
        .filter((source) => !carriedPaths.has(sourcePath(source)))
        .map((source) => normalizeSource(source, record.donor));
      if (missing.length > 0) mergedMismatch.push(`${key} -> ${missing.join(', ')}`);
    }
  }

  const report: Report = {
    command: 'map',
    counters: [
      { label: 'instructions', value: String(corpus.instructions.size) },
      { label: 'provenance claims', value: String(claims.size) },
      { label: 'map records', value: String(corpus.mapRecords.size) },
    ],
    sections: [
      { name: 'claim-without-record', kind: 'finding', rows: withoutRecord.sort() },
      { name: 'record-without-claim', kind: 'finding', rows: withoutClaim.sort() },
      { name: 'claim-missing-from-record', kind: 'finding', rows: notListed.sort() },
      { name: 'rejected-but-cited', kind: 'finding', rows: rejectedButCited.sort() },
      { name: 'merged-source-mismatch', kind: 'finding', rows: mergedMismatch.sort() },
    ],
  };
  report.counters.push({ label: 'findings', value: String(countFindings(report)) });
  return report;
}

/**
 * An opposing pair is declared mutually and carries one shared theme tag (D12).
 *
 * Which tag is the pair's THEME is a judgement the decision record makes: D12
 * section 4 states that the record's table "lists every pair the corpus
 * currently declares" and names the theme tag of each. A carrier count cannot
 * decide it — the corpus names `migration-strategy`, carried by seven
 * instructions, as the theme of one pair. What the corpus itself can decide is
 * mechanical: the pair is declared in both directions, the two sides share a
 * pattern tag, and the record's table agrees with the corpus.
 */
export function pairsReport(corpus: CorpusView): Report {
  const carriers = new Map<string, number>();
  for (const instruction of corpus.instructions.values()) {
    for (const tag of instruction.patternTags) carriers.set(tag, (carriers.get(tag) ?? 0) + 1);
  }

  const pairs = new Map<string, { a: string; b: string; mutual: boolean; shared: string[] }>();
  for (const instruction of corpus.instructions.values()) {
    for (const other of instruction.excludes) {
      const [a, b] = [instruction.id, other].sort();
      if (a === undefined || b === undefined) continue;
      const mutual = instruction.excludes.includes(other)
        && (corpus.instructions.get(other)?.excludes.includes(instruction.id) ?? false);
      const left = corpus.instructions.get(a);
      const right = corpus.instructions.get(b);
      const shared = (left?.patternTags ?? []).filter((tag) => (right?.patternTags ?? []).includes(tag));
      pairs.set(`${a}|${b}`, { a, b, mutual, shared });
    }
  }

  const rows: string[] = [];
  const oneWay: string[] = [];
  const withoutTheme: string[] = [];
  for (const entry of [...pairs.values()].sort((left, right) => {
    if (left.a !== right.a) return left.a < right.a ? -1 : 1;
    return left.b < right.b ? -1 : 1;
  })) {
    const sharedText = entry.shared.length === 0
      ? 'NONE'
      : entry.shared.map((tag) => `${tag}(${String(carriers.get(tag) ?? 0)})`).join(', ');
    rows.push(`${entry.mutual ? 'mutual' : 'ONE-WAY'} ${entry.a} <-> ${entry.b} | shared: ${sharedText}`);
    if (!entry.mutual) oneWay.push(`${entry.a} <-> ${entry.b}`);
    if (entry.shared.length === 0) withoutTheme.push(`${entry.a} <-> ${entry.b}`);
  }

  const report: Report = {
    command: 'pairs',
    counters: [
      { label: 'instructions', value: String(corpus.instructions.size) },
      { label: 'declared pairs', value: String(pairs.size) },
      { label: 'mutual pairs', value: String([...pairs.values()].filter((entry) => entry.mutual).length) },
    ],
    sections: [
      { name: 'one-way', kind: 'finding', rows: oneWay.sort() },
      { name: 'without-theme-tag', kind: 'finding', rows: withoutTheme.sort() },
      { name: 'pair', kind: 'info', rows },
    ],
  };
  report.counters.push({ label: 'findings', value: String(countFindings(report)) });
  return report;
}

/**
 * The pairs the D12 decision record's table lists, with the theme tag it
 * names for each.
 *
 * D12 section 4 states that the table "lists every pair the corpus currently
 * declares — it is regenerated from the instructions, so a pair that is added
 * or removed is visible here". The table is therefore the record of which tag
 * is a pair's theme, and the corpus can check that it agrees.
 */
export type DeclaredPair = { a: string; b: string; theme: string[] };

export function readDeclaredPairs(decisionRecord: string): DeclaredPair[] {
  const pairs: DeclaredPair[] = [];
  for (const line of readFileSync(decisionRecord, 'utf8').split('\n')) {
    const match = /^\| `([^`]+)` . `([^`]+)` \| ([^|]+) \|$/.exec(line);
    if (match === null) continue;
    const a = (match[1] ?? '').trim();
    const b = (match[2] ?? '').trim();
    const theme = (match[3] ?? '').split(',').map((tag) => tag.trim().replace(/`/g, '')).filter(Boolean);
    pairs.push({ a, b, theme });
  }
  return pairs;
}

/**
 * The declared pairs of the corpus and the pairs the decision record lists.
 *
 * A pair that the corpus declares and the record does not list is a pair the
 * record is missing; a pair the record lists and the corpus does not declare
 * is a pair the corpus lost. A theme tag the record names that the two sides
 * do not share is a theme the corpus does not carry.
 */
/**
 * The rows of the pair table, regenerated from the corpus.
 *
 * D12 section 4: "The table lists every pair the corpus currently declares —
 * it is regenerated from the instructions." The dedicated theme tag of a pair
 * is listed first; the other shared tag, where there is one, is a topic tag.
 */
export function pairTableRows(corpus: CorpusView): string[] {
  const carriers = new Map<string, number>();
  for (const instruction of corpus.instructions.values()) {
    for (const tag of instruction.patternTags) carriers.set(tag, (carriers.get(tag) ?? 0) + 1);
  }
  const pairs = new Map<string, { a: string; b: string }>();
  for (const instruction of corpus.instructions.values()) {
    for (const other of instruction.excludes) {
      const [a, b] = [instruction.id, other].sort();
      if (a === undefined || b === undefined) continue;
      pairs.set(`${a}|${b}`, { a, b });
    }
  }
  return [...pairs.values()].sort((left, right) => (left.a < right.a ? -1 : 1)).map((pair) => {
    const left = corpus.instructions.get(pair.a);
    const right = corpus.instructions.get(pair.b);
    const shared = [...(left?.patternTags ?? [])].filter((tag) => (right?.patternTags ?? []).includes(tag));
    const ordered = [...shared].sort((first, second) => {
      const firstCarriers = carriers.get(first) ?? 0;
      const secondCarriers = carriers.get(second) ?? 0;
      if (firstCarriers !== secondCarriers) return firstCarriers - secondCarriers;
      return first < second ? -1 : 1;
    });
    return `| \`${pair.a}\` ↔ \`${pair.b}\` | ${ordered.map((tag) => `\`${tag}\``).join(', ')} |`;
  });
}

export function pairAgreementReport(corpus: CorpusView, decisionRecord: string): Report {
  const declared = new Map<string, string[]>();
  for (const instruction of corpus.instructions.values()) {
    for (const other of instruction.excludes) {
      const [a, b] = [instruction.id, other].sort();
      if (a === undefined || b === undefined) continue;
      const left = corpus.instructions.get(a);
      const right = corpus.instructions.get(b);
      const shared = (left?.patternTags ?? []).filter((tag) => (right?.patternTags ?? []).includes(tag));
      declared.set(`${a}|${b}`, shared);
    }
  }
  const listed = readDeclaredPairs(decisionRecord);
  const listedKeys = new Set(listed.map((pair) => [pair.a, pair.b].sort().join('|')));

  const notListed: string[] = [];
  const notDeclared: string[] = [];
  const themeNotShared: string[] = [];
  for (const key of declared.keys()) if (!listedKeys.has(key)) notListed.push(key.split('|').join(' <-> '));
  for (const pair of listed) {
    const key = [pair.a, pair.b].sort().join('|');
    const shared = declared.get(key);
    if (shared === undefined) { notDeclared.push(`${pair.a} <-> ${pair.b}`); continue; }
    for (const theme of pair.theme) {
      if (!shared.includes(theme)) themeNotShared.push(`${pair.a} <-> ${pair.b} | the record names ${theme}, the sides do not share it`);
    }
  }

  const report: Report = {
    command: 'pair-agreement',
    counters: [
      { label: 'pairs the corpus declares', value: String(declared.size) },
      { label: 'pairs the record lists', value: String(listed.length) },
    ],
    sections: [
      { name: 'declared-but-not-listed', kind: 'finding', rows: notListed.sort() },
      { name: 'listed-but-not-declared', kind: 'finding', rows: notDeclared.sort() },
      { name: 'theme-not-shared', kind: 'finding', rows: themeNotShared.sort() },
    ],
  };
  report.counters.push({ label: 'findings', value: String(countFindings(report)) });
  return report;
}

export const tokenize = (text: string): string[] => text.toLowerCase().match(/[a-z0-9_]+/g) ?? [];

/**
 * An index over the token stream of every donor file.
 *
 * The stream of a file is its tokens, so a donor paragraph and a corpus line
 * that quotes it are the same token sequence. The index maps every token to
 * the positions where it occurs; a probe is a hit when one of those positions
 * starts the whole probe. The index makes the search cheap, the token list
 * makes the answer exact, and a probe is never matched across two files.
 *
 * Only the content of the declared donors is indexed — the files the donor
 * manifest names, not every Markdown file that happens to sit under the clone
 * directory.
 */
export type DonorFile = { donor: string; path: string; tokens: string[] };
export type DonorIndex = {
  files: DonorFile[];
  postings: Map<string, number[]>;
};

const POSITION_BITS = 20;
const POSITION_MASK = (1 << POSITION_BITS) - 1;

export function buildDonorIndex(clones: DonorClones, only?: Set<string>): DonorIndex {
  const files: DonorFile[] = [];
  const postings = new Map<string, number[]>();
  for (const clone of [...clones.donors.values()].sort((left, right) => (left.donor < right.donor ? -1 : 1))) {
    if (only !== undefined && !only.has(clone.donor)) continue;
    for (const path of clone.paths) {
      const tokens = tokenize(readFileSync(path, 'utf8'));
      if (tokens.length === 0) continue;
      const fileId = files.length;
      files.push({
        donor: clone.donor,
        path: relative(clone.contentRoot, path).split('\\').join('/'),
        tokens,
      });
      for (let index = 0; index < tokens.length; index += 1) {
        const word = tokens[index] as string;
        const positions = postings.get(word) ?? [];
        positions.push((fileId << POSITION_BITS) | (index & POSITION_MASK));
        postings.set(word, positions);
      }
    }
  }
  return { files, postings };
}

/** The donor file whose own text carries the probe, if there is one. */
export function carrierOf(index: DonorIndex, probe: string): Carrier | undefined {
  const words = probe.split(' ').filter((word) => word !== '');
  if (words.length === 0) return undefined;
  // The rarest word of the probe anchors the search: its positions are few, and
  // each one gives the place where the probe would start.
  let anchor = 0;
  let positions: number[] = [];
  for (let word = 0; word < words.length; word += 1) {
    const occurrences = index.postings.get(words[word] as string) ?? [];
    if (positions.length === 0 || occurrences.length < positions.length) {
      anchor = word;
      positions = occurrences;
    }
    if (positions.length === 0) return undefined;
  }
  for (const packed of positions) {
    const fileId = packed >>> POSITION_BITS;
    const offset = (packed & POSITION_MASK) - anchor;
    if (offset < 0) continue;
    const file = index.files[fileId];
    if (file === undefined) continue;
    let matches = true;
    for (let step = 0; step < words.length; step += 1) {
      if (file.tokens[offset + step] !== words[step]) { matches = false; break; }
    }
    if (matches) return { donor: file.donor, path: file.path };
  }
  return undefined;
}

/** An instruction body carries the donor's own text (D11). */
export function fidelityReport(corpus: CorpusView, clones: DonorClones, only?: string): Report {
  const report: Report = {
    command: 'fidelity',
    counters: [
      { label: 'instructions', value: String(corpus.instructions.size) },
      { label: 'donor clones', value: clones.available ? clones.note : 'unavailable' },
    ],
    sections: [
      { name: 'divergent-line', kind: 'finding', rows: [] },
      { name: 'instruction', kind: 'info', rows: [] },
    ],
  };
  if (!clones.available) {
    report.counters.push({ label: 'findings', value: '0' });
    return report;
  }
  const index = buildDonorIndex(clones);
  const divergent: string[] = [];
  const perInstruction: string[] = [];
  let checked = 0;
  let faithful = 0;
  for (const instruction of corpus.instructions.values()) {
    if (only !== undefined && instruction.id !== only) continue;
    let instructionFaithful = 0;
    let instructionChecked = 0;
    for (const line of instruction.body.split('\n')) {
      if (line.trimStart().startsWith('#')) continue;
      const probe = tokenize(line).join(' ');
      if (probe.split(' ').filter((word) => word !== '').length < 6) continue;
      instructionChecked += 1;
      checked += 1;
      const carrier = carrierOf(index, probe);
      if (carrier === undefined) divergent.push(`${instruction.id} | ${line.slice(0, 160)}`);
      else { faithful += 1; instructionFaithful += 1; }
    }
    perInstruction.push(`${String(instructionFaithful)}/${String(instructionChecked)} ${instruction.id}`);
  }
  report.sections[0]?.rows.push(...divergent.sort());
  report.sections[1]?.rows.push(...perInstruction.sort());
  report.counters.push({ label: 'body lines checked', value: String(checked) });
  report.counters.push({ label: 'token-faithful', value: String(faithful) });
  report.counters.push({ label: 'divergent', value: String(divergent.length) });
  report.counters.push({ label: 'findings', value: String(countFindings(report)) });
  return report;
}

/** A repair specification is consistent with the corpus it will be written into. */
export function specsReport(corpus: CorpusView, clones: DonorClones, files: string[]): Report {
  const problems: string[] = [];
  const accepted: string[] = [];
  const specs: { file: string; id: string; body: string; donors: Set<string> }[] = [];
  for (const file of files) {
    let value: unknown;
    try {
      value = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      problems.push(`${file} | the specification is not valid JSON: ${String(error)}`);
      continue;
    }
    let spec;
    try {
      spec = parseInstructionSpec(value, file);
    } catch (error) {
      problems.push(`${file} | ${error instanceof CatalogError ? error.message : String(error)}`);
      continue;
    }
    specs.push({
      file,
      id: spec.instruction_id,
      body: spec.body,
      donors: new Set(spec.provenance.map((source) => source.donor)),
    });
    const found: string[] = [];
    const current = corpus.instructions.get(spec.instruction_id);
    const firstLine = spec.body.split('\n')[0]?.trim() ?? '';
    if (firstLine !== `# ${spec.title}`) found.push('the H1 does not carry the title');
    if (current !== undefined && spec.revision !== current.revision + 1) {
      found.push(`revision ${String(spec.revision)} does not follow ${current.revision}`);
    }
    for (const tag of [...spec.capability_tags, ...spec.pattern_tags]) {
      if (!corpus.knownTags.has(tag)) found.push(`unknown tag ${tag}`);
    }
    for (const target of [...spec.compatibility_excludes, ...spec.compatibility_requires]) {
      if (target !== spec.instruction_id && !corpus.instructions.has(target)) {
        found.push(`unknown compatibility target ${target}`);
      }
    }
    for (const source of spec.provenance) {
      const clone = clones.donors.get(source.donor);
      if (clone === undefined) {
        found.push(`donor ${source.donor} has no pinned clone`);
        continue;
      }
      if (!clone.relativePaths.has(source.path)) {
        found.push(`${source.donor}::${source.path} is not in the pinned clone`);
      }
    }
    if (found.length === 0) accepted.push(`${spec.instruction_id} ${file}`);
    else for (const problem of found) problems.push(`${file} | ${problem}`);
  }

  const donors = new Set<string>();
  for (const spec of specs) for (const donor of spec.donors) donors.add(donor);
  const index = clones.available && donors.size > 0 ? buildDonorIndex(clones, donors) : undefined;
  if (index !== undefined) {
    for (const spec of specs) {
      for (const line of spec.body.split('\n')) {
        if (line.trimStart().startsWith('#')) continue;
        const probe = tokenize(line).join(' ');
        if (probe.split(' ').filter((word) => word !== '').length < 6) continue;
        if (carrierOf(index, probe) === undefined) {
          problems.push(`${spec.file} | the line is not the donor's text: ${line.slice(0, 120)}`);
        }
      }
    }
  }

  const report: Report = {
    command: 'specs',
    counters: [
      { label: 'specifications', value: String(files.length) },
      { label: 'accepted', value: String(accepted.length) },
    ],
    sections: [
      { name: 'problem', kind: 'finding', rows: problems.sort() },
      { name: 'accepted', kind: 'info', rows: accepted.sort() },
    ],
  };
  report.counters.push({ label: 'findings', value: String(countFindings(report)) });
  return report;
}

/**
 * The instruction-change report (SR-30, SR-68, AC-34).
 *
 * One explicit change-evidence JSON file binds the before/after instruction
 * ids and their declared SHA-256 digests, the declared risk
 * (low/medium/high), the declared semantic-change flag and the source and
 * assessment references. The report classifies the required acceptance gates:
 * low without a semantic change maps to auto-acceptance, medium maps to a
 * regression evaluation and an independent review, high maps to a human
 * confirmation. A semantic change under the same instruction id fails closed
 * regardless of the declared risk (SR-30: a behavior change is a new pattern
 * id), and missing, unknown or inconsistent evidence implies no acceptance.
 *
 * The classifier only reports the gates the evidence requires. It never
 * grants approval, never infers semantics from a text diff, never treats the
 * declared file hashes as human evidence, never mutates the corpus and never
 * persists a store. The digests are reported as declared bindings; this
 * report does not recompute them from the corpus sources.
 */
export type ChangeRisk = 'low' | 'medium' | 'high';
export type ChangeSide = { id: string; sha256: string };
export type ChangeEvidence = {
  before: ChangeSide;
  after: ChangeSide;
  risk: ChangeRisk;
  semanticChange: boolean;
  source: string;
  assessment: string;
};

const CHANGE_RISKS: readonly string[] = ['low', 'medium', 'high'];
const SHA256_PATTERN = /^[0-9a-f]{64}$/i;

/** The change evidence of one file, or the problems that keep it from binding. */
export function parseChangeEvidence(value: unknown, file: string): { evidence: ChangeEvidence | undefined; problems: string[] } {
  const problems: string[] = [];
  const fail = (message: string): void => {
    problems.push(`${file} | ${message}`);
  };
  if (!isRecord(value)) {
    fail('the change evidence is not a JSON object');
    return { evidence: undefined, problems };
  }
  const side = (key: 'before' | 'after'): ChangeSide | undefined => {
    const raw = value[key];
    if (!isRecord(raw)) {
      fail(`the ${key} binding is missing or is not an object`);
      return undefined;
    }
    const id = typeof raw.id === 'string' && raw.id.trim() !== '' ? raw.id : undefined;
    const sha256 = typeof raw.sha256 === 'string' && SHA256_PATTERN.test(raw.sha256) ? raw.sha256 : undefined;
    if (id === undefined) fail(`the ${key} binding has no instruction id`);
    if (sha256 === undefined) fail(`the ${key} binding has no SHA-256 digest`);
    return id === undefined || sha256 === undefined ? undefined : { id, sha256 };
  };
  const before = side('before');
  const after = side('after');
  const risk = typeof value.risk === 'string' && CHANGE_RISKS.includes(value.risk)
    ? (value.risk as ChangeRisk)
    : undefined;
  if (risk === undefined) fail('the risk is not one of low, medium, high');
  const semanticChange = typeof value.semantic_change === 'boolean' ? value.semantic_change : undefined;
  if (semanticChange === undefined) fail('the semantic-change flag is not a boolean');
  const source = typeof value.source === 'string' && value.source.trim() !== '' ? value.source : undefined;
  if (source === undefined) fail('the source reference is missing');
  const assessment = typeof value.assessment === 'string' && value.assessment.trim() !== '' ? value.assessment : undefined;
  if (assessment === undefined) fail('the assessment reference is missing');
  if (before === undefined || after === undefined || risk === undefined
    || semanticChange === undefined || source === undefined || assessment === undefined) {
    return { evidence: undefined, problems };
  }
  return { evidence: { before, after, risk, semanticChange, source, assessment }, problems };
}

/** The acceptance gates the declared risk and semantic flag require (SR-68). */
export function changeGates(evidence: ChangeEvidence): string[] {
  if (evidence.semanticChange) {
    return evidence.risk === 'high' ? ['human-confirmation'] : ['regression-evaluation', 'independent-review'];
  }
  if (evidence.risk === 'low') return ['auto-acceptance'];
  if (evidence.risk === 'medium') return ['regression-evaluation', 'independent-review'];
  return ['human-confirmation'];
}

/** The report of one change-evidence file; the live corpus is not needed. */
export function instructionChangeReport(file: string): Report {
  const problems: string[] = [];
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    problems.push(`${file} | the change evidence is not readable JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  const parsed = problems.length > 0 ? { evidence: undefined, problems } : parseChangeEvidence(value, file);
  const evidence = parsed.evidence;
  if (evidence !== undefined) {
    if (evidence.semanticChange && evidence.before.id === evidence.after.id) {
      parsed.problems.push(`${file} | a semantic change under the same instruction id ${evidence.before.id} fails closed (SR-30)`);
    }
    if (evidence.semanticChange && evidence.before.sha256 === evidence.after.sha256) {
      parsed.problems.push(`${file} | identical before/after digests declare a semantic change`);
    }
  }
  const evidenceRows = evidence === undefined ? [] : [
    `before ${evidence.before.id} sha256:${evidence.before.sha256} (declared)`,
    `after ${evidence.after.id} sha256:${evidence.after.sha256} (declared)`,
    `source: ${evidence.source}`,
    `assessment: ${evidence.assessment}`,
  ];
  const gates = evidence !== undefined && parsed.problems.length === 0 ? changeGates(evidence) : [];
  const report: Report = {
    command: 'instruction-change',
    counters: [
      { label: 'risk', value: evidence?.risk ?? 'unknown' },
      { label: 'semantic-change', value: evidence === undefined ? 'unknown' : evidence.semanticChange ? 'yes' : 'no' },
    ],
    sections: [
      { name: 'problem', kind: 'finding', rows: parsed.problems.sort() },
      { name: 'evidence', kind: 'info', rows: evidenceRows },
      { name: 'required-gate', kind: 'info', rows: gates },
    ],
  };
  report.counters.push({ label: 'findings', value: String(countFindings(report)) });
  return report;
}

/**
 * The finding-severity scan (D13, SR-78, AC-44).
 *
 * An explicit `Findings by severity` section has
 * immediate subheadings for the severity buckets — `Critical (n)`,
 * `Important (n)`, `Minor (n)`, or the combined
 * `Important (n) / Minor (n)` form. The scan enumerates the instruction
 * Markdown files directly, so v3 instruction families stay readable; it
 * skips fenced code. An immediate `Severity | Criteria | Action` table
 * under `Rate a performance finding by its impact` is also checked.
 * Noncanonical headings and table labels are reported with their paths and
 * lines. Risk, effort, status and donor `Severity:` fields stay outside this
 * gate. The `(n)` counts are the document's declared counts.
 */
const HEADING_PATTERN = /^(#{1,6})[ \t]+(.+?)[ \t]*$/;
const FENCE_PATTERN = /^[ \t]*(`{3,}|~{3,})/;
const SEVERITY_SECTION_TITLE = 'findings by severity';
const SEVERITY_BUCKET_PATTERN = /^(Critical|Important|Minor)\s*\(\s*(n|\d+)\s*\)$/i;
const SEVERITY_LABELS: Record<string, string> = { critical: 'Critical', important: 'Important', minor: 'Minor' };

type SeverityHeading = { line: number; level: number; text: string };

function visibleLines(lines: string[]): string[] {
  let fence: { marker: string; length: number } | undefined;
  return lines.map((raw) => {
    const fenceMatch = FENCE_PATTERN.exec(raw);
    if (fence !== undefined) {
      const run = fenceMatch?.[1] ?? '';
      if (run.startsWith(fence.marker) && run.length >= fence.length) fence = undefined;
      return '';
    }
    if (fenceMatch !== null) {
      const run = fenceMatch[1] ?? '';
      fence = { marker: run[0] ?? '`', length: run.length };
      return '';
    }
    return raw;
  });
}

function instructionHeadings(lines: string[]): SeverityHeading[] {
  const headings: SeverityHeading[] = [];
  for (const [index, raw] of lines.entries()) {
    const heading = HEADING_PATTERN.exec(raw);
    if (heading === null) continue;
    const text = (heading[2] ?? '').replace(/[ \t]+#+[ \t]*$/, '').trim();
    headings.push({ line: index + 1, level: (heading[1] ?? '').length, text });
  }
  return headings;
}

/** Reports finding-severity headings and the supported finding-impact table. */
export function findingSeverityReport(root: string): Report {
  const instructionsRoot = join(root, 'instructions');
  const files = readdirSync(instructionsRoot).filter((name) => name.endsWith('.md')).sort();
  const sectionRows: string[] = [];
  const bucketRows: string[] = [];
  const noncanonicalRows: string[] = [];
  const noncanonicalTableRows: string[] = [];
  const noncanonicalDeclarations: string[] = [];
  let sectionCount = 0;
  let bucketCount = 0;
  for (const file of files) {
    const lines = visibleLines(readFileSync(join(instructionsRoot, file), 'utf8').split('\n'));
    const headings = instructionHeadings(lines);
    for (const [index, heading] of headings.entries()) {
      const title = heading.text.toLowerCase();
      const endLine = headings[index + 1]?.line ?? lines.length;
      const tableHeader = title === 'rate a security finding by exploitability'
        ? /^\|\s*Severity\s*\|\s*Criteria\s*\|\s*Action\s*\|\s*$/i
        : title === 'label every finding and order it by leverage'
          ? /^\|\s*Prefix\s*\|\s*Meaning\s*\|\s*Author Action\s*\|\s*$/i : undefined;
      for (let row = heading.line; row < endLine; row += 1) {
        const line = lines[row] ?? '';
        if (tableHeader?.test(line) && /^\|\s*:?-{3,}:?\s*\|\s*:?-{3,}:?\s*\|\s*:?-{3,}:?\s*\|\s*$/.test(lines[row + 1] ?? '')) {
          for (let item = row + 2; item < endLine; item += 1) {
            const match = /^\|\s*\*\*([^*|]+)\*\*\s*\|\s*[^|]+\|\s*[^|]+\|\s*$/.exec(lines[item] ?? '');
            if (match === null) break;
            const raw = (match[1] ?? '').trim();
            const label = title.startsWith('label every') && raw.endsWith(':') ? raw.slice(0, -1) : raw;
            if ((title.startsWith('label every') && !raw.endsWith(':')) || !Object.hasOwn(SEVERITY_LABELS, label.toLowerCase())) noncanonicalTableRows.push(`instructions/${file}:${String(item + 1)} | ${label}`);
          }
        }
        const prd = title === 'review a requirements document dimension by dimension'
          ? /^- \*\*\[([^\]]*)\]\*\* \[Title\] \(§ location\) — \[Note\]\. \*Fix:\* \[suggested fix\]\.$/.exec(line) : null;
        const jsonContext = title === 'return findings in a fixed shape with no padding'
          && lines.slice(heading.line, row).includes('Return exactly this JSON in-context, never as a file');
        const json = jsonContext && /^\s*"severity"\s*:/.test(line);
        const malformedPrd = title === 'review a requirements document dimension by dimension'
          && line.startsWith('- **[') && line.includes('[Title] (§ location)');
        if (prd !== null || malformedPrd || json) {
          const value = prd?.[1] ?? /^\s*"severity": "([^"]*)",\s*$/.exec(line)?.[1];
          const labels = value?.split('|').map((label) => label.trim());
          if (labels === undefined || labels.length !== 3 || labels.some((label) => label === '')) {
            noncanonicalDeclarations.push(`instructions/${file}:${String(row + 1)} | (malformed)`);
          } else {
            for (const label of labels) if (!Object.hasOwn(SEVERITY_LABELS, label.toLowerCase())) noncanonicalDeclarations.push(`instructions/${file}:${String(row + 1)} | ${label}`);
          }
        }
      }
      if (heading.text.toLowerCase() === 'rate a performance finding by its impact'
        && /^\|\s*Severity\s*\|\s*Criteria\s*\|\s*Action\s*\|\s*$/i.test(lines[heading.line] ?? '')
        && /^\|\s*:?-{3,}:?\s*\|\s*:?-{3,}:?\s*\|\s*:?-{3,}:?\s*\|\s*$/.test(lines[heading.line + 1] ?? '')) {
        for (let row = heading.line + 2; row < lines.length; row += 1) {
          const match = /^\|\s*\*\*([^*|]+)\*\*\s*\|\s*[^|]+\|\s*[^|]+\|\s*$/.exec(lines[row] ?? '');
          if (match === null) break;
          const label = (match[1] ?? '').trim();
          if (!Object.hasOwn(SEVERITY_LABELS, label.toLowerCase())) {
            noncanonicalTableRows.push(`instructions/${file}:${String(row + 1)} | ${label}`);
          }
        }
      }
      if (heading.text.toLowerCase() !== SEVERITY_SECTION_TITLE) continue;
      sectionCount += 1;
      sectionRows.push(`instructions/${file}:${String(heading.line)}`);
      let end = headings.length;
      for (let next = index + 1; next < headings.length; next += 1) {
        if ((headings[next] as SeverityHeading).level <= heading.level) { end = next; break; }
      }
      for (let next = index + 1; next < end; next += 1) {
        const bucket = headings[next] as SeverityHeading;
        if (bucket.level !== heading.level + 1) continue;
        const buckets: { label: string; declared: string }[] = [];
        let canonical = true;
        for (const segment of bucket.text.split('/')) {
          const match = SEVERITY_BUCKET_PATTERN.exec(segment.trim());
          const label = match === null ? undefined : SEVERITY_LABELS[(match[1] ?? '').toLowerCase()];
          if (match === null || label === undefined) { canonical = false; break; }
          buckets.push({ label, declared: match[2] ?? '' });
        }
        if (!canonical) {
          noncanonicalRows.push(`instructions/${file}:${String(bucket.line)} | ${bucket.text}`);
          continue;
        }
        for (const entry of buckets) {
          bucketCount += 1;
          bucketRows.push(`instructions/${file}:${String(bucket.line)} | ${entry.label} declared=${entry.declared}`);
        }
      }
    }
  }
  const report: Report = {
    command: 'finding-severity',
    counters: [
      { label: 'instruction files scanned', value: String(files.length) },
      { label: 'findings-by-severity sections', value: String(sectionCount) },
      { label: 'severity buckets', value: String(bucketCount) },
    ],
    sections: [
      { name: 'section', kind: 'info', rows: sectionRows },
      { name: 'severity-bucket', kind: 'info', rows: bucketRows },
      { name: 'noncanonical-heading', kind: 'finding', rows: noncanonicalRows },
      { name: 'noncanonical-table-label', kind: 'finding', rows: noncanonicalTableRows },
      { name: 'noncanonical-declaration', kind: 'finding', rows: noncanonicalDeclarations },
    ],
  };
  report.counters.push({ label: 'findings', value: String(countFindings(report)) });
  return report;
}
