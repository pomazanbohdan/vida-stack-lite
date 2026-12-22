import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

export function treeSnapshot(directory: string) {
  const files: Array<[string, string]> = [];
  const directories: string[] = [];

  const visit = (current: string, relative = ''): void => {
    directories.push(relative);

    for (const entry of readdirSync(current, { withFileTypes: true }).sort((left, right) =>
      left.name.localeCompare(right.name),
    )) {
      const child = relative ? relative + '/' + entry.name : entry.name;

      if (entry.isDirectory()) visit(path.join(current, entry.name), child);
      else if (!/^worker\.sqlite(?:-wal|-shm|-journal)?$/.test(entry.name))
        files.push([child, readFileSync(path.join(current, entry.name)).toString('base64')]);
    }
  };

  visit(directory);

  return { files, directories };
}
