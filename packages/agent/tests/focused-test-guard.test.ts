import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, test } from 'bun:test';
import { rejectFocusedTests } from '../tooling/focused-test-guard.js';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let directory: string;
let serial = 0;

beforeAll(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'focused-test-guard-'));
});

afterAll(() => {
  if (directory) rmSync(directory, { recursive: true, force: true });
});

function acceptsSource(source: string, suffix = '.ts') {
  const file = path.join(directory, 'sample-' + ++serial + '.test' + suffix);
  writeFileSync(file, source, { flag: 'wx' });

  return rejectFocusedTests(packageRoot, [file]);
}

async function rejectsSource(source: string, suffix = '.ts') {
  await assert.rejects(acceptsSource(source, suffix), /Focused test is forbidden: .*:\d+$/u);
}

test('rejects named aliases, computed focus, and local alias chains', async () => {
  await rejectsSource("import { test as check } from 'bun:test'; check.only('focused', () => {});");
  await rejectsSource("import { it as example } from 'bun:test'; example['only']('focused', () => {});");
  await rejectsSource(
    "import { describe as group } from 'vitest'; const nested = group; nested.only('focused', () => {});",
  );
});

test('rejects namespace and destructured test aliases', async () => {
  await rejectsSource("import * as suite from 'bun:test'; suite.test.only('focused', () => {});");
  await rejectsSource("import * as suite from 'bun:test'; suite.it.only('focused', () => {});");
  await rejectsSource("import * as suite from 'bun:test'; suite.describe['only']('focused', () => {});");
  await rejectsSource(
    "import * as suite from 'bun:test'; const { test: check } = suite; check.only('focused', () => {});",
  );
  await rejectsSource(
    "import * as suite from 'bun:test'; const check = suite.test; check['only']('focused', () => {});",
  );
});

test('resolves aliases wrapped in TypeScript assertions and non-null expressions', async () => {
  await rejectsSource(
    "import * as suite from 'bun:test'; const { test: check } = (suite as typeof suite)!; check.only('focused', () => {});",
  );
  await rejectsSource(
    "import { test as check } from 'bun:test'; const alias = (check as typeof check)!; alias.only('focused', () => {});",
  );
  await rejectsSource(
    "import * as suite from 'bun:test'; const alias = (suite satisfies typeof suite).describe; alias.only('focused', () => {});",
  );
  await rejectsSource(
    "import * as suite from 'bun:test'; const alias = (suite as typeof suite)!; alias.test.only('focused', () => {});",
  );
});

test('rejects aliases assigned after declaration and destructured only methods', async () => {
  await rejectsSource("import { test } from 'bun:test'; let alias; alias = test; alias.only('focused', () => {});");
  await rejectsSource("import { test } from 'bun:test'; const { only: focused } = test; focused('focused', () => {});");
});

test('rejects test.each and test.extend call results', async () => {
  await rejectsSource("import { test } from 'bun:test'; test.each.only('focused', () => {});");
  await rejectsSource("import { test } from 'bun:test'; const each = test.each; each.only('focused', () => {});");
  await rejectsSource(
    "import { test as check } from 'bun:test'; const rows = check.each([1]); rows.only('focused', () => {});",
  );
  await rejectsSource(
    "import { test as check } from 'bun:test'; const custom = check.extend({}); custom['only']('focused', () => {});",
  );
  await rejectsSource(
    "import { test } from 'bun:test'; const each = test.each; const rows = each([1]); rows.only('focused', () => {});",
  );
  await rejectsSource(
    "import { test } from 'bun:test'; const extend = test.extend; const custom = extend({}); custom.only('focused', () => {});",
  );
});

test('allows unrelated only properties, comments, strings, and ordinary tests', async () => {
  await acceptsSource(`import { test as check } from 'bun:test';
    const unrelated = { only: true };
    const text = "check.only('not code')";
    // check.only('also not code')
    check('regular test', () => assert.equal(unrelated.only, true));
    void text;`);
});

test('uses lexical binding identity when aliases and focused properties share names', async () => {
  await acceptsSource(`import { test } from 'bun:test';
    function a() { const x = test; }
    function b() { const x = {}; x.only('ordinary'); }`);
  await acceptsSource("import { test } from 'bun:test'; function ordinary(test: object) { test.only('ordinary'); }");
  await acceptsSource(
    "import { test as check } from 'bun:test'; function ordinary(check: object) { check.only('ordinary'); }",
  );
  await rejectsSource(
    "import { test } from 'bun:test'; const alias = test; function focused() { alias.only('focused'); }",
  );
});

test('reports the source line for implicit global focus', async () => {
  await assert.rejects(acceptsSource("\n\ntest.only('focused', () => {});\n"), /Focused test is forbidden: .*:3$/u);
});

test('preserves imported test provenance through catch var and ordinary lexical shadowing', async () => {
  await rejectsSource("import check from 'node:test'; const alias = check; alias.only('focused', () => {});");
  await rejectsSource(
    "import { test } from 'bun:test'; try {} catch (error) { var alias = test; } alias.only('focused');",
  );
  await acceptsSource("import { test as check } from 'bun:test'; for (const check of []) { check.only('ordinary'); }");
  await acceptsSource(
    "import { test } from 'bun:test'; const ordinary = class test { static only() {} static run() { test.only(); } };",
  );
});

test('parses standard TypeScript generic arrows and angle type assertions', async () => {
  await acceptsSource(`import { test } from 'bun:test';
    const clone = <T>(value: T): T => <T>value;
    test('ordinary', () => clone('value'));`);
});

test('parses JSX files while still detecting focused aliases', async () => {
  for (const suffix of ['.tsx', '.jsx']) {
    await rejectsSource(
      "import {test as check} from 'bun:test'; const view=<section/>;check.only('focused',()=>view);",
      suffix,
    );
    await acceptsSource("import {test} from 'bun:test';const view=<section/>;test('ordinary',()=>view);", suffix);
  }
});

test('detects focused aliases inside TypeScript angle assertions', async () => {
  await rejectsSource(
    "import { test as check } from 'bun:test'; const alias = (<typeof test>check); alias.only('focused', () => {});",
  );
});
