// Deferred-first-use attestation scaffolding (tsuka-async DESIGN §2b, §3.3 family 5): the
// lazy state machine the module-level fs-safe attestation consts become in G6. Nothing in
// the product imports it yet. The state starts unknown (never assume attested), a gated
// sync read before the first ensure denies, concurrent first uses share exactly one
// computation (single-flight), and any failed or drifted qualification flips the state to
// denied for the rest of the process. Fail-closed is preserved by construction: every
// gated consumer reads this one state object and nothing can observe attested before the
// check ran.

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

  /**
   * Synchronous publish of a completed qualification (tsuka-async G6 coordinator
   * ruling: the async compute publishes through this path; there is no sync-compute
   * factory variant). The factory settle routes through it, and the product's sync
   * entry points publish their own first-use qualification through it (DESIGN
   * family 5); the seam object is module-internal, so the publish stays closed.
   */
  markAttested(): void;
}

export function createDeferredAttestation(compute: () => Promise<boolean>): DeferredAttestation {
  let state: DeferredAttestationState = 'unknown';
  let flight: Promise<boolean> | undefined;

  const markAttested = (): void => {
    state = 'attested';
    flight = undefined;
  };

  const settle = (qualified: boolean): boolean => {
    if (qualified) markAttested();
    else {
      state = 'denied';
      flight = undefined;
    }

    return qualified;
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
    revalidate: () => (state === 'attested' ? run() : Promise.resolve(false)),
  };
}
