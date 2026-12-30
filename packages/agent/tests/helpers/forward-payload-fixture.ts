import { fixtureSha256 as sha } from './fixture-sha256.ts';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { preparedFixture } from './documentation-policy-fixture.ts';

type Prepared = Awaited<ReturnType<typeof preparedFixture>>;

type Fixture = Pick<Prepared['f'], 'root' | 'put' | 'bundle' | 'json' | 'policyPath'>;

export type PayloadFile = { path: string; size: number; sha256: string };

export const operation = 'fixture-admitted-forward';
export const base = '.agent/cutover/' + operation;
export const manifestName = 'vida-agent-payload.manifest.v1.json';

export function stagePayload({ f, targetPolicy }: { f: Fixture; targetPolicy: string }) {
  const payload = path.join(f.root, 'admitted-source');
  const bundle = path.join(payload, 'vida-agent');
  mkdirSync(payload);
  cpSync(f.bundle, bundle, {
    recursive: true,
    filter: (file) =>
      !['node_modules', '.tmp', 'coverage'].includes(path.basename(file)) &&
      !/^\..+\.cas\.lock(?:\.|$)/u.test(path.basename(file)),
  });
  // This private test payload uses current source; its synthetic review tuple is setup only.

  for (const file of ['bin/forward-candidate-admission.ts', 'bin/documentation-policy-transition.ts'])
    writeFileSync(path.join(bundle, file), readFileSync(path.join(f.bundle, file)));
  const installedDeps = path.join(f.bundle, 'node_modules');
  const payloadDeps = path.join(f.root, 'node_modules');
  mkdirSync(payloadDeps);

  for (const entry of readdirSync(installedDeps, { withFileTypes: true })) {
    if (entry.isDirectory() || entry.isSymbolicLink())
      symlinkSync(path.join(installedDeps, entry.name), path.join(payloadDeps, entry.name), 'junction');
    else cpSync(path.join(installedDeps, entry.name), path.join(payloadDeps, entry.name));
  }

  symlinkSync(installedDeps, path.join(f.root, 'vida-agent/node_modules'), 'junction');
  // The selected bundle owns both Source and extracted-package metadata.
  // Extracted Bun archives keep the frozen lock in the declared portable resource.
  const lock = existsSync(path.join(f.bundle, 'bun.lock')) ? 'bun.lock' : 'dist/portable/bun.lock';
  const lockBytes = readFileSync(path.join(f.bundle, lock));
  const pinBytes = readFileSync(path.join(f.bundle, '.bun-version'));
  f.put('vida-agent/bun.lock', lockBytes);
  f.put('vida-agent/.bun-version', pinBytes);
  writeFileSync(path.join(bundle, 'bun.lock'), lockBytes);
  writeFileSync(path.join(bundle, '.bun-version'), pinBytes);
  const target = path.join(payload, f.policyPath);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, targetPolicy);
  const alternate = 'docs/agent-instructions/alternate-policy.json';
  writeFileSync(path.join(payload, alternate), targetPolicy);
  const files: PayloadFile[] = [];

  const walk = (relative = ''): void => {
    for (const item of readdirSync(path.join(payload, relative), { withFileTypes: true })) {
      const file = relative ? relative + '/' + item.name : item.name;

      if (item.isDirectory()) walk(file);
      else {
        const bytes = readFileSync(path.join(payload, file));
        files.push({ path: file, size: bytes.length, sha256: sha(bytes) });
      }
    }
  };

  walk();
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  return { bundle, payload, alternate, files };
}

// Rebuild the complete review chain after changing an import, so only the closure itself can deny admission.
export function sealPayload(f: Fixture, payload: string, files: PayloadFile[], selected: Buffer, cutoff: string) {
  const manifest = f.json({ schema: 'VidaAgentPreparedPayload/v1', files, unresolved_integration_paths: [] });
  writeFileSync(path.join(payload, manifestName), manifest);

  const intent = {
    schema: 'VidaForwardUpdateMaintenance/v1',
    operation_id: operation,
    operator: 'fixture-operator',
    parent_generation: 'fixture-parent',
    parent_selector_sha256: sha(selected),
    parent_cutoff_sha256: sha(cutoff),
    old_payload_manifest_sha256: '1'.repeat(64),
    new_payload_manifest_sha256: sha(manifest),
    changed: [],
    preserved_mutable_outputs: [],
  };

  const intentBytes = f.json(intent);
  f.put(base + '/forward-intent.v1.json', intentBytes);
  f.put('.agent/cutover/fixture-parent/maintenance-lock.v1.json', intentBytes);

  const fingerprint = sha(intentBytes);

  const evidence = ['correctness', 'security', 'assurance'].map((kind) => {
    const actor = 'fixture-' + kind;
    const history = 'fixture-history-' + kind;

    const review = f.json({
      schema: 'VidaForwardReviewReceipt/v1',
      operation_id: operation,
      kind,
      actor,
      history_id: history,
      native_tool_ref: 'TEST SETUP ONLY ' + kind,
      sealed_fingerprint: fingerprint,
      fresh_blind: true,
      verdict: 'pass',
      scope_reviewed: 'complete',
    });

    const reverse = f.json({
      schema: 'VidaForwardReverseValidation/v1',
      operation_id: operation,
      kind,
      actor,
      history_id: history,
      sealed_fingerprint: fingerprint,
      review_sha256: sha(review),
      result: 'pass',
    });

    f.put(base + '/' + kind + '.json', review);
    f.put(base + '/' + kind + '-reverse.json', reverse);

    return {
      kind,
      path: base + '/' + kind + '.json',
      sha256: sha(review),
      reverse_path: base + '/' + kind + '-reverse.json',
      reverse_sha256: sha(reverse),
      status: 'passed',
    };
  });

  const authorization = f.json({
    schema: 'VidaForwardUpdateAuthorization/v1',
    operation_id: operation,
    operator: 'fixture-operator',
    outcome: 'approved',
    pointer: 'TEST SETUP ONLY',
    plan_sha256: fingerprint,
    evidence,
  });

  const authorizationPath = base + '/forward-authorization.v1.json';
  f.put(authorizationPath, authorization);

  return { authorizationPath, authorization, evidence };
}

export function prepareForwardCapture(root: string) {
  const put = (file: string, content: string | Uint8Array) => {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  };

  const f = {
    root,
    put,
    json: <T>(value: T) => JSON.stringify(value, null, 2) + '\n',
    policyPath: 'docs/agent-instructions/documentation-policy.v1.json',
    bundle: path.resolve(import.meta.dirname, '../..'),
  };

  const selector = f.json({
    schema: 'ActiveRuntimeSelector/v1',
    generation: 'fixture-parent',
    payload_manifest_sha256: '1'.repeat(64),
  });

  put('.agent/active-runtime-selector.v1.json', selector);
  put(base + '/forward-journal.v1.jsonl', '');
  put('vida-agent/package.json', readFileSync(path.join(f.bundle, 'package.json')));

  const { bundle, payload, files } = stagePayload({
    f,
    targetPolicy: readFileSync(path.join(root, f.policyPath), 'utf8'),
  });

  const cutoff = f.json({
    schema: 'VidaNewWorkCutoffWitness/v1',
    generation: 'fixture-parent',
    synthetic: 'TEST SETUP ONLY',
  });

  put('.agent/cutover/fixture-parent/cutoff-witness.json', cutoff);
  sealPayload(f, payload, files, Buffer.from(selector), cutoff);

  return { bundle, payload, put, json: f.json };
}
