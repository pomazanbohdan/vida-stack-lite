import { expect } from 'bun:test';
import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { isPlainRecord } from '../../src/contracts/public-ingress.ts';
import { firstTicket, fixture, root, type MutableHostStateWrite } from './host-state-test-shared.ts';

export function currentConfigHostFixture(id = 'work', resource = 'file:src/task.ts'): MutableHostStateWrite {
  const seed = fixture(id, resource);
  const configDigest = runtimeConfigDigest(loadRuntimeConfig(root));
  const sourceRevision = '6'.repeat(64);
  seed.nextWork.binding.team_id = 'default-development';
  seed.nextWork.binding.config_digest = configDigest;
  seed.nextWork.lifecycle.config_binding.config_digest = configDigest;
  seed.nextWork.binding.work_source_revision = sourceRevision;
  seed.nextWork.lifecycle.source_revision = sourceRevision;
  firstTicket(seed.nextLedger).source_revision = sourceRevision;

  return seed;
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- malformed assignment authority fixtures are intentionally unvalidated; isPlainRecord guards before mutation.
export function stripFixtureAssignmentAuthority(value: unknown): void {
  if (!isPlainRecord(value)) throw new Error('Assignment authority preimage is not a record.');
  expect(Object.hasOwn(value, 'correction_generation')).toBe(true);
  expect(Object.hasOwn(value, 'correction_authorization')).toBe(true);
  Reflect.deleteProperty(value, 'correction_generation');
  Reflect.deleteProperty(value, 'correction_authorization');
}
