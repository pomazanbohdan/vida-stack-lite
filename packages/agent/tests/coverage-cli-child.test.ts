import { test } from 'bun:test';
import { classifyWriter, issueWave, captureInput } from './helpers/cli-probe-prepared.ts';
import {
  clearSelection,
  cleanCounters,
  cleanCollector,
  workItem,
  clearObserver,
} from './helpers/cli-probe-collector.ts';
import { environment, preparedRun, failures, failedSnapshot } from './helpers/cli-probe-observer.ts';
import { protocol } from './helpers/cli-probe-protocol.ts';
import { documentationFixtureTimeout } from './helpers/cli-probe-inputs.ts';

test('prepared CLI writer classification follows action mutation scope', classifyWriter);

test('issue-wave module loading requires admission only for source writers', issueWave);

test('prepared input capture binds complete readFileSync bytes and rejects unsupported encodings', captureInput);

test('documentation CLEAR CLI custody requires its complete focused selection', clearSelection);

test('clean-init CLI counters require the exact registered focused contour', cleanCounters);

test('clean-init CLI collector fences foreign, duplicate and incomplete launches', cleanCollector);

test('WorkItem CLI custody rejects a partial selection and unexpected operation before launching', workItem);

test('documentation CLEAR observer collects only its three exact native roles', clearObserver);

test('CLI environment binding preserves absent variables and ignores only non-string entries', environment);

test('prepared run CLI arming is collector-owned, one-shot and required at finish', preparedRun);

test('CLI observer preserves terminal and capture failures before refusing absent receipts', failures);

test.skipIf(process.platform === 'win32')(
  'prepared CLI input snapshot failures retain the native result before propagation',
  failedSnapshot,
);

for (const variant of ['controller', 'public', 'toolchain', 'run', 'doc'] as const) {
  test.skipIf(variant === 'run' && process.platform === 'win32')(
    `focused ${variant} CLI counters require native custody and canonical counter validation`,
    () => protocol(variant),
    variant === 'doc' ? documentationFixtureTimeout + 20_000 : undefined,
  );
}
