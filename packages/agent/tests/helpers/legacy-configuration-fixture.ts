import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { initializationObservationContext } from '../../bin/init-core.ts';
import { expectReturned } from './expect-rejection.ts';

/** Render the v1 test inputs without publishing an initialization operation. */
export function writeLegacyConfigurationFixture(input: Parameters<typeof initializationObservationContext>[0]) {
  const initialization = expectReturned(() => initializationObservationContext(input));
  const config = expectReturned(initialization.defaultConfig);
  const configPath = path.join(input.projectRoot, 'agent-runtime.config.v1.yaml');
  const configText = JSON.stringify(config) + '\n';
  const policyPath = path.join(input.projectRoot, config.paths.defaults.documentation_policy_path);

  const policy = initialization
    .readPackageBytes('templates/documentation-policy.template.v1.json')
    .toString('utf8')
    .replaceAll('{{REPOSITORY}}', config.repository.repository_id)
    .replace('{{CREATED_AT}}', '1970-01-01T00:00:00.000Z');

  mkdirSync(path.dirname(policyPath), { recursive: true });
  writeFileSync(path.join(input.projectRoot, config.repository.policy), '# Fixture instructions\n');
  writeFileSync(path.join(input.projectRoot, config.repository.sidecar), '# Fixture source map\n');
  writeFileSync(configPath, configText);
  writeFileSync(policyPath, policy);

  return { config, configPath, configText };
}
