import type { TestCasePlan } from './coverage-test-cases.ts';

/** Decode captured text as UTF-8 before Bun consumes it; binary loaders retain the exact bytes. */
export function capturedModuleContents(bytes: Uint8Array, loader: Bun.Loader): string | Uint8Array {
  if (loader === 'file' || loader === 'napi' || loader === 'wasm') return bytes;

  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

export function coverageTestMarkerPrefix(runId: string): string {
  return '[vida-test-case:' + runId + ':';
}

/** The original title expression is evaluated once, at its original line. */
export function labelCoverageTestCases(source: string, runId: string, plan: TestCasePlan): string {
  const parts: string[] = [];
  let offset = 0;

  for (const site of plan.sites) {
    const { title_start: start, title_end: end } = site;

    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < offset ||
      end <= start ||
      end > source.length
    )
      throw new Error('Invalid captured test title range: ' + plan.path);
    const prefix = JSON.stringify(coverageTestMarkerPrefix(runId) + site.id + '] ');
    parts.push(
      source.slice(offset, start),
      '((title) => typeof title === "string" ? ' + prefix + ' + title : title)(',
      source.slice(start, end),
      ')',
    );
    offset = end;
  }

  return parts.length ? parts.join('') + source.slice(offset) : source;
}
