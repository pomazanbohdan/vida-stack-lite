import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadRuntimeConfig, type AgentRuntimeConfig } from '../../src/config/runtime-config.ts';
import { writeControlledRuntimeInitializationReceipt } from './controlled-runtime-initialization-fixture.ts';

const bundleRoot = path.resolve(import.meta.dirname, '../..');

export function prepareStagedRuntimeWitnessRepository(root: string): AgentRuntimeConfig {
  writeFileSync(
    path.join(root, 'agent-runtime.config.v1.yaml'),
    readFileSync(path.join(bundleRoot, 'templates/agent-runtime.config.template.v1.yaml'), 'utf8')
      .replaceAll('{{REPOSITORY}}', 'witness-repository')
      .replaceAll('{{REPOSITORY_PREFIX}}', 'WITNESSREPOSITORY')
      .replaceAll('{{PROJECT}}', 'sample')
      .replaceAll('{{PRODUCT_PREFIX}}', 'SAMPLE')
      .replaceAll('{{BUNDLE}}', 'vida-agent'),
  );
  writeFileSync(path.join(root, 'AGENT.sidecar.md'), 'Fixture map');
  mkdirSync(path.join(root, 'docs/agent-instructions'), { recursive: true });
  writeFileSync(path.join(root, 'docs/agent-instructions/documentation-policy.v1.json'), '{}');
  const config = loadRuntimeConfig(root);
  writeControlledRuntimeInitializationReceipt(root, config);

  return config;
}
