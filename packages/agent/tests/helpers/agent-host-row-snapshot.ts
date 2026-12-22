import { expect } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { canonicalJson } from '../../src/contracts/canonical-json-core.ts';

type AgentHostSqlValue = string | number | bigint | null | Uint8Array;

type AgentHostSqlRow = Record<string, AgentHostSqlValue>;

type AgentHostTableSnapshot = {
  readonly table: string;
  readonly rows: readonly AgentHostSqlRow[];
};

function agentHostTableNames(database: Database): string[] {
  return database
    .query<{ name: string }, []>(
      "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'agent_host_%' ORDER BY name",
    )
    .all()
    .map((row) => row.name);
}

export function agentHostRowSnapshot(database: Database): readonly AgentHostTableSnapshot[] {
  return agentHostTableNames(database).map((table) => {
    const rows = database.query<AgentHostSqlRow, []>(`SELECT * FROM "${table}"`).all();

    return {
      table,
      rows: [...rows].sort((left, right) => {
        const leftJson = canonicalJson(left);
        const rightJson = canonicalJson(right);

        return leftJson < rightJson ? -1 : leftJson > rightJson ? 1 : 0;
      }),
    };
  });
}

export function expectRowsUnchanged(database: Database, operation: () => void): void {
  const before = agentHostRowSnapshot(database);

  operation();
  expect(agentHostRowSnapshot(database)).toEqual(before);
}
