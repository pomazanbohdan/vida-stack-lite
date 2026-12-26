import path from 'node:path';
import { stageNativeRetargetCandidate, readNativeRetargetCandidate } from '../../bin/repair-release-retarget.ts';
import { runCommand } from '../../../../tooling/agent/release-local.ts';
import type { CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import { validateCIDeliveryObservation } from '../../../../tooling/agent/release-ci-evidence.ts';
import { validateNativeCIReceipts, validateNativeCIDenial } from '../../../../tooling/agent/native-ci-delivery.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';

type RetargetCase = [name: string, execute: () => Promise<void> | void, timeout?: number];

const custody = { outcomeUnknown: false };
const testFile = path.resolve(import.meta.dir, '../release-retarget-state.test.ts');

const roots = new Set<string>(),
  operation = 'local-original',
  version = '0.1.2';

const folder = '.agent/work/agent-local-release/' + operation;
const pending = '.agent/work/agent-local-release/pending.json';
const successful = '.agent/work/agent-local-release/successful.json';
const archive = '.tmp/releases/' + operation + '/vida-agent-0.1.2.tgz';

type RetargetFixture = {
  root: string;
  // Producer: the fixture() release.json literal below; every member is a JSON.parse-representable value and the
  // only mutation rewrites source_binding with a binding string.
  original: Record<string, CanonicalJsonValue>;
  oldBytes: Buffer;
  bytes: Buffer;
  input: { root: string; operation: string };
  stage: () => ReturnType<typeof stageNativeRetargetCandidate>;
};

type RetargetPlanFixture = {
  custody: Array<{ copy: string; path: string; sha256: string }>;
  // Producer: retargetPlan() reads the digest-bound plan.json behind isRetargetPlanFixture; parsed JSON members
  // are structural canonical values and the only mutation rewrites elapsed_ms with a number.
  release_after: Record<string, CanonicalJsonValue>;
  digest: string;
};

type NativeCandidateFixture = ReturnType<typeof readNativeRetargetCandidate>;

type NativeCIReceiptInput = Parameters<typeof validateNativeCIReceipts>[0];

type NativeCICandidate = NativeCIReceiptInput['candidate'];

type CIDeliveryObservationInput = Parameters<typeof validateCIDeliveryObservation>[0];

type CIDeliveryRequest = CIDeliveryObservationInput['request'];

type CIDeliveryCandidate = CIDeliveryObservationInput['candidate'];

type CIDeliveryObservation = CIDeliveryObservationInput['observation'];

type CIObservationInput = { request: CIDeliveryRequest; candidate: CIDeliveryCandidate };

type DenialExpectation = Parameters<typeof validateNativeCIDenial>[1];

type PackFile = { path: string; size: number };

type CommandReceipt = {
  command: string;
  args: string[];
  code: number | null;
  signal: string | null;
  elapsed_ms: number;
  stdout: string;
  stderr: string;
};

type RunCommandOptions = {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  log?: string;
  windowsVerbatimArguments?: boolean;
};

const runCommandWithReleaseOptions: (command: string, args: string[], options?: RunCommandOptions) => Promise<string> =
  runCommand;

// Producer: the receipts fixture literal (VidaCIPhaseResult/v2 receipts, structuredClone per mutation case
// below); each mutation perturbs exactly these fields and may add the skip marker the validator rejects on.
type CIPhaseMutation = (record: {
  status: string;
  run_attempt: number;
  archive_sha256: string;
  phase: string;
  skip?: boolean;
}) => void;

type FetchInput = Parameters<typeof fetch>[0];

type FetchOptions = Parameters<typeof fetch>[1];

type FetchObservation = { url: string; options: FetchOptions | undefined };

function fetchURL(input: FetchInput): string {
  if (isStringValue(input)) return input;

  if (input instanceof URL) return input.href;

  return input.url;
}

function mockedFetch(
  original: typeof fetch,
  implementation: (input: FetchInput, options?: FetchOptions) => Promise<Response>,
): typeof fetch {
  return Object.assign(implementation, { preconnect: original.preconnect });
}

function hasAuthorization(options: FetchOptions | undefined, expected: string): boolean {
  return options?.headers !== undefined && new Headers(options.headers).get('Authorization') === expected;
}

type GitHubArtifactMutation = (artifact: {
  created_at: string;
  name: string;
  workflow_run: { head_sha: string };
  expired: boolean;
}) => void;

type ZIPPinMutation = (value: {
  declared: { dependencies: Record<string, string> };
  lock: string;
  fsSafe: { name: string; version: string };
  zip: { name: string; version: string };
}) => void;

export {
  custody,
  roots,
  type CIDeliveryRequest,
  type CIDeliveryCandidate,
  type RetargetCase,
  operation,
  version,
  folder,
  testFile,
  archive,
  type RetargetPlanFixture,
  type NativeCandidateFixture,
  type NativeCICandidate,
  type CIDeliveryObservation,
  type PackFile,
  type CommandReceipt,
  runCommandWithReleaseOptions,
  type RetargetFixture,
  pending,
  successful,
  type CIPhaseMutation,
  type DenialExpectation,
  type GitHubArtifactMutation,
  type ZIPPinMutation,
  mockedFetch,
  fetchURL,
  type FetchObservation,
  hasAuthorization,
  type CIObservationInput,
};
