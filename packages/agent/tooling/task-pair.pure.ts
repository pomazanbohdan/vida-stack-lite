const implementation = /^(?:packages\/agent\/(?:src|bin|tooling)|tooling\/agent)\/.+\.(?:[cm]?ts|tsx)$/u;
const suite = /^(?:packages\/agent\/tests|tests\/agent)\/.+\.(?:test|spec)\.(?:[cm]?ts|tsx)$/u;

export function requireTaskPair(delta: string, requireImplementation = false) {
  const fields = delta.split('\0');

  if (fields.pop() !== '' || fields.length % 2 !== 0) throw new Error('Incomplete staged task delta.');
  const removed = new Map<string, string>();
  const tests: { file: string; before: string; after: string }[] = [];
  const previous = new Map<string, string>();
  const sources: string[] = [];
  const retired: string[] = [];

  for (let i = 0; i < fields.length; i += 2) {
    const file = fields[i + 1];
    const match = /^:\d{6} \d{6} ([a-f0-9]+) ([a-f0-9]+) ([ADMT])$/u.exec(fields[i] ?? '');

    if (!file || !match) throw new Error('Invalid staged task delta.');
    const [, before, after, status] = match;

    if (!before || !after || before === after) continue;

    if (status === 'D' && suite.test(file)) removed.set(file, before);

    if (implementation.test(file)) {
      if (status === 'D') retired.push(file);
      else {
        sources.push(file);

        if (status !== 'A') previous.set(file, before);
      }
    }

    if (suite.test(file) && status !== 'D') tests.push({ file, before, after });
  }

  if (!sources.length && !retired.length) {
    if (requireImplementation) throw new Error('Stage one Agent implementation task before closeout.');

    if (!tests.length && !removed.size) return undefined;
  }

  const oldIds = new Set(removed.values());
  const changed = tests.filter(({ after }) => !oldIds.has(after));

  if (!changed.length && (removed.size || retired.length))
    throw new Error('Stage the matching test architecture change for this Agent task:\n' + sources.join('\n'));

  return { sources, previous, retired, tests: changed, removed };
}
