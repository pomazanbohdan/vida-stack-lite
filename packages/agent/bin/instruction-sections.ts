export function instructionSections(source: string) {
  const parts = source.replaceAll('\r\n', '\n').split(/(?=^##[ \t]+)/m);
  const sections = new Map<string, string>();

  for (const part of parts) {
    const heading = /^##[ \t]+(.+)$/m.exec(part)?.[1];

    if (!heading && !part.replace(/^# .+$/m, '').trim()) continue;

    const slug = heading
      ? heading
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
      : 'overview';

    if (!slug || slug === 'list' || sections.has(slug)) throw new Error('invalid or duplicate section: ' + slug);
    sections.set(slug, part.trim());
  }

  return sections;
}
