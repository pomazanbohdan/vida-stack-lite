import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, test as baseTest } from 'bun:test';
import { custody, roots } from './helpers/release-retarget-core.ts';
import { journalCases } from './helpers/release-retarget-journal.ts';
import { workerCases } from './helpers/release-retarget-worker.ts';
import { terminalCases } from './helpers/release-retarget-terminal.ts';
import { commandCases } from './helpers/release-retarget-command.ts';
import { admissionCases } from './helpers/release-retarget-admission.ts';
import { transportCases } from './helpers/release-retarget-transport.ts';
import { archiveCases } from './helpers/release-retarget-archive.ts';
import { zipCases } from './helpers/release-retarget-zip.ts';
import { sourceCases } from './helpers/release-retarget-source.ts';
import { bundleCases } from './helpers/release-retarget-bundle.ts';
import { ownershipCases } from './helpers/release-retarget-ownership.ts';
import { sealedCases } from './helpers/release-retarget-sealed.ts';
import { sdkCases } from './helpers/release-retarget-sdk.ts';
import { adapterCases } from './helpers/release-retarget-adapter.ts';
import {
  checkRetainedTerminalProof,
  checkRetainedQualifiedRetry,
  checkRetainedProof,
  checkRetainedHandoff,
  checkRetainedNegative,
  checkRetainedResume,
  checkRetainedPair,
} from './helpers/release-retarget-retained.ts';
import { qualificationCases } from './helpers/release-retarget-qualification.ts';
import { publicationCases } from './helpers/release-retarget-publication.ts';
import { publisherCases } from './helpers/release-retarget-publisher.ts';
import { recoveryCases } from './helpers/release-retarget-recovery.ts';
import { buildCases } from './helpers/release-retarget-build.ts';
import { approvalCases } from './helpers/release-retarget-approval.ts';
import { successorCases } from './helpers/release-retarget-successor.ts';
import { formationCases } from './helpers/release-retarget-formation.ts';

let activeCases = 0;

function test(name: string, execute: () => Promise<void> | void, timeout?: number): void {
  if (import.meta.url.endsWith('?paired-host-fixture')) return;

  return baseTest(
    name,
    async () => {
      assert.equal(custody.outcomeUnknown, false, 'Prior fixture outcome is UNKNOWN; no reuse');
      activeCases++;

      try {
        await execute();
      } finally {
        activeCases--;
      }
    },
    timeout,
  );
}

afterEach(() => {
  if (activeCases > 0) {
    custody.outcomeUnknown = true;
    console.error('UNKNOWN asynchronous fixture outcome; retain owned roots:', [...roots]);
  }

  if (custody.outcomeUnknown) return;

  for (const root of roots) {
    assert.equal(path.dirname(root), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith('vida-retarget-state-'));
    rmSync(root, { recursive: true, force: true });
  }

  roots.clear();
});

for (const cases of [
  journalCases,
  workerCases,
  terminalCases,
  commandCases,
  admissionCases,
  transportCases,
  archiveCases,
  zipCases,
  sourceCases,
  bundleCases,
  ownershipCases,
  sealedCases,
  sdkCases,
  adapterCases,
])
  for (const [title, run, timeout] of cases) test(title, run, timeout);

if (process.env.VIDA_RETAINED_PAIR_FIXTURE === 'terminal-proof')
  test('retained terminal pack proof rejects custody drift', checkRetainedTerminalProof, 60000);

if (process.env.VIDA_RETAINED_PAIR_FIXTURE === 'qualified-retry')
  test('retained terminal qualification retries exactly', checkRetainedQualifiedRetry, 60000);

if (process.env.VIDA_RETAINED_PAIR_FIXTURE === 'proof')
  test('retained terminal pack proof binds historical journal through retarget', checkRetainedProof, 60000);

if (process.env.VIDA_RETAINED_PAIR_FIXTURE === 'handoff')
  test('retained initialized pack handoff preserves historical custody', checkRetainedHandoff, 60000);

if (process.env.VIDA_RETAINED_PAIR_FIXTURE === 'negative')
  test('retained terminal SDK rejects unbound producer before intake', checkRetainedNegative, 60000);

if (process.env.VIDA_RETAINED_PAIR_FIXTURE === 'resume')
  test('retained terminal SDK resumes exact publication qualification', checkRetainedResume, 60000);

if (process.env.VIDA_RETAINED_PAIR_FIXTURE === '1')
  test('retained initialized terminal pack joins publication qualification', checkRetainedPair, 60000);

for (const cases of [
  qualificationCases,
  publicationCases,
  publisherCases,
  recoveryCases,
  buildCases,
  approvalCases,
  successorCases,
  formationCases,
])
  for (const [title, run, timeout] of cases) test(title, run, timeout);

export { readFixtureManifest, type PairedQualifiedFixture } from './helpers/release-retarget-paired.ts';

export { withPairedQualifiedFixture } from './helpers/release-retarget-host.ts';
