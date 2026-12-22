import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { executionBudget } from '../../bin/bun.ts';
import { nativeMutationMechanicsWorkerCommand } from '../../tooling/mutation-batch-pilot.ts';
import { executeMutationCommand } from '../../tooling/mutation-evidence.ts';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { isNumberValue } from '../../src/contracts/predicate-primitives.ts';

const workerSource = `
import { readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const id=process.env.WORKER_ID;
const mode=process.env.WORKER_MODE;
const output=mode==='overlay'?process.env.REPORT_DIRECTORY:process.env.WORKER_OUTPUT;
const denied=[];
for(const file of [process.env.SHARED_INPUT,process.env.SHARED_DESCRIPTOR,'subject.ts',path.join(process.env.WORKER_SIBLING,'forbidden')]){
  try{writeFileSync(file,'changed')}catch(error){if(error.code==='EROFS'||error.code==='EACCES'||(mode==='overlay'&&error.code==='ENOENT'))denied.push(file);else throw error}
}
writeFileSync('.tmp/owned',id);
writeFileSync('/tmp/owned',id);
const observed={id,pid:process.pid,pid1:readFileSync('/proc/1/comm','utf8').trim(),namespace:readlinkSync('/proc/self/ns/pid'),
  ...(mode==='overlay'?{report:output,cwd:process.cwd()}:{}),
  denied:denied.length,input:readFileSync(process.env.SHARED_INPUT,'utf8'),scratch:readFileSync('.tmp/owned','utf8'),
  temporary:readFileSync('/tmp/owned','utf8'),cache:process.env.BUN_RUNTIME_TRANSPILER_CACHE_PATH};
if(mode==='descendant'){
  const child=Bun.spawn([process.execPath,'--no-env-file','--no-install','tooling/descendant.ts'],{detached:true,stdout:'ignore',stderr:'ignore'});
  child.unref();
  while(!await Bun.file(path.join(output,'descendant-ready')).exists())await Bun.sleep(5);
}
writeFileSync(path.join(output,'ready.json'),JSON.stringify(observed));
console.log(JSON.stringify(observed));
console.error('worker-stderr:'+id);
if(mode==='signal')process.kill(process.pid,'SIGTERM');
if(mode==='hang')await new Promise(()=>setInterval(()=>{},1000));
while(!await Bun.file(path.join(output,'go')).exists())await Bun.sleep(5);
writeFileSync(path.join(output,'done'),id);
`;

export function fixture(storage = tmpdir(), count = 2) {
  const repositoryRoot = mkdtempSync(path.join(storage, 'native-mutation-mechanics-'));
  const directory = path.join(repositoryRoot, '.tmp/operation');
  const sandbox = path.join(directory, 'inputs/sandbox');
  mkdirSync(path.join(sandbox, 'tooling'), { recursive: true });
  mkdirSync(path.join(sandbox, '.tmp'));
  const sharedInput = path.join(repositoryRoot, 'input.txt');
  const sharedDescriptor = path.join(directory, 'fixture.inputs.json');
  writeFileSync(sharedInput, 'immutable input');
  writeFileSync(sharedDescriptor, '{"immutable":true}');
  writeFileSync(path.join(sandbox, 'subject.ts'), 'export const value = 1;\n');
  writeFileSync(
    path.join(sandbox, 'tooling/mutation-command-runner.ts'),
    workerSource + '\n/*' + 'x'.repeat(5000) + '*/',
  );
  writeFileSync(
    path.join(sandbox, 'tooling/descendant.ts'),
    `
    await Bun.write(process.env.WORKER_OUTPUT+'/descendant-ready',JSON.stringify({pid:process.pid}));
    setInterval(()=>{},1000);
  `,
  );

  const outputs = ['first', 'second', 'third', 'fourth'].slice(0, count).map((id) => {
    const output = path.join(directory, 'outputs', id);

    for (const leaf of ['scratch', 'tmp/bun-install-cache']) mkdirSync(path.join(output, leaf), { recursive: true });

    return output;
  });

  const bwrap = Bun.which('bwrap') ?? path.join(repositoryRoot, 'fixture-bwrap');
  const tini = Bun.which('tini') ?? path.join(repositoryRoot, 'fixture-tini');

  return { repositoryRoot, directory, sandbox, sharedInput, sharedDescriptor, outputs, bwrap, tini };
}

export function commands(current: ReturnType<typeof fixture>) {
  return current.outputs.map((outputRoot) =>
    nativeMutationMechanicsWorkerCommand({
      bwrap: current.bwrap,
      tini: current.tini,
      executable: process.execPath,
      repositoryRoot: current.repositoryRoot,
      sandbox: current.sandbox,
      outputRoot,
    }),
  );
}

export function launch(
  current: ReturnType<typeof fixture>,
  prepared: string[],
  index: number,
  mode: string,
  budget: ReturnType<typeof executionBudget>,
  maximumMs = 1500,
) {
  const output = current.outputs[index]!;

  return executeMutationCommand(prepared, current.sandbox, budget.remaining(maximumMs), {
    ownedProcessGroup: true,
    terminationGraceMs: 300,
    forceWaitMs: 300,
    stdoutFile: path.join(output, 'stdout.log'),
    stderrFile: path.join(output, 'stderr.log'),
    env: {
      ...process.env,
      WORKER_ID: String(index),
      WORKER_MODE: mode,
      WORKER_OUTPUT: output,
      WORKER_SIBLING: current.outputs[(index + 1) % current.outputs.length],
      SHARED_INPUT: current.sharedInput,
      SHARED_DESCRIPTOR: current.sharedDescriptor,
      REPORT_DIRECTORY: current.directory,
    },
  }).then((result) => {
    writeFileSync(path.join(output, 'execution.json'), JSON.stringify(result));

    return result;
  });
}

export async function waitForFile(file: string): Promise<void> {
  const deadline = performance.now() + 1000;

  while (!existsSync(file)) {
    if (performance.now() >= deadline) throw new Error('Native mechanics handshake did not arrive.');
    await Bun.sleep(5);
  }
}

export async function observedNamespaceInit(stdout: string): Promise<number> {
  const deadline = performance.now() + 1000;

  for (;;) {
    const text = readFileSync(stdout, 'utf8');
    const end = text.indexOf('}');

    if (end >= 0) {
      const info: unknown = JSON.parse(text.slice(0, end + 1));

      if (
        !isRecord(info) ||
        !isNumberValue(info['child-pid']) ||
        !Number.isSafeInteger(info['child-pid']) ||
        info['child-pid'] <= 0
      )
        throw new Error('Native bubblewrap child identity is absent.');

      return info['child-pid'];
    }

    if (performance.now() >= deadline) throw new Error('Native bubblewrap child identity did not arrive.');
    await Bun.sleep(5);
  }
}

export function nativeStartTime(pid: number, namespaceInit?: number): string | null {
  let stat: string;

  try {
    const prefix = namespaceInit === undefined ? '/proc' : '/proc/' + namespaceInit + '/root/proc';
    stat = readFileSync(prefix + '/' + pid + '/stat', 'utf8');
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return null;
    throw error;
  }

  const startTime = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];

  if (startTime === undefined || !/^\d+$/u.test(startTime))
    throw new Error('Native process start identity is invalid.');

  return startTime;
}
