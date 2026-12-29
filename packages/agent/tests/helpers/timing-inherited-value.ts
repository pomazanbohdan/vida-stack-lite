import { invokeTimed, type RuntimeTimingEvent } from '../../src/runtime-timing.ts';
import type { CliInvocation } from '../../tooling/mutation-cli-child.ts';

export const inheritedValueProbe: CliInvocation = {
  executable: process.execPath,
  argv: ['--no-env-file', '--no-install', import.meta.path],
  options: { encoding: 'utf8', windowsHide: true, timeout: 4000 },
};

// Property descriptors inherit Object.prototype in the realm that creates them.
// Keep the hostile prototype confined to a disposable process.
if (import.meta.main) {
  const events: RuntimeTimingEvent[] = [];
  let reads = 0;
  let preserved = false;

  const failure = {
    get message(): never {
      reads += 1;
      throw new Error('unexpected getter access');
    },
  };

  Object.defineProperty(Object.prototype, 'value', {
    value: 'authorization denied',
    configurable: true,
    writable: true,
  });

  try {
    await invokeTimed(
      'readConfig',
      () => {
        throw failure;
      },
      {
        sink: {
          record(event) {
            events.push(event);
          },
        },
      },
    );
  } catch (error) {
    preserved = error === failure;
  } finally {
    Reflect.deleteProperty(Object.prototype, 'value');
  }

  const codes = events.map((event) => event.error_code);
  console.log(['observed', preserved, reads, ...codes].join(':'));
}
