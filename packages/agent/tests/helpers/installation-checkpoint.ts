import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFileSync } from 'node:fs';
import { runReconcileArtifacts } from '../../bin/reconcile-artifacts.ts';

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
  writeFileSync(path.join(root, output), JSON.stringify(checkpoint));
}
