import { decodeReleaseStateBytes } from '../../bin/local-release-artifacts.ts';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { runReconcileArtifacts } from '../../bin/reconcile-artifacts.ts';

import { verifyPairedInstallOwner } from '../../bin/recover-completed-source-report.ts';

function checkAdapterReceipt(root: string, sha256: string, state: ReturnType<typeof decodeReleaseStateBytes>) {
  const bin = path.join(root, 'Programs/vida-agent/bin');
  mkdirSync(bin, { recursive: true });
  const file = path.join(bin, 'installation.json');
  const install = { path: path.join(bin, 'vida-agent.exe'), sha256, path_added: true };
  delete state.install_started;
  delete state.path_command;
  state.status = 'awaiting_assurance';
  const host = { platform: 'win32', arch: 'x64', localData: () => root } as const;
  const verify = (journal = state) => verifyPairedInstallOwner(journal, install, 'owner mismatch', host);
  assert.throws(verify, /ENOENT|missing|unavailable|does not exist/);
  const receipt = JSON.stringify({ ...install, sha256: sha256.toLowerCase() });
  writeFileSync(file, receipt);
  verify();

  for (const invalid of [{ install_started: true }, { path_command: install.path }, { status: 'successful' as const }])
    assert.throws(() => verify({ ...state, ...invalid }), /owner mismatch/);
  assert.throws(
    () => verifyPairedInstallOwner(state, install, 'owner mismatch', { ...host, platform: 'linux' }),
    /owner mismatch/,
  );
  assert.throws(
    () => verifyPairedInstallOwner(state, install, 'owner mismatch', { ...host, localData: () => bin }),
    /Windows adapter receipt/,
  );

  const ordinary = { ...state };
  delete ordinary.install_basis;
  assert.throws(() => verify(ordinary), /owner mismatch/);

  for (const invalid of [
    receipt.replace('true', 'false'),
    receipt.replace('{', '{"path_added":false,'),
    JSON.stringify({ ...install, sha256: 'foreign' }),
    JSON.stringify({ ...install, extra: true }),
  ]) {
    writeFileSync(file, invalid);
    assert.throws(verify, /Windows adapter receipt/);
  }
}

export async function checkInstallationCheckpoint(
  root: string,
  manifest: string,
  update: { operation_id: string; installation_observation: { sha256: string } },
  output: string,
) {
  const ref = '.agent/work/current-install.json';
  const file = path.join(root, ref);
  const observation = update.installation_observation;
  const install = { ...observation, path_added: false, sha256: observation.sha256.toUpperCase() };

  const inspect = () =>
    runReconcileArtifacts([
      '--kind',
      'runtime-code',
      '--basis',
      'installation-checkpoint',
      '--mode',
      'inspect',
      '--project-root',
      root,
      '--repair-id',
      update.operation_id,
      '--successor-manifest',
      manifest,
      '--successor-install',
      ref,
    ]);

  writeFileSync(file, JSON.stringify({ ...install, path: path.join(root, 'wrong-native') }));
  await assert.rejects(inspect, /paired qualification/);
  writeFileSync(file, JSON.stringify(install));
  const checkpoint = await inspect();
  assert.deepEqual(checkpoint, { ...update, installation_observation: install });
  const journal = path.join(root, '.agent/work/agent-local-release', update.operation_id, 'release.json');
  const before = readFileSync(journal);

  try {
    const state = decodeReleaseStateBytes(before);
    checkAdapterReceipt(root, install.sha256, { ...state });
    delete state.path_command;
    writeFileSync(journal, JSON.stringify(state));
    await assert.rejects(inspect, /paired qualification/);
  } finally {
    writeFileSync(journal, before);
  }

  writeFileSync(path.join(root, output), JSON.stringify(checkpoint));
}
