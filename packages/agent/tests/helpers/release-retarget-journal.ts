import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as releaseArtifacts from '../../bin/local-release-artifacts.ts';
import { parseReleaseState, saveReleaseState, releaseState } from '../../bin/local-release-artifacts.ts';
import { releaseDigest as sha, releaseJSON as json } from '../../src/config/local-release-artifacts-boundary.ts';
import type { CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import { type RetargetCase, operation, version, roots, folder } from './release-retarget-core.ts';
import { fixture } from './release-retarget-fixture.ts';

const journalCases: RetargetCase[] = [
  [
    'release state accepts supported JSON data and preserves its persisted representation',
    () => {
      const state = { schema: 'VidaLocalReleaseState/v1', operation_id: operation, version, status: 'running' };
      assert.equal(parseReleaseState(state), state);

      const root = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-'));
      roots.add(root);
      const file = path.join(root, 'release.json');
      writeFileSync(file, json(state));
      assert.deepEqual(releaseState(file), state);
    },
  ],
  [
    'release state rejects unsupported JSON data with the stable diagnostic',
    () => {
      const valid = { schema: 'VidaLocalReleaseState/v1', operation_id: operation, version, status: 'running' };

      const invalidStates: Array<[string, Record<string, CanonicalJsonValue>]> = [
        ['numeric version', { ...valid, version: 1 }],
        ['null version', { ...valid, version: null }],
        ['missing version', { schema: valid.schema, operation_id: valid.operation_id, status: valid.status }],
        ['malformed version', { ...valid, version: '1.2' }],
        ['invalid schema', { ...valid, schema: 'VidaLocalReleaseState/v2' }],
        ['invalid operation', { ...valid, operation_id: '../escape' }],
        ['invalid status', { ...valid, status: 'unknown' }],
        ['unknown key', { ...valid, unexpected: true }],
      ];

      for (const [label, state] of invalidStates) {
        assert.throws(() => parseReleaseState(state), { message: 'Local release: current state invalid' }, label);
      }
    },
  ],
  [
    'release state retains the initialized running worker source phase only in running journals',
    () => {
      const state = {
        schema: 'VidaLocalReleaseState/v1',
        operation_id: operation,
        version,
        status: 'running',
        pid: 123,
      };

      for (const launch_source_status of ['awaiting_assurance', 'qualified', 'packing', 'installing']) {
        const running = { ...state, launch_source_status };
        assert.deepEqual(parseReleaseState(JSON.parse(json(running))), running);
        assert.throws(() => parseReleaseState({ ...running, status: 'successful' }), /current state invalid/);
      }

      assert.deepEqual(parseReleaseState(state), state);

      for (const launch_source_status of ['running', 'packed', 'successful', 'failed', null, 1])
        assert.throws(() => parseReleaseState({ ...state, launch_source_status }), /current state invalid/);
    },
  ],
  [
    'release install basis rejects foreign, malformed and changed bindings',
    () => {
      const state = {
        schema: 'VidaLocalReleaseState/v1',
        operation_id: operation,
        version,
        status: 'awaiting_assurance',
      };

      for (const body of [
        {
          schema: 'VidaReleaseInstallBasis/v1',
          mode: 'ordinary',
          operation_id: operation,
          admission_sha256: 'a'.repeat(64),
          candidate_sha256: 'b'.repeat(64),
        },
        {
          schema: 'VidaReleaseInstallBasis/v1',
          mode: 'publication',
          operation_id: operation,
          intent_sha256: 'c'.repeat(64),
          formation_digest: 'd'.repeat(64),
        },
      ]) {
        const install_basis = { ...body, digest: sha(json(body)) };
        assert.deepEqual(parseReleaseState({ ...state, install_basis }).install_basis, install_basis);
        assert.throws(() =>
          parseReleaseState({ ...state, install_basis: { ...install_basis, operation_id: 'foreign' } }),
        );
        assert.throws(() =>
          parseReleaseState({ ...state, install_basis: { ...install_basis, digest: '0'.repeat(64) } }),
        );
        assert.throws(() => parseReleaseState({ ...state, install_basis: { ...install_basis, extra: true } }));
      }
    },
  ],
  [
    'release journal captured bytes use the same strict UTF-8 decoder',
    () => {
      const state = {
        schema: 'VidaLocalReleaseState/v1',
        operation_id: operation,
        version,
        status: 'awaiting_assurance',
      };

      const bytes = Buffer.from(json(state));
      assert.deepEqual(releaseArtifacts.decodeReleaseStateBytes(bytes), parseReleaseState(state));
      assert.throws(() =>
        releaseArtifacts.decodeReleaseStateBytes(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytes])),
      );
      assert.throws(() => releaseArtifacts.decodeReleaseStateBytes(Buffer.from([0xff])));
    },
  ],
  [
    'operation journal cannot drop or replace an established install basis',
    async () => {
      const value = await fixture();
      const file = path.join(value.root, folder, 'release.json');
      const state = releaseState(file);

      const body = {
        schema: 'VidaReleaseInstallBasis/v1',
        mode: 'ordinary',
        operation_id: operation,
        admission_sha256: 'a'.repeat(64),
        candidate_sha256: 'b'.repeat(64),
      };

      const basis = { ...body, digest: sha(json(body)) };
      const established = { ...state, install_basis: basis };
      saveReleaseState(file, established);
      const before = readFileSync(file);
      const entries = readdirSync(path.dirname(file)).sort();
      assert.throws(() => saveReleaseState(file, state), /install basis changed/);
      assert.throws(
        () => saveReleaseState(file, { ...state, install_basis: { ...basis, candidate_sha256: 'c'.repeat(64) } }),
        /install basis changed/,
      );

      const other = { ...body, operation_id: 'other' };

      const moved = {
        ...state,
        operation_id: other.operation_id,
        install_basis: { ...other, digest: sha(json(other)) },
      };

      for (const replacement of [state, moved]) {
        assert.throws(
          () => saveReleaseState(file, { ...established, toJSON: () => replacement }),
          /install basis changed/,
        );
      }

      assert.deepEqual(readdirSync(path.dirname(file)).sort(), entries);
      assert.deepEqual(readFileSync(file), before);
      let calls = 0;
      saveReleaseState(file, { ...established, toJSON: () => (++calls === 1 ? established : state) });
      assert.equal(calls, 1);
      assert.deepEqual(readFileSync(file), before);
    },
  ],
];

export { journalCases };
