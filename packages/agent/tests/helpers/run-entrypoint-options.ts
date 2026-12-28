import { matchesRunError } from './run-entrypoint-shared.ts';
import assert from 'node:assert/strict';
import { expect } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { run } from '../../bin/run.ts';
import { runSpecialModeOptions } from '../../bin/run-cli-options.ts';

const checkMalformedSignals = async () => {
  const messages = [
    'Initial source continuation requires its exact separate signal',
    'Unprepared recovery requires its exact separate signal',
    'Completed Source report recovery requires its exact separate signal',
    'Failed prewriter transition requires its exact separate signal',
    'Failed prewriter owner recovery requires its exact separate signal',
    'Recovery review requires its exact separate signal',
    'Historical release requires its exact separate signal',
    'Historical normalization resume requires its exact separate signal',
    'Historical terminal synthesis capture requires its exact separate signal',
    'Unissued owner release requires its exact separate signal',
    'Settled research release requires its exact separate signal',
    'Readonly bookkeeping release requires its exact separate signal',
    'Interrupted Source retirement requires its exact separate signal',
    'Readonly release requires separate exact signal',
    'Retired-source capture requires its exact separate capture signal',
    'Stopped-source capture requires exact separate capture signal',
    'Terminal owner release requires its exact separate signal',
    'Expired terminal assurance requires its exact separate signal',
  ];

  expect(runSpecialModeOptions).toHaveLength(messages.length);
  const precedingSelectors = new Set<string>();

  for (const [index, contract] of runSpecialModeOptions.entries()) {
    const message = messages[index];

    if (!message) throw new Error(`Missing special-command refusal for ${contract.selector}`);

    for (const args of [
      [contract.selector, 'false'],
      ['--mode', 'true', contract.selector],
    ])
      await assert.rejects(run(args), matchesRunError(message));

    for (const conflict of contract.conflicts ?? []) {
      if (precedingSelectors.has(conflict)) continue;
      await assert.rejects(run([contract.selector, 'true', conflict, 'true']), matchesRunError(message));
    }

    for (const later of runSpecialModeOptions.slice(index + 1))
      await assert.rejects(run([later.selector, 'false', contract.selector, 'false']), matchesRunError(message));

    precedingSelectors.add(contract.selector);
  }
};

const checkTaskSourceOptions = async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-run-task-source-cli-'));
  const before = readdirSync(root).sort();
  let completed = false;

  const cases = [
    {
      args: [
        '--project-root',
        root,
        '--task-source-operation',
        'inspect',
        '--task-source-request',
        'request.json',
        '--repository',
        'mutation-repository',
      ],
    },
    {
      args: ['--project-root', root, '--task-source-operation', 'mutate', '--task-source-request', 'request.json'],
    },
    {
      args: ['--project-root', root, '--task-source-operation', 'report', '--task-source-request', 'request.json'],
    },
    {
      args: [
        '--project-root',
        root,
        '--task-source-operation',
        'inspect',
        '--task-source-request',
        'request.json',
        '--task-source-report',
        'report.json',
      ],
    },
  ];

  try {
    for (const scenario of cases) {
      await Promise.resolve(
        expect(run(scenario.args)).rejects.toMatchObject({
          code: 'GAP-VIDA-RUN-CLI-001',
          message:
            'Task source operations require --project-root ABSOLUTE_PATH, --task-source-operation prepare|inspect|issue|report|recover and --task-source-request RELATIVE_PATH; report also requires --task-source-report RELATIVE_PATH.',
        }),
      );
      expect(readdirSync(root).sort()).toEqual(before);
    }

    completed = true;
  } finally {
    if (completed) rmSync(root, { recursive: true, force: true });
    else process.stderr.write(`Retained failed task-source CLI fixture: ${root}\n`);
  }
};

export { checkMalformedSignals, checkTaskSourceOptions };
