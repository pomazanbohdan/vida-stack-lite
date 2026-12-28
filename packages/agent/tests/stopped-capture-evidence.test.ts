import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  pinStoppedEvidence,
  requireStoppedSourceCaptureRequest,
  verifyStoppedSourceCaptureCurrent,
  readStoppedSourceCaptureBoundedFile,
} from '../src/config/run-boundary.ts';
import { fixture } from './helpers/stopped-capture-fixture.ts';
import { required } from './helpers/stopped-capture-contracts.ts';

test('stopped capture binds original terminal and event bytes across repeated checks', async () => {
  const f = await fixture({ readonlyPaths: ['AGENTS.md'] });

  try {
    const c = f.captureInput({ containedReviews: false, drift: true });
    const request = { workspace_id: f.workspace, ...c.operation };
    const input = requireStoppedSourceCaptureRequest(request, f.workspace);
    const candidate = input.candidateSnapshot;

    if (candidate.schema !== 'StoppedSourceDriftCandidate/v1') throw Error('Drift fixture expected');
    const change = required(candidate.external_changes[0], 'Original event');
    const pins = new Map<string, Buffer>();
    const verify = () => verifyStoppedSourceCaptureCurrent(f.root, input, false, pins);
    verify();
    verify();

    const authorization = 'authorization.json';
    writeFileSync(path.join(f.root, authorization), '{}');
    pinStoppedEvidence(pins, readStoppedSourceCaptureBoundedFile(f.root, authorization, 'path', 'bound'));
    verify();

    for (const ref of [input.terminalEvidence.observation_ref, change.event_ref, authorization]) {
      const file = path.join(f.root, ref);
      const bytes = readFileSync(file);
      writeFileSync(file, Buffer.concat([bytes, Buffer.from(' ')]));
      expect(verify).toThrow('Capture approved evidence changed');
      writeFileSync(file, bytes);
    }

    expect(pins.size).toBe(3);
    const changed = { ...candidate, external_changes: [{ ...change, before: change.current }] };
    expect(() =>
      verifyStoppedSourceCaptureCurrent(f.root, { ...input, candidateSnapshot: changed }, false, new Map()),
    ).toThrow('event binding differs');
    const inventory = candidate.terminal_inventory;
    const duplicate = { ...inventory, actors: [...inventory.actors, ...inventory.actors] };
    expect(() =>
      requireStoppedSourceCaptureRequest(
        { ...request, candidateSnapshot: { ...candidate, terminal_inventory: duplicate } },
        f.workspace,
      ),
    ).toThrow();
    const ref = change.event_ref;
    writeFileSync(path.join(f.root, ref), Buffer.from([34, 255, 34]));
    expect(() => readStoppedSourceCaptureBoundedFile(f.root, ref, 'path', 'bound')).toThrow('UTF-8');
  } finally {
    await f.close();
  }
});
