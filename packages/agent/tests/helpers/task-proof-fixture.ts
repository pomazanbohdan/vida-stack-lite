import type { StagedGitSnapshotContext } from '../../tooling/staged-git-snapshot.js';

export function snapshot(files: Record<string, string>, changed: string[]): StagedGitSnapshotContext {
  return {
    env: {},
    snapshotRoot: 'fixture',
    trackedFiles: Object.keys(files),
    stagedText: (file) => files[file],
    previousBlob: () => {
      throw new Error('unexpected prior revision');
    },
    stagedDelta: changed.map((file, index) => ':000000 100644 000 ' + (index + 1) + ' A\0' + file + '\0').join(''),
  };
}

export function report(files: readonly string[], passed: readonly string[], skipped: readonly string[] = []) {
  const counts = (n: number) =>
    `tests="${n * (passed.length + skipped.length)}" assertions="${n * passed.length}" failures="0" skipped="${n * skipped.length}" errors="0"`;

  const suites = files.map((file) => {
    const start = (name: string) => `<testcase file="${file}" name="${name}"`;
    const successes = passed.map((name) => start(name) + ' assertions="1"/>');
    const omissions = skipped.map((name) => start(name) + ' assertions="0"><skipped/></testcase>');

    return `<testsuite name="${file}" file="${file}" ${counts(1)}>${successes.join('')}${omissions.join('')}</testsuite>`;
  });

  return `<testsuites name="bun test" ${counts(files.length)}>${suites.join('')}</testsuites>`;
}
