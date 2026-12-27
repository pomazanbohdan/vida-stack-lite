import { expect } from 'bun:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  capturedModuleInputs,
  coverageEnvironmentSha256,
  coverageToolInputs,
  instrumentSource,
  sha256,
} from '../../tooling/bun-coverage-evidence.ts';
import {
  cliCoverageChildMaps,
  createCliCoverageObserver,
  focusedCliCoverage,
  focusedControllerCliCoverage,
  type CliCoverageContext,
} from '../../tooling/coverage-cli-child.ts';
import { publicCliSelectedTests } from './public-cli-selected-tests.ts';
import { mergeCoverageShardCounters } from '../../tooling/coverage-shard-evidence.ts';
import { cliCommandContracts } from '../../bin/cli-command-contracts.ts';
import { cliMetadataResult } from '../../bin/cli-metadata.ts';
import { runOptionDetails } from '../../bin/run-cli-options.ts';
import { z } from 'zod';
import {
  sourceFile,
  testFile,
  type JsonObject,
  record,
  capturedTools,
  packageRoot,
  executableHash,
  documentationFixtureTimeout,
  parseJsonObject,
  records,
  stringValue,
  type JsonValue,
  numberValue,
  jsonValues,
  isJsonObject,
  stringArraySchema,
  jsonValueSchema,
} from './cli-probe-inputs.ts';
import { seedPreparedFixture } from './cli-probe-collector.ts';

const protocol = (variant: 'controller' | 'public' | 'toolchain' | 'run' | 'doc') => {
  const entry =
    variant === 'controller'
      ? sourceFile
      : variant === 'doc'
        ? 'bin/documentation-clear.ts'
        : variant === 'toolchain'
          ? 'bin/bun.ts'
          : variant === 'run'
            ? 'bin/run.ts'
            : 'bin/vida-agent.ts';

  const selectedSources =
    variant === 'doc'
      ? ['src/documentation/clear.ts', 'src/config/policy.ts', 'src/documentation/clear-checkpoint-validator.ts', entry]
      : variant === 'public'
        ? ['bin/repair-work-state.ts', 'bin/scope.ts', entry]
        : [entry];

  const selectedTests =
    variant === 'controller'
      ? [testFile]
      : variant === 'doc'
        ? [
            'tests/documentation-clear.test.ts',
            'tests/documentation-transition-proof.test.ts',
            'tests/documentation-clear-boundary.test.ts',
          ]
        : variant === 'toolchain'
          ? ['tests/bun-toolchain.test.ts', 'tests/bun-cache-routing.test.ts']
          : variant === 'run'
            ? ['tests/run-entrypoint.test.ts', 'tests/bun-cache-routing.test.ts']
            : publicCliSelectedTests;

  const expectedExit = variant === 'controller' ? 1 : 0;
  const argument = variant === 'controller' ? 'inspect' : variant === 'toolchain' ? '--version' : '--help';

  const expectedOutput =
    variant === 'controller'
      ? {
          status: 'blocked',
          code: 'GAP-DEVELOPMENT-CONTROLLER-001',
          message: 'Required controller option is missing.',
        }
      : variant === 'toolchain'
        ? Bun.version
        : variant === 'run'
          ? {
              schema: 'VidaAgentCommandResult/v1',
              status: 'help',
              command: 'run',
              syntax: cliCommandContracts.run.syntax,
              options: runOptionDetails(),
            }
          : { schema: 'VidaAgentCommandResult/v1', status: 'help', commands: ['help'] };

  const subjects: { entry: string; args: string[]; exit: number; output: unknown }[] = [
    { entry, args: [argument], exit: expectedExit, output: expectedOutput },
    ...(variant === 'doc'
      ? [
          { entry, args: [], exit: 1, output: 'documentation CLEAR mode invalid\n' },
          { entry, args: ['--help'], exit: 0, output: cliMetadataResult(['documentation-clear', '--help'], {}) },
        ]
      : []),
    ...(variant === 'run'
      ? [
          { entry, args: [], exit: 0, output: { schema: 'VidaAgentRunResult/v1', status: 'prepared' } },
          { entry, args: [], exit: 0, output: { schema: 'VidaAgentRunResult/v1', status: 'wave_issued' } },
        ]
      : []),
    ...(variant === 'toolchain'
      ? [
          {
            entry,
            args: ['tooling/run-bun-coverage.ts'],
            exit: 1,
            output: 'Execution budget exhausted before child launch.\n',
          },
        ]
      : []),
    ...(variant !== 'public'
      ? []
      : [
          {
            entry: 'bin/scope.ts',
            args: [],
            exit: 1,
            output: {
              schema: 'VidaAgentCommandResult/v1',
              status: 'blocked',
              code: 'GAP-VIDA-SCOPE-001',
              message: cliCommandContracts.scope.syntax,
            },
          },
          {
            entry: 'bin/repair-work-state.ts',
            args: [],
            exit: 1,
            output: {
              status: 'blocked',
              message: 'vida work-state repair: kind, mode or absolute project root missing',
            },
          },
        ]),
  ];

  const root = mkdtempSync(path.join(os.tmpdir(), 'coverage-cli-child-'));
  let passed = false;
  let runFixtureRoot: string | undefined;

  try {
    const runId = randomUUID();

    if (variant === 'doc') {
      const fixture = path.join(os.tmpdir(), 'vida-clear-coverage-' + runId);

      const args = (mode: string) => [
        '--mode',
        mode,
        '--project-root',
        fixture,
        '--repository',
        'creatio-sample-repository',
        '--project',
        'refactoring',
        '--work-id',
        'doc-clear-test',
        '--source-revision',
        'revision-one',
      ];

      subjects[0]!.args = args('baseline');
      subjects[0]!.output = {
        status: 'pass',
        path: '.agent/work/doc-clear-test/documentation-baseline-0001.v1.json',
        sha256: 'a'.repeat(64),
        checkpoint_digest: 'b'.repeat(64),
      };
      subjects[1]!.args = args('invalid');
    }

    const fixtureRoot = path.resolve(root, '..', path.basename(root) + '-prepared-fixture');
    const workId = 'mutation-run-' + runId;
    let runFixture: JsonObject | undefined;

    if (variant === 'run') {
      runFixtureRoot = fixtureRoot;
      const fixtureRelativeToEvidence = path.relative(root, fixtureRoot);
      assert.ok(
        !path.isAbsolute(fixtureRelativeToEvidence) &&
          (fixtureRelativeToEvidence === '..' || fixtureRelativeToEvidence.startsWith('..' + path.sep)),
        'Consumer project fixture must be outside the CLI evidence root.',
      );
      const prepared = subjects[1];
      const issue = subjects[2];
      assert.ok(prepared);
      assert.ok(issue);
      const workspaceId = sha256(Buffer.from('workspace-' + runId));
      const actionId = 'action-' + runId;
      const issueId = 'issue-' + actionId;
      const priorActionId = 'prior-action-' + runId;
      const priorIssueId = 'prior-issue-' + priorActionId;
      const scopeBytes = JSON.stringify({ implementation_paths: ['selected.txt'] });
      const acceptanceBytes = '{}';
      const scopePath = path.join(fixtureRoot, 'scope.json');
      const acceptancePath = path.join(fixtureRoot, 'acceptance.json');
      const request = { action_id: actionId, stage_id: 'research', assignment_index: 0 };
      const priorRequest = { action_id: priorActionId, stage_id: 'research', assignment_index: 1 };

      const initialJournal = {
        schema: 'MastraSessionLedger/v1',
        workspace_id: workspaceId,
        work_id: workId,
        attempt: 1,
        run_id: 'fixture-run-' + runId,
        step_id: 'fixture-step',
        items: [
          { request: priorRequest, issue_id: priorIssueId, observation: null },
          { request, issue_id: null, observation: null },
        ],
      };

      const initialJournalPayload = JSON.stringify(initialJournal);
      const initialJournalDigest = sha256(Buffer.from(initialJournalPayload));

      const finalJournal = {
        ...initialJournal,
        items: initialJournal.items.map((item) => ({ ...item, issue_id: item.issue_id ?? issueId })),
      };

      const finalJournalDigest = sha256(Buffer.from(JSON.stringify(finalJournal)));
      // A lease renewal advances the Journal CAS without changing the prepared payload digest.

      const preparedOutput = {
        schema: 'VidaAgentRunResult/v1',
        status: 'prepared',
        state_version: { revision: 1, digest: initialJournalDigest },
        next_actions: [{ request, action: { mutation_scope: 'none' } }],
        issued_actions: [],
      };

      const admittedIntake = seedPreparedFixture(fixtureRoot, workId);
      prepared.output = preparedOutput;
      issue.output = {
        schema: 'VidaAgentRunResult/v1',
        status: 'wave_issued',
        state_version: { revision: 3, digest: finalJournalDigest },
        next_actions: [],
        issued_actions: [
          { request: priorRequest, issue_id: priorIssueId },
          { request, issue_id: issueId },
        ],
      };
      runFixture = {
        workspaceId,
        actionId,
        issueId,
        scopePath,
        acceptancePath,
        admittedIntakePath: admittedIntake.admittedIntakePath,
        admittedIntakeBytes: admittedIntake.admittedIntakeBytes,
        admittedIntakeSha256: sha256(Buffer.from(admittedIntake.admittedIntakeBytes)),
        scopeBytes,
        acceptanceBytes,
        request,
        initialJournal,
        initialJournalPayload,
        initialJournalDigest,
        finalJournal,
        finalJournalDigest,
        preparedOutput,
        scopeSha256: sha256(Buffer.from(scopeBytes)),
        acceptanceSha256: sha256(Buffer.from(acceptanceBytes)),
        issuedOutput: record(issue.output),
      };
      prepared.args = [
        '--project-root',
        fixtureRoot,
        '--repository',
        'fixture-repository',
        '--project',
        'fixture-project',
        '--work-path',
        'agent-runtime-new',
        '--work-id',
        workId,
        '--attempt',
        '1',
        '--scope-digest',
        'a'.repeat(64),
        '--team',
        'default-development',
        '--kind',
        'research',
        '--intent',
        'information_research',
        '--workflow',
        'information_research_light',
        '--intake',
        path.join(fixtureRoot, '.agent', 'work', workId, 'intake.json'),
      ];
      issue.args = [
        ...prepared.args.slice(0, 22),
        '--expected-revision',
        '2',
        '--expected-digest',
        initialJournalDigest,
        '--issue-wave',
        'true',
      ];
    }

    const snapshotRelative = `coverage/bun-unified/runs/${runId}/snapshot`;
    const snapshot = path.join(root, snapshotRelative);
    const directory = path.join(root, 'processes');

    const hostModuleSource = [
      'import { Database } from "bun:sqlite";',
      'import { lstatSync } from "node:fs";',
      'import path from "node:path";',
      'export function openHostStateDatabase(root, relative) {',
      '  const file=path.resolve(root,relative); const db=new Database(file);',
      '  db.query("PRAGMA database_list").all();',
      '  lstatSync(file,{bigint:true}); lstatSync(file,{bigint:true});',
      '  return db;',
      '}',
    ].join('\n');

    const rawModuleSource = [
      'import { lstatSync } from "node:fs";',
      'export function workspaceDatabaseFileIdentity(database) {',
      '  const main=database.query("PRAGMA database_list").all().find((row)=>row.name==="main");',
      '  if (!main || typeof main.file!=="string") return null;',
      '  const stat=lstatSync(main.file,{bigint:true}); return {dev:String(stat.dev),ino:String(stat.ino)};',
      '}',
    ].join('\n');

    const sourceText =
      variant === 'controller'
        ? [
            'export function hit() { return 7; }',
            'if (import.meta.main) {',
            '  try { throw new Error("Required controller option is missing."); }',
            '  catch (error) {',
            '    console.error(JSON.stringify({status:"blocked",code:"GAP-DEVELOPMENT-CONTROLLER-001",message:error.message}));',
            '    process.exitCode = 1;',
            '  }',
            '}',
          ].join('\n')
        : variant === 'toolchain'
          ? [
              'export function hit() { return 7; }',
              'if (import.meta.main) {',
              '  if (process.argv[2] === "tooling/run-bun-coverage.ts") {',
              '    if (process.env.VIDA_PINNED_COMMAND_BUDGET_MS !== "4000" || process.env.VIDA_PINNED_COMMAND_DEADLINE_MS !== "1") throw new Error("Wrong clock witness startup environment");',
              '    console.error("Execution budget exhausted before child launch."); process.exitCode = 1;',
              '  } else console.log(Bun.version);',
              '}',
            ].join('\n')
          : variant === 'doc'
            ? [
                'import "../src/documentation/clear.ts";',
                'import "../src/config/policy.ts";',
                'import "../src/documentation/clear-checkpoint-validator.ts";',
                'import { cliMetadataResult } from "./cli-metadata.ts";',
                'export function hit() { return 7; }',
                'if (import.meta.main) {',
                '  if (process.argv[2] === "--help") console.log(JSON.stringify(cliMetadataResult(["documentation-clear", "--help"], {})));',
                '  else if (process.argv[3] === "invalid") { console.error("documentation CLEAR mode invalid"); process.exitCode = 1; }',
                `  else console.log(${JSON.stringify(JSON.stringify(subjects[0]!.output))});`,
                '}',
              ].join('\n')
            : variant === 'run'
              ? [
                  'import { help } from "./cli-metadata.ts";',
                  'import { openSync, readSync, closeSync, readFileSync, writeFileSync } from "node:fs";',
                  'import { Database } from "bun:sqlite";',
                  'import { createHash } from "node:crypto";',
                  'import path from "node:path";',
                  `const fixture=${JSON.stringify(runFixture ?? {})};`,
                  'export function hit() { return 7; }',
                  'function read(file) { if(file.endsWith("selected.txt")) { const fd=openSync(file,"r"); const chunks=[]; const buffer=Buffer.alloc(65536); try { while(true) { const n=readSync(fd,buffer,0,buffer.length,null); if(!n)break; chunks.push(Buffer.from(buffer.subarray(0,n))); } return Buffer.concat(chunks); } finally { closeSync(fd); } } return readFileSync(file); }',
                  'function digest(value) { return createHash("sha256").update(value).digest("hex"); }',
                  'function seedDatabase(root) {',
                  '  writeFileSync(path.join(root,fixture.admittedIntakePath),fixture.admittedIntakeBytes);',
                  '  const db=new Database(path.join(root,".agent/host-state.sqlite"));',
                  '  db.exec("CREATE TABLE agent_host_state (workspace_id TEXT, kind TEXT, id TEXT, revision INTEGER, payload TEXT, digest TEXT, raw_payload_bytes BLOB)");',
                  '  db.exec("CREATE TABLE agent_host_mastra_session_ledger (workspace_id TEXT, work_id TEXT, attempt INTEGER, revision INTEGER, payload TEXT, digest TEXT, raw_payload_bytes BLOB)");',
                  '  const putState=db.prepare("INSERT INTO agent_host_state VALUES (?,?,?,?,?,?,?)");',
                  '  const putJournal=db.prepare("INSERT INTO agent_host_mastra_session_ledger VALUES (?,?,?,?,?,?,?)");',
                  '  const work={schema:"WorkState/v1",workspace_id:fixture.workspaceId,revision:1,binding:{lifecycle_work_id:fixture.initialJournal.work_id,work_source_revision:"a".repeat(64),scope_contract_digest:fixture.scopeSha256,acceptance_manifest_digest:fixture.acceptanceSha256},contracts:{scope:{path:path.relative(root,fixture.scopePath),sha256:fixture.scopeSha256},acceptance:{path:path.relative(root,fixture.acceptancePath),sha256:fixture.acceptanceSha256}},lease:{ticket_id:"ticket-"+fixture.actionId,thread_id:"thread-"+fixture.actionId,generation:1},execution:{run_id:fixture.initialJournal.run_id},artifacts:[{artifact_id:"local-session-intake",schema:"VidaLocalSessionIntake/v1",path:fixture.admittedIntakePath,sha256:fixture.admittedIntakeSha256}]};',
                  '  const claimId="claim-"+fixture.actionId; const secondClaimId="claim-secondary-"+fixture.actionId;',
                  '  const ledger={schema:"CoordinationLedger/v1",workspace_id:fixture.workspaceId,revision:1,tickets:[{ticket_id:work.lease.ticket_id,work_id:fixture.initialJournal.work_id,thread_id:work.lease.thread_id,generation:1,status:"active",claim_ids:[claimId,secondClaimId]}],claims:[{claim_id:claimId,ticket_id:work.lease.ticket_id,work_id:fixture.initialJournal.work_id,thread_id:work.lease.thread_id,generation:1,status:"active"},{claim_id:secondClaimId,ticket_id:work.lease.ticket_id,work_id:fixture.initialJournal.work_id,thread_id:work.lease.thread_id,generation:1,status:"active"}]};',
                  '  for (const [kind,id,value] of [["work",fixture.initialJournal.work_id,work],["ledger","shared",ledger]]) { const payload=JSON.stringify(value); putState.run(fixture.workspaceId,kind,id,1,payload,digest(payload),Buffer.from(payload)); }',
                  '  putJournal.run(fixture.workspaceId,fixture.initialJournal.work_id,1,2,fixture.initialJournalPayload,fixture.initialJournalDigest,Buffer.from(fixture.initialJournalPayload));',
                  '  db.close();',
                  '}',
                  'async function hostRead(root,workId) {',
                  '  const { openHostStateDatabase }=await import("../src/host-state.ts");',
                  '  const db=openHostStateDatabase(root,".agent/host-state.sqlite");',
                  '  const work=db.query("SELECT workspace_id,kind,id,revision,payload,digest,raw_payload_bytes FROM agent_host_state WHERE workspace_id = ? AND kind = ? AND id = ?").get(fixture.workspaceId,"work",workId);',
                  '  const ledger=db.query("SELECT workspace_id,kind,id,revision,payload,digest,raw_payload_bytes FROM agent_host_state WHERE workspace_id = ? AND kind = ? AND id = ?").get(fixture.workspaceId,"ledger","shared");',
                  '  const journal=db.query("SELECT workspace_id,work_id,attempt,revision,payload,digest,raw_payload_bytes FROM agent_host_mastra_session_ledger WHERE workspace_id = ? AND work_id = ? AND attempt = ?").get(fixture.workspaceId,workId,1);',
                  '  const other=openHostStateDatabase(root,".agent/host-state.sqlite"); other.close();',
                  '  const changed=db.query("UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=? AND revision=? AND digest=?").run(3,JSON.stringify(fixture.finalJournal),fixture.finalJournalDigest,fixture.workspaceId,workId,1,2,fixture.initialJournalDigest);',
                  '  db.close(); return {work,ledger,journal,changed};',
                  '}',
                  'if (import.meta.main) {',
                  '  if (process.argv.includes("--issue-wave")) {',
                  '    await import("./workspace-database-cli.ts");',
                  '    if(fixture.preparedOutput.next_actions.some((row)=>row.action.mutation_scope==="repository_source")) await import("../src/orchestration/local-work-admission.ts");',
                  '    const root=process.argv[process.argv.indexOf("--project-root")+1]; const workId=process.argv[process.argv.indexOf("--work-id")+1];',
                  '    read(path.join(root,"agent-runtime.config.v1.yaml")); read(path.join(root,".agent/runtime-initialization.v1.json"));',
                  '    const intake=JSON.parse(read(path.join(root,".agent/work",workId,"local-session-intake.v1.json")).toString()); read(path.join(root,"selected.txt"));',
                  '    const state=await hostRead(root,workId); if(state.changed.changes!==1) throw new Error("Synthetic journal compare-and-swap failed");',
                  '    console.log(JSON.stringify(fixture.issuedOutput));',
                  '  } else if (!process.argv.includes("--intake")) console.log(JSON.stringify(help()));',
                  '  else {',
                  '    await import("./workspace-database-cli.ts"); await import("../src/orchestration/local-work-admission.ts");',
                  '    const root=process.argv[process.argv.indexOf("--project-root")+1];',
                  '    seedDatabase(root);',
                  '    const config=path.join(root,"agent-runtime.config.v1.yaml");',
                  '    for(let i=0;i<7;i++)closeSync(openSync(config,"r"));',
                  '    read(config); read(path.join(root,".agent/runtime-initialization.v1.json"));',
                  '    const intake=JSON.parse(read(process.argv[process.argv.indexOf("--intake")+1]).toString());',
                  '    const scope=JSON.parse(read(path.join(root,intake.scope_path)).toString());',
                  '    read(path.join(root,intake.acceptance_path)); read(path.join(root,scope.implementation_paths[0]));',
                  '    console.log(JSON.stringify(fixture.preparedOutput));',
                  '  }',
                  '}',
                ].join('\n')
              : 'export function hit() { return 7; }\nif (import.meta.main) console.log(' +
                JSON.stringify(JSON.stringify(expectedOutput)) +
                ');\n';

    const inputs = new Map(capturedTools);

    // bun-coverage-preload.ts imports isRecord from src/contracts/forward-controller-values.ts (since 6ab67d100);
    // the static coverageToolInputs list does not include it, so the snapshot child cannot resolve it
    inputs.set(
      'src/contracts/forward-controller-values.ts',
      readFileSync(path.join(packageRoot, 'src/contracts/forward-controller-values.ts')),
    );

    // Staged coverage tooling (bun-coverage-preload.ts, coverage-cli-prepared-inputs.ts,
    // coverage-cli-child-boundary.ts) imports isStringValue/isObjectValue from
    // src/contracts/predicate-primitives.ts (since 109408bcd Track-A wave 1); the static
    // coverageToolInputs list does not include it, so the snapshot child cannot resolve it.
    inputs.set(
      'src/contracts/predicate-primitives.ts',
      readFileSync(path.join(packageRoot, 'src/contracts/predicate-primitives.ts')),
    );

    for (const file of ['bin/cli-metadata.ts', 'bin/reconcile-cli-contracts.ts'])
      inputs.set(file, readFileSync(path.join(packageRoot, file)));

    if (variant === 'run') {
      assert.ok(runFixture);
      inputs.set('src/host-state.ts', Buffer.from(hostModuleSource));
      inputs.set('src/config/workspace-database-raw.ts', Buffer.from(rawModuleSource));
    }

    if (variant === 'run')
      inputs.set(
        'bin/cli-metadata.ts',
        Buffer.from(
          [
            'import { runOptionDetails } from "./run-cli-options.ts";',
            'import { cliCommandContracts } from "./cli-command-contracts.ts";',
            'export function cliMetadataResult() { throw new Error("unused in run fixture"); }',
            'export function help() { return {schema:"VidaAgentCommandResult/v1",status:"help",command:"run",syntax:cliCommandContracts.run.syntax,options:runOptionDetails()}; }',
          ].join('\n'),
        ),
      );

    if (variant === 'run') {
      inputs.set('bin/workspace-database-cli.ts', Buffer.from('export const inert = true;\n'));
      inputs.set('src/orchestration/local-work-admission.ts', Buffer.from('export const inert = true;\n'));
    }

    for (const selected of selectedSources) {
      const subject = subjects.find((row) => row.entry === selected);
      assert.ok(subject || variant === 'doc');
      inputs.set(
        selected,
        Buffer.from(
          selected === entry
            ? sourceText
            : 'export function hit() { return 7; }\nif (import.meta.main) { console.error(' +
                JSON.stringify(JSON.stringify(subject?.output)) +
                '); process.exitCode = 1; }\n',
        ),
      );
    }

    for (const selected of selectedTests.slice(1))
      inputs.set(
        selected,
        Buffer.from('import {test,expect} from "bun:test"; test("assigned inert file",()=>expect(true).toBe(true));\n'),
      );
    inputs.set(
      selectedTests[0]!,
      Buffer.from(
        [
          'import { expect, test } from "bun:test";',
          'import { spawnSync } from "node:child_process";',
          ...(variant === 'run'
            ? [
                'import { readdirSync, readFileSync, writeFileSync } from "node:fs";',
                'import path from "node:path";',
                'import { createHash } from "node:crypto";',
              ]
            : []),
          `import { hit } from "../${entry}";`,
          'test("native denial", () => {',
          '  expect(hit()).toBe(7);',
          ...subjects.flatMap((subject, index) => [
            ...(variant === 'run' && index === 1
              ? ['  spawnSync.armPrepared();']
              : variant === 'run' && index === 2
                ? ['  spawnSync.armIssue();']
                : []),
            `  const child${index} = spawnSync(process.execPath, ${JSON.stringify([
              ...(variant === 'doc' || (variant === 'run' && (index === 1 || index === 2))
                ? []
                : ['--no-env-file', '--no-install', '--config=' + path.join(root, 'bunfig.toml')]),
              path.join(root, subject.entry),
              ...subject.args,
            ])}, ${variant === 'doc' ? '{encoding:"utf8",timeout:30000,cwd:' + JSON.stringify(root) + '}' : '{encoding:"utf8",windowsHide:true,timeout:4000' + (variant === 'run' && (index === 1 || index === 2) ? ',cwd:' + JSON.stringify(root) + ',killSignal:"SIGKILL",detached:true,env:{...process.env,VIDA_PINNED_COMMAND_BUDGET_MS:"4000",VIDA_PINNED_COMMAND_DEADLINE_MS:String(Date.now()+4000)}' : variant === 'toolchain' && subject.exit === 1 ? ',env:{...process.env,VIDA_PINNED_COMMAND_BUDGET_MS:"4000",VIDA_PINNED_COMMAND_DEADLINE_MS:"1"}' : '') + '}'});`,
            `  expect(child${index}.error).toBeUndefined(); expect(child${index}.signal).toBeNull(); expect(child${index}.status).toBe(${subject.exit});`,
            `  expect(child${index}.${subject.exit === 1 ? 'stdout' : 'stderr'}).toBe("");`,
            variant === 'toolchain' || (variant === 'doc' && subject.exit === 1)
              ? `  expect(child${index}.${subject.exit === 0 ? 'stdout' : 'stderr'}).toBe(${JSON.stringify(subject.exit === 0 ? Bun.version + '\n' : subject.output)});`
              : `  expect(JSON.parse(child${index}.${subject.exit === 1 ? 'stderr' : 'stdout'})).toEqual(${JSON.stringify(subject.output)});`,
          ]),
          ...(variant === 'run'
            ? [
                `  const proofRoot = ${JSON.stringify(directory)};`,
                '  const first = readdirSync(path.join(proofRoot,"cli")).map(id => path.join(proofRoot,"cli",id,"launch.json")).find(file => JSON.parse(readFileSync(file,"utf8")).subject_role === "run-help");',
                '  expect(first).toBeDefined(); const original=readFileSync(first); const launch=JSON.parse(original.toString("utf8"));',
                '  const baseEnv={...process.env,VIDA_BUN_COVERAGE_CLI_LAUNCH:first}; const envRows=Object.entries(baseEnv).filter(([,value])=>typeof value==="string").sort(([left],[right])=>left.localeCompare(right)); expect(createHash("sha256").update(JSON.stringify(envRows)).digest("hex")).toBe(launch.environment_sha256);',
                '  const runChild = (file, extra={}) => spawnSync(process.execPath,launch.effective_argv,{cwd:launch.cwd,encoding:"utf8",windowsHide:true,timeout:4000,env:{...process.env,VIDA_BUN_COVERAGE_CLI_LAUNCH:file,...extra}});',
                '  const forged=runChild(path.join(proofRoot,"cli","00000000-0000-4000-8000-000000000000","launch.json"));',
                '  expect(forged.status).toBe(1); expect(forged.stderr).toContain("CLI proof is not a bounded regular owned file");',
                '  const mismatched=runChild(first,{VIDA_TEST_CHILD_ENV_OVERRIDE:"foreign"});',
                '  expect(mismatched.status).toBe(1); expect(mismatched.stderr).toContain("AssertionError");',
                '  try { writeFileSync(first,JSON.stringify({...launch,run_id:"stale-run"})); const stale=runChild(first); expect(stale.status).toBe(1); expect(stale.stderr).toContain("AssertionError"); } finally { writeFileSync(first,original); }',
              ]
            : []),
          '});',
        ].join('\n'),
      ),
    );

    for (const [file, bytes] of inputs) {
      for (const base of [root, snapshot]) {
        const target = path.join(base, file);
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, bytes);
      }
    }

    writeFileSync(path.join(root, 'bunfig.toml'), '[test]\n');
    symlinkSync(
      path.join(packageRoot, 'node_modules'),
      path.join(root, 'node_modules'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );

    const digests = (files: readonly string[]) =>
      files.map((file) => {
        const bytes = inputs.get(file);
        assert.ok(bytes);

        return { path: file, sha256: sha256(bytes) };
      });

    const sources = digests(selectedSources);
    const tests = selectedTests;
    const testInputs = digests(tests);

    const toolInputs = digests([
      ...coverageToolInputs,
      'src/contracts/forward-controller-values.ts',
      'src/contracts/predicate-primitives.ts',
      'bin/cli-metadata.ts',
      'bin/reconcile-cli-contracts.ts',
      ...(variant === 'run'
        ? [
            'bin/workspace-database-cli.ts',
            'src/orchestration/local-work-admission.ts',
            'src/host-state.ts',
            'src/config/workspace-database-raw.ts',
          ]
        : []),
    ]);

    const moduleInputs = capturedModuleInputs({ sources, test_inputs: testInputs, tool_inputs: toolInputs });

    if (variant === 'run') {
      assert.ok(moduleInputs.some((input) => input.path === 'src/host-state.ts'));
      assert.ok(moduleInputs.some((input) => input.path === 'src/config/workspace-database-raw.ts'));
    }

    const instrumentedSources = sources.map((source) => {
      const bytes = inputs.get(source.path)!;
      const instrumented = instrumentSource(path.join(root, source.path), bytes.toString('utf8'));
      const artifactPath = '__coverage_instrumented__/' + source.path;
      mkdirSync(path.dirname(path.join(snapshot, artifactPath)), { recursive: true });
      writeFileSync(path.join(snapshot, artifactPath), instrumented.code);

      return {
        row: {
          path: source.path,
          source_sha256: source.sha256,
          artifact_path: artifactPath,
          artifact_sha256: sha256(instrumented.code),
        },
        fileCoverage: instrumented.fileCoverage,
      };
    });

    const sourceMaps = Object.fromEntries(
      instrumentedSources.map(({ row, fileCoverage }) => [path.join(root, row.path), fileCoverage]),
    );

    const argv = [
      'test',
      '--parallel=1',
      '--no-isolate',
      '--preload',
      path.join(snapshot, 'tooling/bun-coverage-preload.ts'),
      ...tests.map((file) => './' + file),
    ];

    const manifest = {
      schema: 'VidaBunCoverageRun/v2',
      run_id: runId,
      snapshot_directory: snapshotRelative,
      source_fingerprint: sha256(JSON.stringify(sources)),
      test_fingerprint: sha256(JSON.stringify(testInputs)),
      tool_fingerprint: sha256(JSON.stringify(toolInputs)),
      runtime_executable_sha256: executableHash,
      sources,
      tests,
      test_inputs: testInputs,
      tool_inputs: toolInputs,
      module_inputs: moduleInputs,
      test_selection: {
        mode: 'focused-diagnostic',
        contour:
          variant === 'controller'
            ? 'bun-development-controller'
            : variant === 'doc'
              ? 'bun-doc-clear'
              : variant === 'toolchain'
                ? 'bun-cli-toolchain'
                : variant === 'run'
                  ? 'bun-cli-run'
                  : 'bun-cli-public-entrypoints',
        sources: selectedSources,
        tests,
      },
      active_argv: argv,
      execution_scope: { qualification: 'isolated-cli-protocol-only' },
      instrumented_sources: instrumentedSources.map(({ row }) => row),
      source_maps: sourceMaps,
    };

    const manifestPath = path.join(root, 'manifest.json');

    const childEnvironment: NodeJS.ProcessEnv = {
      ...process.env,
      BUN_OPTIONS: '',
      VIDA_BUN_COVERAGE_ROOT: root,
      VIDA_BUN_COVERAGE_MANIFEST: manifestPath,
      VIDA_BUN_COVERAGE_REPORT_DIRECTORY: directory,
      VIDA_BUN_COVERAGE_SNAPSHOT_DIRECTORY: snapshot,
      VIDA_BUN_COVERAGE_RUN_ID: runId,
      VIDA_BUN_COVERAGE_SOURCE_FINGERPRINT: manifest.source_fingerprint,
      VIDA_BUN_COVERAGE_TEST_FINGERPRINT: manifest.test_fingerprint,
      VIDA_BUN_COVERAGE_TOOL_FINGERPRINT: manifest.tool_fingerprint,
      VIDA_BUN_COVERAGE_TEST_SELECTION_MODE: manifest.test_selection.mode,
      VIDA_BUN_COVERAGE_ACTIVE_ARGV: JSON.stringify(argv),
      VIDA_BUN_COVERAGE_SHARD_ID: 'bun-test',
    };

    if (variant === 'run') Object.assign(childEnvironment, { BUN_TEST_WORKER_ID: '1', JEST_WORKER_ID: '1' });

    if (variant === 'run')
      Object.assign(manifest.execution_scope, {
        serial_environment_sha256: coverageEnvironmentSha256(childEnvironment),
      });
    const manifestBytes = Buffer.from(JSON.stringify(manifest));
    expect(focusedCliCoverage(manifest)).toBe(true);
    expect(focusedControllerCliCoverage(manifest)).toBe(variant === 'controller');
    writeFileSync(manifestPath, manifestBytes);

    const result = spawnSync(process.execPath, argv, {
      cwd: root,
      encoding: 'utf8',
      timeout: variant === 'doc' ? documentationFixtureTimeout : 4000,
      maxBuffer: 1024 * 1024,
      env: childEnvironment,
    });

    writeFileSync(path.join(root, 'child.stdout.log'), result.stdout ?? '');
    writeFileSync(path.join(root, 'child.stderr.log'), result.stderr ?? '');
    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain(
      variant === 'controller'
        ? 'Ran 1 test across 1 file.'
        : variant === 'doc'
          ? 'Ran 3 tests across 3 files.'
          : variant === 'toolchain' || variant === 'run'
            ? 'Ran 2 tests across 2 files.'
            : `Ran ${selectedTests.length} tests across ${selectedTests.length} files.`,
    );
    const reportFiles = readdirSync(directory).filter((file) => file.endsWith('.json'));
    expect(reportFiles).toHaveLength(1);
    const report = parseJsonObject(readFileSync(path.join(directory, reportFiles[0]!), 'utf8'));

    if (variant === 'run') expect(report.environment_sha256).toBe(coverageEnvironmentSha256(childEnvironment));
    expect(report.pid).toBe(result.pid);

    for (const testInput of testInputs) expect(report.loaded_inputs).toContainEqual(testInput);

    const context: CliCoverageContext = {
      root,
      snapshot,
      directory,
      manifest,
      manifest_sha256: sha256(manifestBytes),
    };

    const expectedInputs = new Map(manifest.module_inputs.map((row) => [row.path, row.sha256]));

    const validateLoaded: Parameters<typeof cliCoverageChildMaps>[4] = (rows) => {
      const loaded = new Set<string>();

      for (const value of rows) {
        const row = record(value);
        const file = z.string().parse(row.path);
        assert.equal(row.sha256, expectedInputs.get(file));
        assert.ok(!loaded.has(file));
        loaded.add(file);
      }

      return loaded;
    };

    const admit = <T>(ctx: CliCoverageContext, raw: T, exitCode = 0) =>
      cliCoverageChildMaps(ctx, raw, result.pid, exitCode, validateLoaded);

    const maps = admit(context, report.cli_children);
    expect(maps).toHaveLength(subjects.length);
    const merged = mergeCoverageShardCounters(sourceMaps, [record(report.coverage), ...maps]);
    const parent = record(record(report.coverage)[path.join(root, entry)]);
    const parentStatements = record(parent.s);
    const mergedStatements = merged[path.join(root, entry)]!.s;
    expect(Object.entries(parentStatements).some(([key, count]) => count === 0 && mergedStatements[key]! > 0)).toBe(
      true,
    );
    const children = records(report.cli_children);
    const child = children[0]!;

    const readProof = (base: string, row: JsonObject, key: 'launch' | 'receipt' | 'stdout') =>
      parseJsonObject(readFileSync(path.join(base, stringValue(record(row[key]).path)), 'utf8'));

    if (variant === 'run')
      for (const row of children) {
        const launch = readProof(directory, row, 'launch');

        const receipt = readProof(directory, row, 'receipt');

        expect(receipt.environment_sha256).toBe(launch.environment_sha256);
        expect(receipt.manifest_sha256).toBe(context.manifest_sha256);
      }

    if (variant === 'doc')
      for (const row of children) {
        const receipt = readProof(directory, row, 'receipt');

        for (const source of sources) expect(receipt.loaded_inputs).toContainEqual(source);
        expect(Object.keys(record(receipt.coverage))).toEqual([path.join(root, entry)]);
      }

    const siblings = children.slice(1);

    const childReceipt = readProof(directory, child, 'receipt');

    expect(childReceipt.loaded_inputs).not.toContainEqual(testInputs[0]);
    expect(childReceipt).not.toHaveProperty('assigned_tests');
    expect(() => admit(context, report.cli_children, 1)).toThrow();
    expect(() => admit(context, undefined)).toThrow();
    expect(() => admit(context, [])).toThrow();
    expect(() => admit(context, [child, child])).toThrow();

    if (subjects.length > 1) {
      for (const length of variant === 'public' || variant === 'run' || variant === 'doc' ? [1, 2, 4] : [1, 3])
        expect(() =>
          admit(
            context,
            Array.from({ length }, (_, index) => children[index % children.length]),
          ),
        ).toThrow();

      if (variant === 'public')
        expect(() => admit(context, [child, child, children[2]])).toThrow('Duplicate focused CLI');
    }

    for (const [key, value] of Object.entries({
      parent_pid: result.pid + 1,
      pid: result.pid,
      exit_code: expectedExit === 1 ? 0 : 1,
      signal: 'SIGTERM',
      error_observed: true,
      complete: false,
      id: '../escape',
    })) {
      expect(() => admit(context, [{ ...child, [key]: value }, ...siblings]), key).toThrow();
    }

    for (const selection of [
      { ...manifest, schema: 'VidaBunCoverageRun/v3' },
      { ...manifest, test_selection: { ...manifest.test_selection, mode: 'full-current-test-set' } },
      { ...manifest, test_selection: { ...manifest.test_selection, contour: 'foreign' } },
      { ...manifest, test_selection: { ...manifest.test_selection, sources: [] } },
      { ...manifest, tests: [] },
    ]) {
      const unselected = { ...context, manifest: selection };
      expect(focusedCliCoverage(selection)).toBe(false);
      expect(focusedControllerCliCoverage(selection)).toBe(false);
      expect(admit(unselected, undefined)).toEqual([]);
      expect(() => admit(unselected, report.cli_children)).toThrow();
    }

    const proofFiles = ['launch.json', 'receipt.json', 'terminal.json', 'stdout.log', 'stderr.log'];

    const proofs = children.map((original) => {
      const id = stringValue(original.id);
      const files = proofFiles.map((name) => ({ name, bytes: readFileSync(path.join(directory, 'cli', id, name)) }));

      return { id, files };
    });

    const negative = (
      label: string,
      mutate: (ctx: CliCoverageContext, row: JsonObject) => void,
      checkCounters = false,
      subjectIndex = 0,
      expectedError?: string,
    ) => {
      const negativeDirectory = path.join(root, 'negative', label);
      const copyContext = { ...context, directory: negativeDirectory };
      const row = structuredClone(children[subjectIndex]!);

      for (const { id, files } of proofs) {
        const targetDirectory = path.join(negativeDirectory, 'cli', id);
        mkdirSync(targetDirectory, { recursive: true });

        for (const { name, bytes } of files) writeFileSync(path.join(targetDirectory, name), bytes, { flag: 'wx' });
      }

      mutate(copyContext, row);
      expect(() => {
        const maps = admit(
          copyContext,
          children.map((original, index) => (index === subjectIndex ? row : original)),
        );

        if (checkCounters) mergeCoverageShardCounters(sourceMaps, maps);
      }, label).toThrow(expectedError);
    };

    const rewrite = (ctx: CliCoverageContext, row: JsonObject, key: string, change: (proof: JsonObject) => void) => {
      const ref = record(row[key]);
      const file = path.join(ctx.directory, stringValue(ref.path));
      const proof = parseJsonObject(readFileSync(file, 'utf8'));
      change(proof);
      const bytes = Buffer.from(JSON.stringify(proof));
      writeFileSync(file, bytes);
      ref.sha256 = sha256(bytes);
    };

    const rejectProof = (
      label: string,
      key: 'launch' | 'receipt' | 'terminal',
      change: (proof: JsonObject) => void,
      index = 0,
      message?: string,
    ) => negative(label, (ctx, row) => rewrite(ctx, row, key, change), false, index, message);

    const replaceOutput = (ctx: CliCoverageContext, row: JsonObject, stream: 'stdout' | 'stderr', bytes: Buffer) => {
      const reference = record(row[stream]);
      writeFileSync(path.join(ctx.directory, stringValue(reference.path)), bytes);
      row[stream] = { ...reference, sha256: sha256(bytes), bytes: bytes.length };
      rewrite(ctx, row, 'terminal', (proof) => {
        proof[stream] = row[stream];
      });
    };

    const rejectOutput = (label: string, index: number, key: string, value: JsonValue, message?: string) => {
      negative(
        label,
        (ctx, row) => {
          const output = readProof(ctx.directory, row, 'stdout');
          output[key] = value;
          const suffix = variant === 'doc' ? '\n' : '';
          replaceOutput(ctx, row, 'stdout', Buffer.from(JSON.stringify(output) + suffix));
        },
        false,
        index,
        message,
      );
    };

    const rejectStream = (label: string, index: number, stream: 'stdout' | 'stderr', text: string) =>
      negative(label, (ctx, row) => replaceOutput(ctx, row, stream, Buffer.from(text)), false, index);

    const rewriteWorkState = (ctx: CliCoverageContext, row: JsonObject, change: (work: JsonObject) => void) =>
      rewrite(ctx, row, 'receipt', (proof) => {
        const sql = record(proof.consumed_sql);
        const operations = records(sql.operations);

        const workRead = operations.find((operation) => {
          const bindings = operation.arguments;

          return (
            operation.method === 'Statement.get' &&
            Array.isArray(bindings) &&
            bindings[1] === 'work' &&
            bindings[2] === workId &&
            /\bfrom agent_host_state\b/iu.test(stringValue(operation.sql))
          );
        });

        assert.ok(workRead);
        const workRow = record(workRead.result);
        const rawBytes = record(workRow.raw_payload_bytes);
        const payloadId = numberValue(rawBytes.ref);
        const oldPayload = stringValue(workRow.payload);
        const decoded = parseJsonObject(oldPayload);
        change(decoded);
        const bytes = Buffer.from(JSON.stringify(decoded));

        const payload = records(sql.payloads).find((candidate) => candidate.payload_id === payloadId);

        assert.ok(payload);
        payload.byte_length = bytes.length;
        payload.base64 = bytes.toString('base64');

        for (const operation of operations) {
          const results = Array.isArray(operation.result)
            ? jsonValues(operation.result)
            : operation.result === null || operation.result === undefined
              ? []
              : [operation.result];

          for (const value of results) {
            if (!isJsonObject(value)) continue;
            const resultRow = value;

            if (!Object.hasOwn(resultRow, 'raw_payload_bytes')) continue;
            const resultBytes = record(resultRow.raw_payload_bytes);

            if (resultBytes.ref !== payloadId || resultRow.payload !== oldPayload) continue;
            resultRow.payload = bytes.toString('utf8');
            resultRow.digest = sha256(bytes);
            resultBytes.byte_length = bytes.length;
          }
        }
      });

    if (variant === 'run') {
      const preparedChild = children.find((row) => row.subject_role === 'run-admission-prepared');
      const issueChildIndex = children.findIndex((row) => row.subject_role === 'run-issue-wave');
      assert.ok(preparedChild);
      assert.ok(issueChildIndex >= 0);

      const preparedReceipt = readProof(directory, preparedChild, 'receipt');

      const issueChild = children[issueChildIndex]!;

      const issueReceipt = readProof(directory, issueChild, 'receipt');

      const issueInputs = record(issueReceipt.consumed_inputs);

      const issueIntakeStream = records(issueInputs.streams).find((stream) => stream.role === 'intake');

      assert.ok(issueIntakeStream);
      expect(issueIntakeStream.path).toBe(path.join(fixtureRoot, stringValue(runFixture!.admittedIntakePath)));
      expect(issueIntakeStream.sha256).toBe(runFixture!.admittedIntakeSha256);

      const issueLaunch = readProof(directory, issueChild, 'launch');

      const preparedBinding = record(issueLaunch.prepared);
      const issueTargets = records(preparedBinding.issue_targets);
      const issueIntakeTarget = issueTargets.find((target) => target.role === 'intake');
      assert.ok(issueIntakeTarget);
      expect(issueIntakeTarget.path).toBe(issueIntakeStream.path);
      const origin = record(issueIntakeTarget.origin);

      const preparedIntakeStream = records(record(preparedReceipt.consumed_inputs).streams).find(
        (stream) => stream.role === 'intake',
      );

      assert.ok(preparedIntakeStream);
      expect(origin.path).toBe(preparedIntakeStream.path);
      expect(origin.sha256).toBe(preparedIntakeStream.sha256);
      expect(issueIntakeStream.sha256).not.toBe(preparedIntakeStream.sha256);
      const evidence = record(preparedReceipt.consumed_inputs);
      const streams = records(evidence.streams);
      const operations = records(evidence.operations);
      expect(streams).toHaveLength(6);
      expect(operations).toHaveLength(7);
      expect(preparedReceipt.pinned_budget_ms).toBe('4000');
      expect(preparedReceipt.pinned_deadline_ms).toBe(readProof(directory, preparedChild, 'launch').deadline_ms);

      for (const stream of streams) {
        const streamOperations = operations.filter((operation) => operation.stream_id === stream.id);

        if (stream.read_method === 'readFileSync' || stream.read_method === 'readFileDescriptorBoundedSync') {
          expect(streamOperations).toHaveLength(1);
          expect(streamOperations[0]!.read_method).toBe(stream.read_method);
          expect(streamOperations[0]!.bytes_read).toBe(stream.bytes);

          if (stream.read_method === 'readFileSync') expect(streamOperations[0]!.eof).toBe(true);
          else {
            expect(streamOperations[0]!.eof).toBe(false);
            expect(streamOperations[0]!.complete_result).toBe(true);
          }
        } else {
          expect(stream.read_method).toBe('readSync');
          expect(streamOperations.filter((operation) => numberValue(operation.bytes_read) > 0)).toHaveLength(1);
          expect(
            streamOperations.filter((operation) => numberValue(operation.bytes_read) === 0 && operation.eof === true),
          ).toHaveLength(1);
        }
      }

      const runtimeConfigStream = streams.find((stream) => stream.role === 'runtime-config');
      assert.ok(runtimeConfigStream);
      expect(operations.filter((operation) => operation.stream_id === runtimeConfigStream.id)).toHaveLength(1);
      expect(
        operations.every(
          (operation) =>
            operation.requested_position === null || operation.requested_position === operation.file_position,
        ),
      ).toBe(true);
      const operationPayloads = records(evidence.payloads);
      expect(operationPayloads).toHaveLength(6);
      const unread = records(evidence.opens_without_observed_reads);
      expect(unread).toHaveLength(7);
      expect(unread.every((row) => row.closed === true)).toBe(true);
      const unreadIds = new Set(unread.map((row) => row.id));
      expect(operations.some((row) => unreadIds.has(row.stream_id))).toBe(false);

      const rejectWork = (label: string, change: (work: JsonObject) => void, message: string) =>
        negative(label, (ctx, row) => rewriteWorkState(ctx, row, change), false, issueChildIndex, message);

      const rejectArtifact = (label: string, key: 'path' | 'sha256', value: string) =>
        rejectWork(
          label,
          (work) => {
            const intakeArtifact = records(work.artifacts).find(
              (artifact) => artifact.artifact_id === 'local-session-intake',
            );

            assert.ok(intakeArtifact);
            intakeArtifact[key] = value;
          },
          'Work local-session-intake artifact differs from the observed issue input.',
        );

      const rejectContract = (
        label: string,
        kind: 'scope' | 'acceptance',
        key: 'path' | 'sha256',
        value: string,
        message: string,
      ) =>
        rejectWork(
          label,
          (work) => {
            record(record(work.contracts)[kind])[key] = value;
          },
          message,
        );

      const rejectBinding = (label: string, key: string, message: string) =>
        rejectWork(
          label,
          (work) => {
            record(work.binding)[key] = 'b'.repeat(64);
          },
          message,
        );

      rejectProof(
        'issue-target-cannot-fall-back-to-original-intake',
        'launch',
        (proof) => {
          const prepared = record(proof.prepared);
          const targets = records(prepared.issue_targets);
          const intake = targets.find((target) => target.role === 'intake');
          assert.ok(intake);
          const preparedArgv = stringArraySchema.parse(prepared.argv);
          const intakeIndex = preparedArgv.indexOf('--intake');
          intake.path = preparedArgv[intakeIndex + 1];
        },
        issueChildIndex,
        'Prepared issue targets differ from the checked work binding.',
      );
      rejectArtifact(
        'issue-work-artifact-path-must-match-consumed-canonical-intake',
        'path',
        '.agent/work/' + workId + '/intake.json',
      );
      rejectArtifact('issue-work-artifact-digest-must-match-consumed-canonical-intake', 'sha256', 'f'.repeat(64));
      rejectBinding(
        'issue-work-source-revision-must-match-argv',
        'work_source_revision',
        'Work source revision differs from argv',
      );
      rejectContract(
        'issue-work-scope-contract-path-must-be-project-relative',
        'scope',
        'path',
        '../scope.json',
        'Work scope contract path escapes the project root',
      );
      rejectContract(
        'issue-work-scope-contract-path-must-not-be-absolute',
        'scope',
        'path',
        '/scope.json',
        'Work scope contract path must be relative to the project root',
      );
      rejectContract(
        'issue-work-scope-contract-digest-must-match-captured-input',
        'scope',
        'sha256',
        'b'.repeat(64),
        'Work scope contract does not match one parent-preparation metadata row',
      );
      rejectBinding(
        'issue-work-scope-binding-must-match-captured-contract',
        'scope_contract_digest',
        'Work scope binding differs from its captured contract',
      );
      rejectContract(
        'issue-work-acceptance-contract-path-must-stay-within-project-root',
        'acceptance',
        'path',
        '../acceptance.json',
        'Work acceptance contract path escapes the project root',
      );
      rejectContract(
        'issue-work-acceptance-contract-digest-must-match-captured-input',
        'acceptance',
        'sha256',
        'b'.repeat(64),
        'Work acceptance contract does not match one parent-preparation metadata row',
      );
      rejectBinding(
        'issue-work-acceptance-binding-must-match-captured-contract',
        'acceptance_manifest_digest',
        'Work acceptance binding differs from its captured contract',
      );

      const findHostRead = (operations: JsonObject[], kind: 'work' | 'ledger') => {
        const hostRead = operations.find((operation) => {
          const bindings = z.array(jsonValueSchema).safeParse(operation.arguments);

          return (
            operation.method === 'Statement.get' &&
            bindings.success &&
            bindings.data[1] === kind &&
            /\bfrom agent_host_state\b/iu.test(stringValue(operation.sql))
          );
        });

        assert.ok(hostRead);

        return hostRead;
      };

      rejectProof(
        'issue-delete-returning-is-not-a-work-read',
        'receipt',
        (proof) => {
          const operations = records(record(proof.consumed_sql).operations);

          const workRead = findHostRead(operations, 'work');
          workRead.sql =
            'DELETE FROM agent_host_state WHERE workspace_id = ? AND kind = ? AND id = ? RETURNING workspace_id,kind,id,revision,payload,digest,raw_payload_bytes';
        },
        issueChildIndex,
        'no exact Work read row observed',
      );
      rejectProof(
        'issue-duplicate-ledger-claim-cannot-hide-a-missing-claim',
        'receipt',
        (proof) => {
          const sql = record(proof.consumed_sql);
          const operations = records(sql.operations);
          const ledgerRead = findHostRead(operations, 'ledger');
          const ledgerRow = record(ledgerRead.result);
          const ledgerPayload = parseJsonObject(stringValue(ledgerRow.payload));
          const claims = records(ledgerPayload.claims);
          assert.equal(claims.length, 2);
          const first = record(claims[0]);
          const second = record(claims[1]);
          assert.notEqual(first.claim_id, second.claim_id);
          ledgerPayload.claims = [first, { ...first }];

          const bytes = Buffer.from(JSON.stringify(ledgerPayload));
          const payloads = records(sql.payloads);
          const payloadId = payloads.length + 1;
          payloads.push({ payload_id: payloadId, byte_length: bytes.length, base64: bytes.toString('base64') });
          ledgerRow.payload = bytes.toString('utf8');
          ledgerRow.digest = sha256(bytes);
          ledgerRow.raw_payload_bytes = { type: 'blob', ref: payloadId, byte_length: bytes.length };
        },
        issueChildIndex,
        'current ticket claim does not join exactly one active ledger row',
      );
      rejectProof(
        'issue-work-read-from-unwitnessed-same-file-connection',
        'receipt',
        (proof) => {
          const sql = record(proof.consumed_sql);
          const connections = records(sql.connections);
          const operations = records(sql.operations);
          const witnessed = record(connections[0]);
          const foreignId = 'unwitnessed-same-file-connection';
          connections.push({ connection_id: foreignId, file_identity: witnessed.file_identity });

          for (const operation of operations)
            if (operation.method === 'Statement.get' && /\bfrom agent_host_state\b/iu.test(stringValue(operation.sql)))
              operation.connection_id = foreignId;
        },
        issueChildIndex,
        'no exact Work read row observed',
      );
      rejectProof(
        'issue-journal-cas-on-different-host-connection',
        'receipt',
        (proof) => {
          const sql = record(proof.consumed_sql);
          const host = records(sql.host_opens);
          const operations = records(sql.operations);

          const cas = operations.find(
            (operation) =>
              operation.method === 'Statement.run' &&
              stringValue(operation.sql).startsWith('UPDATE agent_host_mastra_session_ledger'),
          );

          assert.ok(cas);
          cas.connection_id = host[1]!.connection_id;
        },
        issueChildIndex,
        'Journal CAS changed connection from its initial Host Journal read',
      );
      negative(
        'issue-output-must-match-new-journal-issue',
        (ctx, row) => {
          const stdout = record(row.stdout);
          const outputPath = path.join(ctx.directory, stringValue(stdout.path));
          const output = parseJsonObject(readFileSync(outputPath, 'utf8'));
          const issued = records(output.issued_actions);
          const newest = issued.at(-1);
          assert.ok(newest);
          newest.issue_id = 'unrelated-prior-issue';
          const bytes = Buffer.from(JSON.stringify(output));
          writeFileSync(outputPath, bytes);
          stdout.sha256 = sha256(bytes);
          stdout.bytes = bytes.length;
          rewrite(ctx, row, 'terminal', (proof) => {
            proof.stdout = row.stdout;
          });
        },
        false,
        issueChildIndex,
        'CLI issue differs from final Journal payload',
      );

      rejectProof(
        'run-prepared-read-position-discontinuous',
        'receipt',
        (proof) => {
          const receiptEvidence = record(proof.consumed_inputs);
          const reads = records(receiptEvidence.operations);
          reads.find((operation) => numberValue(operation.bytes_read) > 0)!.file_position = 1;
        },
        1,
        'Prepared CLI read position is discontinuous.',
      );
      rejectProof(
        'run-prepared-read-requested-position',
        'receipt',
        (proof) => {
          const reads = records(record(proof.consumed_inputs).operations);
          reads[0]!.requested_position = numberValue(reads[0]!.file_position) + 1;
        },
        1,
        'Prepared CLI requested read position is inconsistent.',
      );
      rejectProof(
        'run-prepared-read-byte-count',
        'receipt',
        (proof) => {
          const receiptEvidence = record(proof.consumed_inputs);
          const reads = records(receiptEvidence.operations);
          const operation = reads.find((candidate) => numberValue(candidate.bytes_read) > 0)!;
          operation.bytes_read = numberValue(operation.bytes_read) - 1;
        },
        1,
        'Prepared CLI read byte count differs from its payload.',
      );
      rejectProof(
        'run-prepared-read-payload-path',
        'receipt',
        (proof) => {
          const receiptEvidence = record(proof.consumed_inputs);
          const payloads = records(receiptEvidence.payloads);
          const reads = records(receiptEvidence.operations);
          const operation = reads.find((candidate) => numberValue(candidate.bytes_read) > 0)!;
          operation.payload_id = payloads.find((payload) => payload.id !== operation.payload_id)!.id;
        },
        1,
        'Prepared CLI read payload differs from its input path.',
      );
      negative(
        'run-prepared-wrong-in-root-role-path',
        (ctx, row) => {
          const wrongPath = path.join(fixtureRoot, 'selected.txt');
          rewrite(ctx, row, 'terminal', (proof) => {
            for (const key of ['parent_inputs_before', 'parent_inputs_after']) {
              const parentInputs = records(proof[key]);
              const runtimeConfig = parentInputs.find((input) => input.role === 'runtime-config');
              assert.ok(runtimeConfig);
              runtimeConfig.path = wrongPath;
              runtimeConfig.realpath = wrongPath;
            }
          });
          rewrite(ctx, row, 'receipt', (proof) => {
            const receiptEvidence = record(proof.consumed_inputs);

            for (const stream of records(receiptEvidence.streams))
              if (stream.role === 'runtime-config') stream.path = wrongPath;

            for (const payload of records(receiptEvidence.payloads))
              if (payload.path === path.join(fixtureRoot, 'agent-runtime.config.v1.yaml')) payload.path = wrongPath;

            for (const operation of records(receiptEvidence.operations))
              if (operation.role === 'runtime-config') operation.path = wrongPath;
          });
        },
        false,
        1,
        'Prepared CLI runtime-config path differs from its fixed role.',
      );
      rejectProof(
        'run-prepared-read-missing-scope-role',
        'receipt',
        (proof) => {
          const receiptEvidence = record(proof.consumed_inputs);
          const allStreams = records(receiptEvidence.streams);

          const removedPayloadIds = new Set(
            allStreams
              .filter((stream) => stream.role === 'scope')
              .flatMap((stream) => stringArraySchema.parse(stream.payload_ids)),
          );

          receiptEvidence.streams = allStreams.filter((stream) => stream.role !== 'scope');
          const allOperations = records(receiptEvidence.operations);
          const operations = allOperations.filter((operation) => operation.role !== 'scope');
          operations.forEach((operation, index) => {
            operation.sequence = index + 1;
          });
          receiptEvidence.operations = operations;
          const payloads = records(receiptEvidence.payloads);
          const keptPayloads = payloads.filter((payload) => !removedPayloadIds.has(stringValue(payload.id)));
          receiptEvidence.payloads = keptPayloads;
          const limits = record(receiptEvidence.limits);
          limits.operations = operations.length;
          limits.unique_bytes = keptPayloads.reduce(
            (total, payload) => total + Buffer.from(stringValue(payload.bytes), 'base64').length,
            0,
          );
        },
        1,
        'Prepared CLI consumed input role is missing.',
      );

      for (const state of ['present', 'unknown', 'missing'] as const)
        negative(
          'run-prepared-group-' + state,
          (ctx, row) => {
            if (state === 'missing') delete row.process_group_state;
            else row.process_group_state = state;
            rewrite(ctx, row, 'terminal', (proof) => {
              if (state === 'missing') delete proof.process_group_state;
              else proof.process_group_state = state;
            });
          },
          false,
          1,
          'Prepared CLI owned process group is not gone.',
        );

      const changeTimeout = (proof: JsonObject, timeout: number, budget: string, increase: number) => {
        record(proof.native_options).timeout = timeout;
        proof.budget_ms = budget;
        proof.deadline_ms = String(Number(stringValue(proof.deadline_ms)) + increase);
      };

      rejectProof(
        'run-prepared-clock-receipt-mismatch',
        'launch',
        (proof) => {
          changeTimeout(proof, 5000, '5000', 1000);
        },
        1,
        'Prepared CLI budget differs from native child observation.',
      );
      rejectProof(
        'run-prepared-deadline-receipt-mismatch',
        'launch',
        (proof) => {
          proof.deadline_ms = String(Number(stringValue(proof.deadline_ms)) + 1000);
        },
        1,
        'Prepared CLI deadline differs from native child observation.',
      );
      rejectProof(
        'run-prepared-clock-limit',
        'launch',
        (proof) => {
          changeTimeout(proof, 60_001, '60001', 56_001);
        },
        1,
        'Prepared CLI timeout exceeds its bounded native contract.',
      );
      negative(
        'run-prepared-distinct-id-duplicate-subject',
        (ctx, row) => {
          const duplicate = structuredClone(child);
          const id = randomUUID();
          const targetDirectory = path.join(ctx.directory, 'cli', id);
          mkdirSync(targetDirectory, { recursive: true });
          const sourceLaunchPath = path.join(ctx.directory, stringValue(record(child.launch).path));
          const launch = parseJsonObject(readFileSync(sourceLaunchPath, 'utf8'));
          launch.id = id;
          const bytes = Buffer.from(JSON.stringify(launch));
          const launchPath = path.join(targetDirectory, 'launch.json');
          writeFileSync(launchPath, bytes);
          duplicate.id = id;
          duplicate.launch = { path: 'cli/' + id + '/launch.json', sha256: sha256(bytes) };
          Object.assign(row, duplicate);
        },
        false,
        1,
        'Duplicate focused CLI subject.',
      );
    }

    for (const [key, value] of Object.entries({
      run_id: randomUUID(),
      parent_pid: result.pid + 1,
      pid: result.pid,
      exit_code: expectedExit === 1 ? 0 : 1,
      manifest_sha256: '0'.repeat(64),
      runtime_executable_sha256: '0'.repeat(64),
      source_fingerprint: '0'.repeat(64),
      test_fingerprint: '0'.repeat(64),
      tool_fingerprint: '0'.repeat(64),
      module_inputs: [],
      environment_sha256: '0'.repeat(64),
      argv: [],
      exec_argv: [],
      external_module_inputs: [{}],
      loaded_inputs: [],
      coverage: {},
    }))
      rejectProof('receipt-' + key, 'receipt', (proof) => {
        proof[key] = value;
      });

    for (const [key, value] of Object.entries({
      original_argv: [],
      effective_argv: [],
      cwd: '/',
      entry: {},
      preload: {},
      manifest_sha256: '0'.repeat(64),
      environment_sha256: '0'.repeat(64),
    }))
      rejectProof('launch-' + key, 'launch', (proof) => {
        proof[key] = value;
      });
    rejectProof('capture-unavailable', 'terminal', (proof) => {
      proof.capture_available = false;
    });

    for (const counter of ['missing', 'negative', 'unsafe'])
      negative(
        'counter-' + counter,
        (ctx, row) =>
          rewrite(ctx, row, 'receipt', (proof) => {
            const file = record(record(proof.coverage)[path.join(root, entry)]);
            const statements = record(file.s);
            const key = Object.keys(statements)[0]!;

            if (counter === 'missing') delete statements[key];
            else statements[key] = counter === 'negative' ? -1 : Number.MAX_SAFE_INTEGER + 1;
          }),
        true,
      );
    negative('missing-output', (ctx, row) => rmSync(path.join(ctx.directory, stringValue(record(row.stderr).path))));
    negative('changed-output', (ctx, row) =>
      writeFileSync(path.join(ctx.directory, stringValue(record(row.stderr).path)), '{}'),
    );

    if (variant === 'doc') {
      rejectProof(
        'documentation-missing-entry-counter',
        'receipt',
        (proof) => {
          delete record(proof.coverage)[path.join(root, entry)];
        },
        0,
        'Foreign or unloaded CLI Source counter.',
      );
      rejectProof(
        'documentation-extra-source-counter',
        'receipt',
        (proof) => {
          const maps = record(proof.coverage);
          maps[path.join(root, selectedSources[0]!)] = maps[path.join(root, entry)];
        },
        0,
        'Foreign or unloaded CLI Source counter.',
      );

      for (const [key, value] of Object.entries({
        status: 'blocked',
        path: 'foreign',
        sha256: 'invalid',
        checkpoint_digest: 'invalid',
      }))
        rejectOutput('documentation-baseline-' + key, 0, key, value, String(value));
      rejectOutput('documentation-baseline-extra-field', 0, 'foreign', true, 'foreign');
      rejectStream('documentation-baseline-stderr', 0, 'stderr', 'foreign\n');

      for (const [key, value] of Object.entries({
        command: 'foreign',
        syntax: 'foreign',
        options: [],
        status: 'blocked',
        schema: 'foreign',
      }))
        rejectOutput('documentation-help-' + key, 2, key, value);
      rejectStream('documentation-help-stderr', 2, 'stderr', 'foreign\n');
      rejectProof(
        'documentation-help-missing-metadata',
        'receipt',
        (proof) => {
          proof.loaded_inputs = records(proof.loaded_inputs).filter((input) => input.path !== 'bin/cli-metadata.ts');
        },
        2,
        'Documentation help metadata module was not loaded: bin/cli-metadata.ts',
      );
      rejectProof(
        'documentation-help-foreign-argv',
        'launch',
        (proof) => {
          proof.original_argv = [...subjects[2]!.args, '--extra'];
        },
        2,
        'Foreign focused CLI subject.',
      );

      rejectStream('documentation-invalid-stdout', 1, 'stdout', 'foreign\n');
      rejectStream('documentation-invalid-stderr', 1, 'stderr', 'documentation CLEAR mode invalid extra\n');
      rejectProof(
        'documentation-swapped-role',
        'launch',
        (proof) => {
          proof.subject_role = 'documentation-invalid-mode';
        },
        0,
        'Foreign focused CLI subject.',
      );
      rejectProof(
        'documentation-invalid-foreign-argv',
        'launch',
        (proof) => {
          proof.original_argv = [...subjects[1]!.args, '--extra'];
        },
        1,
        'Foreign focused CLI subject.',
      );
    }

    if (variant === 'run') {
      for (const [key, value] of Object.entries({
        command: 'scope',
        syntax: 'foreign',
        options: [],
        status: 'blocked',
        schema: 'foreign',
      }))
        rejectOutput('run-help-' + key, 0, key, value);
      rejectProof(
        'run-prepared-parent-input-drift',
        'terminal',
        (proof) => {
          const inputs = records(proof.parent_inputs_after);
          inputs[0] = { ...inputs[0], sha256: '0'.repeat(64) };
        },
        1,
      );
      rejectProof(
        'run-prepared-role-foreign-argv',
        'launch',
        (proof) => {
          proof.original_argv = ['--help'];
        },
        1,
      );
      rejectProof(
        'run-metadata-unloaded',
        'receipt',
        (proof) => {
          assert.ok(Array.isArray(proof.loaded_inputs));
          proof.loaded_inputs = proof.loaded_inputs.filter((input) => record(input).path !== 'bin/cli-metadata.ts');
        },
        0,
        'Run help metadata module was not loaded: bin/cli-metadata.ts',
      );
      rejectProof(
        'run-operation-loaded',
        'receipt',
        (proof) => {
          assert.ok(Array.isArray(proof.loaded_inputs));

          const operation = manifest.module_inputs.find((input) => input.path === 'bin/workspace-database-cli.ts');

          assert.ok(operation);
          const loadedInputs = records(proof.loaded_inputs);
          proof.loaded_inputs = [...loadedInputs, operation];
        },
        0,
        'Run help loaded operation-only runtime modules.',
      );
    }

    if (variant === 'toolchain') {
      negative(
        'duplicate-clock-profile',
        (ctx, row) => {
          const clock = children[1]!;

          const clockLaunch = readProof(ctx.directory, clock, 'launch');

          const clockReceipt = readProof(ctx.directory, clock, 'receipt');

          row.exit_code = 1;
          row.subject_role = clock.subject_role;
          rewrite(ctx, row, 'launch', (proof) => {
            for (const key of ['subject_role', 'original_argv', 'effective_argv', 'environment_sha256'])
              proof[key] = clockLaunch[key];
          });
          rewrite(ctx, row, 'receipt', (proof) => {
            proof.exit_code = 1;
            proof.subject_role = clock.subject_role;

            for (const key of ['argv', 'exec_argv', 'environment_sha256']) proof[key] = clockReceipt[key];
          });

          for (const [key, bytes] of [
            ['stdout', Buffer.alloc(0)],
            ['stderr', Buffer.from('Execution budget exhausted before child launch.\n')],
          ] as const) {
            const ref = record(row[key]);
            writeFileSync(path.join(ctx.directory, stringValue(ref.path)), bytes);
            ref.sha256 = sha256(bytes);
            ref.bytes = bytes.length;
          }

          rewrite(ctx, row, 'terminal', (proof) => {
            proof.exit_code = 1;
            proof.subject_role = clock.subject_role;
            proof.stdout = row.stdout;
            proof.stderr = row.stderr;
          });
        },
        false,
        0,
        'Duplicate focused CLI subject.',
      );

      const rejectClockStream = (label: string, index: number, key: 'stdout' | 'stderr', bytes: Buffer) =>
        negative(
          label,
          (ctx, row) => {
            const ref = record(row[key]);
            writeFileSync(path.join(ctx.directory, stringValue(ref.path)), bytes);
            ref.sha256 = sha256(bytes);
            ref.bytes = bytes.length;
            rewrite(ctx, row, 'terminal', (proof) => {
              proof[key] = ref;
            });
          },
          false,
          index,
        );

      rejectClockStream('noncanonical-version-line', 0, 'stdout', Buffer.from(Bun.version + '\nextra\n'));
      rejectClockStream('noncanonical-clock-denial', 1, 'stderr', Buffer.from('Wrong rejection.\n'));

      const clockArguments = [
        '--no-env-file',
        '--no-install',
        '--config=' + path.join(root, 'bunfig.toml'),
        path.join(root, entry),
        'tooling/run-bun-coverage.ts',
      ];

      for (const deadline of [undefined, '2']) {
        const observer = createCliCoverageObserver(context, {
          spawnSync: () => assert.fail('Wrong environment launched'),
        });

        expect(() =>
          observer.spawnSync(process.execPath, clockArguments, {
            encoding: 'utf8',
            windowsHide: true,
            timeout: 4000,
            env: {
              ...process.env,
              VIDA_PINNED_COMMAND_BUDGET_MS: '4000',
              VIDA_PINNED_COMMAND_DEADLINE_MS: deadline,
            },
          }),
        ).toThrow('exact scenario environment');
      }

      const withoutPin = {
        ...context,
        manifest: { ...manifest, tool_inputs: manifest.tool_inputs.filter((item) => item.path !== '.bun-version') },
      };

      expect(() => admit(withoutPin, report.cli_children)).toThrow('Captured Bun pin is missing.');
    }

    const originalReceipt = path.join(directory, stringValue(record(child.receipt).path));

    const removeReceipt = (ctx: CliCoverageContext, row: JsonObject) => {
      const target = path.join(ctx.directory, stringValue(record(row.receipt).path));
      rmSync(target);

      return target;
    };

    if (process.platform === 'win32') {
      const linkedProofRoot = path.join(root, 'negative', 'junction');
      mkdirSync(linkedProofRoot, { recursive: true });
      symlinkSync(path.join(directory, 'cli'), path.join(linkedProofRoot, 'cli'), 'junction');
      expect(() => admit({ ...context, directory: linkedProofRoot }, report.cli_children)).toThrow();
    } else {
      negative('symlink', (ctx, row) => {
        const target = removeReceipt(ctx, row);
        symlinkSync(originalReceipt, target, 'file');
      });
    }

    negative('hardlink', (ctx, row) => {
      const target = removeReceipt(ctx, row);
      linkSync(originalReceipt, target);
    });
    negative('oversized', (ctx, row) =>
      writeFileSync(path.join(ctx.directory, stringValue(record(row.receipt).path)), Buffer.alloc(4 * 1024 * 1024 + 1)),
    );
    passed = true;
  } finally {
    if (passed) {
      rmSync(root, { recursive: true, force: true });

      if (runFixtureRoot) rmSync(runFixtureRoot, { recursive: true, force: true });
    } else {
      console.error(
        'Preserved failed CLI coverage protocol fixture at ' +
          root +
          (runFixtureRoot ? ' and consumer fixture at ' + runFixtureRoot : ''),
      );
    }
  }
};

export { protocol };
