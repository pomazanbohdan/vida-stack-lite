import type { scopedCrapDispositionProof } from '../../tooling/crap-gate.ts';

type ProofInputs = Parameters<typeof scopedCrapDispositionProof>;

function retained(
  identity: string,
  current_identity: string,
  max_complexity: number,
  max_crap: number,
  rationale: string,
) {
  return { kind: 'retained' as const, identity, current_identity, max_complexity, max_crap, rationale };
}

export function splitProofInputs(direction: 'split' | 'merge' = 'split'): ProofInputs {
  const split = direction === 'split';
  const alpha = split ? 'src/original.ts' : 'src/alpha.ts';
  const beta = split ? 'src/original.ts' : 'src/beta.ts';
  const nextAlpha = split ? 'src/alpha.ts' : 'src/merged.ts';
  const nextBeta = split ? 'src/beta.ts' : 'src/merged.ts';
  const originalAlpha = alpha + '#alpha';
  const originalBeta = beta + '#beta';
  const currentAlpha = nextAlpha + '#alpha';
  const currentBeta = nextBeta + '#beta';
  const move = split ? 'implementation move.' : 'merge responsibility.';

  const mapping = (original_path: string, current_path: string, name: string) => ({
    original_path,
    current_path,
    rationale: split ? 'Reviewed ' + name + ' module extraction.' : 'Reviewed source merge.',
  });

  return [
    [
      { identity: originalAlpha, file: alpha, complexity: 2 },
      { identity: originalBeta, file: beta, complexity: 4 },
    ],
    [
      { identity: currentAlpha, file: nextAlpha, complexity: 1, coverage: 1, crap: 1 },
      { identity: currentBeta, file: nextBeta, complexity: 3, coverage: 1, crap: 3 },
    ],
    [
      retained(originalAlpha, currentAlpha, 2, 3, 'Reviewed alpha ' + move),
      retained(originalBeta, currentBeta, 4, 5, 'Reviewed beta ' + move),
    ],
    [mapping(alpha, nextAlpha, 'alpha'), mapping(beta, nextBeta, 'beta')],
    split ? [alpha] : [alpha, beta],
    split ? [nextAlpha, nextBeta] : [nextAlpha],
    [],
    [],
    new Map([
      [originalAlpha, { max_complexity: 2, max_crap: 3 }],
      [originalBeta, { max_complexity: 4, max_crap: 5 }],
    ]),
    { source_mapping_kind: 'reviewed-pairs', identity_reuses: [] },
  ];
}

export function crossRoleProofInputs(): ProofInputs {
  const file = 'src/workflow.ts';

  const removed = `${file}#predicate2`,
    previous3 = `${file}#predicate3`,
    previous4 = `${file}#predicate4`;

  return [
    [
      { identity: removed, file, complexity: 1 },
      { identity: previous3, file, complexity: 3 },
      { identity: previous4, file, complexity: 5 },
    ],
    [
      { identity: removed, file, complexity: 2, coverage: 1, crap: 2 },
      { identity: previous3, file, complexity: 4, coverage: 1, crap: 4 },
    ],
    [
      { kind: 'removed', identity: removed, rationale: 'Retired empty compatibility map predicate.' },
      retained(previous3, removed, 3, 3, 'Existing result predicate shifts lexical position.'),
      retained(previous4, previous3, 5, 5, 'Existing stage predicate shifts lexical position.'),
    ],
    [{ original_path: file, current_path: file, rationale: 'Same module with one retired callable.' }],
    [file],
    [file],
    [],
    [],
    new Map([
      [previous3, { max_complexity: 3, max_crap: 3 }],
      [previous4, { max_complexity: 5, max_crap: 5 }],
    ]),
    {
      source_mapping_kind: 'reviewed-pairs',
      identity_reuses: [],
      cross_role_identity_reuses: [
        {
          identity: removed,
          current_owner_original_identity: previous3,
          rationale: 'Result predicate owns this lexical identity.',
        },
        {
          identity: previous3,
          current_owner_original_identity: previous4,
          rationale: 'Stage predicate owns this lexical identity.',
        },
      ],
    },
  ];
}

export function reuseProofInputs(): ProofInputs {
  const input = splitProofInputs();
  input[1] = [
    ...input[1],
    { identity: 'src/original.ts#alpha', file: 'src/original.ts', complexity: 1, coverage: 1, crap: 1 },
  ];
  input[2] = [
    ...input[2],
    {
      kind: 'new',
      identity: 'src/original.ts#alpha',
      max_complexity: 1,
      max_crap: 1,
      rationale: 'Separately capped thin caller with the original name.',
    },
  ];
  input[3] = [
    ...input[3],
    {
      original_path: 'src/original.ts',
      current_path: 'src/original.ts',
      rationale: 'Original module retains only a new adapter.',
    },
  ];
  input[5] = [...input[5], 'src/original.ts'];
  input[9] = {
    source_mapping_kind: 'reviewed-pairs',
    identity_reuses: [
      {
        original_identity: 'src/original.ts#alpha',
        successor_identity: 'src/alpha.ts#alpha',
        rationale: 'Original implementation moves; its name belongs to an independent thin adapter.',
      },
    ],
  };

  return input;
}
