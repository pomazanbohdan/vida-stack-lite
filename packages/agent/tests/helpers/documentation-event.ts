import { fixtureSha256 as digest } from './fixture-sha256.ts';

export function documentationEventFor(input: { work_id: string; source_revision: string }, actor: string) {
  return function event(
    event_id: string,
    operation: 'init' | 'delete' | 'finalize',
    document_id: string,
    before: string | Buffer,
    after: string,
    timestamp = new Date().toISOString(),
  ) {
    return {
      schema: 'DocumentationChangeEvent/v1',
      event_id,
      logical_edit_id: event_id,
      work_id: input.work_id,
      source_revision: input.source_revision,
      operation,
      document_id,
      path_before: operation === 'init' ? null : document_id,
      path_after: operation === 'delete' ? null : document_id,
      before_sha256: operation === 'init' ? '0'.repeat(64) : digest(before),
      after_sha256: operation === 'delete' ? '0'.repeat(64) : digest(after),
      actor,
      pointer: 'test:' + event_id,
      timestamp,
    };
  };
}
