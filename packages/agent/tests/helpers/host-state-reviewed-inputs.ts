import type { InputDigest } from '../../tooling/bun-coverage-evidence.ts';

export const hostStateReviewedTestInputs = [
  {
    path: 'tests/automatic-work-absorption.test.ts',
    sha256: 'eb142bf16cdcd99b11b033c01f74beab82930470ee032706d503c2aa809a6cca',
  },
  {
    path: 'tests/automatic-work-admission-context.test.ts',
    sha256: '33bf68b8baa375c72c3d9eac8ccce8005e1c9586bfb63696490b52533cfa70fe',
  },
  {
    path: 'tests/automatic-work-admission-evidence.test.ts',
    sha256: 'd2d97c3701bdc3e0062c3d971c9352d52e85243b9ac4de81a427d0e4fb282c72',
  },
  {
    path: 'tests/automatic-work-admission-fixture.test.ts',
    sha256: 'b64ee6c5774c4f16fa6671e26b451727982740d1fd64d727c9796388ca147e1d',
  },
  {
    path: 'tests/automatic-work-consumer-recovery.test.ts',
    sha256: '6c1580cfe77509a94062e379d5a83af9f6682d455dfb0318bdcf40acdfd62602',
  },
  {
    path: 'tests/automatic-work-correction.test.ts',
    sha256: 'a0829a75bb56789e45cd2c2ab21dd9f2946436194edce7a100d65c8aac229624',
  },
  {
    path: 'tests/automatic-work-source-report.test.ts',
    sha256: '4de0129f5c569b6f0eee0ac34ce0a80b2338b94ea79f1399e268838e311dc1f7',
  },
  {
    path: 'tests/automatic-work-source-writer.test.ts',
    sha256: 'dd05941dce939627932c6d6150e9e1c2d7168ab3e1b1b5b9350f6130b117a829',
  },
  {
    path: 'tests/automatic-work-state-repair.test.ts',
    sha256: 'aaade4334c7f6a3576469ef33106a2dad5a7eac16e361cd05f64413411c17d19',
  },
  {
    path: 'tests/bun/host-state-completed-source-report-recovery-frontier.test.ts',
    sha256: '6fbb71f61b5019b75116d714b794307baa42f732ca1894d531a809a7b48657b0',
  },
  {
    path: 'tests/bun/host-state-completed-source-report-recovery.test.ts',
    sha256: 'a0db0e4681485dd441ef5b58036e7db51abcb16d393aa6aaded2d78d3b6c0892',
  },
  {
    path: 'tests/bun/host-state-current-v1.test.ts',
    sha256: '7d28268d648a0dbe236245b5ca4ce8b15b144f10d16979fae8f9f3487c44aaac',
  },
  {
    path: 'tests/bun/host-state-expired-issued-source-report-recovery.test.ts',
    sha256: 'ebc53083bf7ad994f998697c898c93b1035c450527b5a702312639ee0a5a7d52',
  },
  {
    path: 'tests/bun/host-state-session-producer.test.ts',
    sha256: '63d1739b5b89f84c7a3e784b480b7746e667e1990368678a8d8069026727ae94',
  },
  { path: 'tests/bun/host-state.test.ts', sha256: 'ddc5096ff2211d5e071e38ff94f81a0220e40249c709fe39500b8aa0b2d2cd5d' },
  {
    path: 'tests/bun/task-source-writer-report.test.ts',
    sha256: 'b163e252328574bbd93f1ae23ea9f9aaf599243755cfd9dae3df55d7539b7836',
  },
  {
    path: 'tests/bun/terminal-assurance-atomic.test.ts',
    sha256: '263ed0a47a2e2c9dd6f794dd8b1c191554c2a8e3601f348a6943470942e54b32',
  },
  {
    path: 'tests/bun/terminal-assurance-authorized.test.ts',
    sha256: '129976d8ddd3b16c9d1f20ef29d8af2bbacc047bbdb13e8de1180154803bf453',
  },
  {
    path: 'tests/bun/terminal-assurance-evidence.test.ts',
    sha256: '99763a0d63d2d4eb19b576e9a3fdbccf86c0aca49a6308434dbe3283f2cf9627',
  },
  {
    path: 'tests/stopped-source-capture.test.ts',
    sha256: '88ce74a716974a7b3667efbfbf6e398599e4d1377bb2f61274f77bef53930a8f',
  },
] satisfies readonly InputDigest[];
