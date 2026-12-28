// First use may be synchronous or asynchronous. A failed qualification or
// drift check denies both paths for the lifetime of the process.

export type DeferredAttestationState = 'unknown' | 'attested' | 'denied';

export interface DeferredAttestation {
  /** The current qualification state without triggering any computation. */
  state(): DeferredAttestationState;

  /** Attest on first use (single-flight) and report the stable result afterwards. */
  ensure(): Promise<boolean>;

  /** Gated sync read: true only once attested; unknown and denied both deny. */
  observe(): boolean;

  /** Post-attestation drift check; only an attested state may re-run the computation. */
  revalidate(): Promise<boolean>;

  /** Publish a verified package without superseding an in-flight check or a denial. */
  markAttested(): void;
  deny(): void;
}

export function createDeferredAttestation(compute: () => Promise<boolean>): DeferredAttestation {
  let state: DeferredAttestationState = 'unknown';
  let flight: Promise<boolean> | undefined;

  const markAttested = (): void => {
    if (state !== 'denied') state = 'attested';
  };

  const deny = (): void => {
    state = 'denied';
  };

  const settle = (qualified: boolean): boolean => {
    flight = undefined;

    if (qualified) markAttested();
    else deny();

    return state === 'attested';
  };

  const run = (): Promise<boolean> => {
    if (flight !== undefined) return flight;

    // Promise.resolve().then guards a synchronous throw so it becomes a denial, never an
    // escape that would leave the state unknown while callers observe a partial result.
    const running = Promise.resolve()
      .then(compute)
      .then(
        (qualified) => settle(qualified),
        () => settle(false),
      );

    flight = running;

    return running;
  };

  return {
    state: () => state,
    ensure: () => {
      if (state === 'attested') return Promise.resolve(true);

      if (state === 'denied') return Promise.resolve(false);

      return run();
    },
    observe: () => state === 'attested',
    markAttested,
    deny,
    revalidate: () => (state === 'attested' ? run() : Promise.resolve(false)),
  };
}
