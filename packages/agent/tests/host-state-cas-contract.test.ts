import { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { parse } from '@babel/parser';
import type { Node } from '@babel/types';
import { expect, test } from 'bun:test';
import { canonicalJsonWithDigest } from '../src/contracts/canonical-json-core.js';
import { canonicalJson, canonicalJsonDigest } from '../src/contracts/public-ingress.js';
import { HostStateStore } from '../src/host-state.js';

const statements = [
  'UPDATE agent_host_delivered_work_continuation SET digest=? WHERE workspace_id=? AND work_id=? AND attempt=? AND action_id=? AND payload=? AND digest=?',
  'UPDATE agent_host_final_assurance SET revision=?,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=? AND generation=? AND revision=? AND digest=?',
  'UPDATE agent_host_governance SET revision=?,payload=?,digest=? WHERE workspace_id=? AND store_id=? AND kind=? AND record_key=? AND revision=? AND digest=?',
  'UPDATE agent_host_maintenance SET revision=?,payload=?,digest=? WHERE workspace_id=? AND revision=? AND digest=?',
  'UPDATE agent_host_mastra_session_ledger SET revision=? WHERE workspace_id=? AND work_id=? AND attempt=? AND revision=? AND digest=?',
  'UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=? AND revision=? AND digest=?',
  'UPDATE agent_host_reconciliation SET revision=?,payload=?,digest=? WHERE workspace_id=? AND revision=? AND digest=?',
  'UPDATE agent_host_state SET revision=?, payload=?, digest=? WHERE workspace_id=? AND kind=? AND id=? AND revision=? AND digest=?',
  "UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE workspace_id=? AND kind='ledger' AND id='shared' AND revision=? AND digest=?",
  "UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE workspace_id=? AND kind='work' AND id=? AND revision=? AND digest=?",
  'UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE workspace_id=? AND kind=? AND id=? AND revision=? AND digest=?',
  'UPDATE agent_host_task_source_binding_action SET revision=?,payload=?,digest=? WHERE workspace_id=? AND operation_id=? AND revision=? AND digest=?',
  'UPDATE agent_host_task_source_binding_operation SET work_id=? WHERE workspace_id=? AND operation_id=? AND revision=? AND digest=? AND request_id=? AND request_digest=?',
  'UPDATE agent_host_work_state_repair SET payload=?,digest=? WHERE workspace_id=? AND operation_id=? AND digest=?',
];

const sites: [number, string][] = [
  [0, 'delivered-work continuation repair row CAS changed'],
  [1, 'final assurance journal CAS conflict'],
  [2, 'governance compare-and-swap conflict'],
  [3, 'maintenance fence compare-and-swap conflict'],
  [4, 'expired lease recovery journal CAS conflict'],
  [4, 'failed prewriter recovery Journal CAS conflict'],
  [4, 'historical corrective successor Journal CAS conflict'],
  [4, 'lease renewal journal CAS conflict'],
  [5, 'corrective journal CAS conflict'],
  [5, 'delivered-work Journal CAS conflict'],
  [5, 'failed prewriter transition Journal CAS conflict'],
  [5, 'initial Source continuation Journal CAS conflict'],
  [5, 'repair journal CAS conflict'],
  [5, 'terminal writer journal compare-and-swap conflict'],
  [6, 'reconciliation gate compare-and-swap conflict'],
  [7, 'attempt work compare-and-swap conflict'],
  [7, 'migration rebind compare-and-swap conflict'],
  [7, 'state write did not change exactly one row'],
  [8, 'Ledger rollover compare-and-swap conflict'],
  [8, 'successor ledger CAS conflict'],
  [9, 'repair work CAS conflict'],
  [9, 'successor work CAS conflict'],
  [10, 'atomic assurance delivery CAS conflict'],
  [10, 'corrective Host CAS conflict'],
  [10, 'delivered-work ${kind} CAS conflict'],
  [10, 'expired lease recovery host CAS conflict'],
  [10, 'failed prewriter recovery Host CAS conflict'],
  [10, 'failed prewriter transition Host CAS conflict'],
  [10, 'frontier Work CAS conflict'],
  [10, 'historical corrective successor Host CAS conflict'],
  [10, 'initial Source continuation Host CAS conflict'],
  [10, 'lease renewal host CAS conflict'],
  [10, 'runtime-code rebind work CAS conflict'],
  [10, 'writer correction reacquisition Host CAS conflict'],
  [11, 'task source report compare-and-swap conflict'],
  [12, 'task source projection repair row compare-and-swap conflict'],
  [13, 'repair operation CAS conflict'],
];

/** UPDATE statement and refusal text of every compare-and-swap site, in either source form. */
function casSites(source: string): [string, string][] {
  const ast = parse(source, { sourceType: 'module', plugins: ['typescript'] });
  const nodes: Node[] = [];

  const visit = <Value>(value: Value): void => {
    if (!(value instanceof Object)) return;

    if ('type' in value) {
      // SAFETY: every object with a `type` member in a Babel tree is a node.
      nodes.push(value as Value & Node);
    }

    Object.values(value).forEach(visit);
  };

  visit(ast.program);

  const text = (node: Node) => source.slice(node.start!, node.end!);
  const declarations = nodes.filter((node) => node.type === 'VariableDeclarator');
  const constants = new Map<string, string>();

  for (const node of declarations)
    if (node.id.type === 'Identifier' && node.init?.type === 'StringLiteral')
      constants.set(node.id.name, node.init.value);

  const sql = (node: Node): string =>
    node.type === 'StringLiteral' ? node.value : (node.type === 'Identifier' && constants.get(node.name)) || '';

  const sites: [string, string][] = [];

  for (const node of nodes) {
    if (node.type !== 'CallExpression' || node.callee.type !== 'Identifier') continue;

    const [first, second] = node.arguments;

    if (node.callee.name === 'casUpdate') sites.push([sql(second!), text(node.arguments[3]!).slice(1, -1)]);

    if (node.callee.name !== 'requireState' || first?.type !== 'BinaryExpression') continue;

    const name = /^(\w+)\.changes === 1$/.exec(text(first))?.[1];
    const owner = declarations.findLast((item) => text(item.id) === name && item.start! < node.start!);

    if (!owner) continue;

    for (const call of nodes) {
      if (call.type !== 'CallExpression' || call.start! < owner.start! || call.end! > owner.end!) continue;

      if (call.callee.type !== 'MemberExpression' || text(call.callee.property) !== 'query') continue;

      const statement = sql(call.arguments[0]!);

      if (statement.startsWith('UPDATE ')) sites.push([statement, text(second!).slice(1, -1)]);
    }
  }

  return sites.sort((left, right) => (left.join('\n') < right.join('\n') ? -1 : 1));
}

test('every Host compare-and-swap site keeps its SQL and refusal text', () => {
  const source = readFileSync(new URL('../src/host-state.ts', import.meta.url), 'utf8');
  const expected = sites.map(([statement, message]): [string, string] => [statements[statement]!, message]);

  expect(casSites(source)).toEqual(expected);
});

const principal = 'fixture:principal';
const verify = () => true;

test.each<[number, string]>([
  [2, 'trusted reconciliation verifier invalid'],
  [3, 'trusted migration rebind verifier invalid'],
  [4, 'trusted workflow approval verifier invalid'],
  [5, 'trusted maintenance release verifier invalid'],
  [7, 'trusted runtime-code rebind verifier invalid'],
  [8, 'trusted task source policy verifier invalid'],
  [9, 'trusted delivered-work continuation verifier invalid'],
  [11, 'trusted historical corrective successor verifier invalid'],
])('constructor argument %i keeps its verifier refusal', (position, message) => {
  const invalidVerifiers: unknown[] = [null, {}, { principal: ' padded ', verify }, { principal, verify: true }];

  if (position === 8) invalidVerifiers.push({ verify: true });

  for (const invalid of invalidVerifiers) {
    const database = new Database(':memory:');
    const args: unknown[] = [database, 'a'.repeat(64)];
    args[position] = invalid;

    try {
      expect(() => {
        Reflect.construct(HostStateStore, args);
      }).toThrow(message);
    } finally {
      database.close();
    }
  }
});

test.each<[number, boolean]>([
  [2, false],
  [3, false],
  [4, true],
  [7, true],
  [9, false],
  [11, false],
])('constructor argument %i keeps its control-character rule', (position, admitted) => {
  const database = new Database(':memory:');
  const args: unknown[] = [database, 'a'.repeat(64)];
  args[position] = { principal: 'fixture:\u0001principal', verify };

  try {
    // An admitted verifier reaches the next refusal: an in-memory database is not file-backed.
    expect(() => {
      Reflect.construct(HostStateStore, args);
    }).toThrow(admitted ? 'file-backed' : 'verifier invalid');
  } finally {
    database.close();
  }
});

test('canonical JSON with digest equals the two separate encodings', () => {
  const value = { b: [1, 'é'], a: null };

  expect(canonicalJsonWithDigest(value)).toEqual({ json: canonicalJson(value), digest: canonicalJsonDigest(value) });
});
