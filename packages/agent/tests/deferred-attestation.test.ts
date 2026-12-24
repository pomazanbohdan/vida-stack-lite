import { expect, test } from 'bun:test';
import { createDeferredAttestation, type DeferredAttestationState } from '../src/config/deferred-attestation.js';

const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

test('unknown state denies observation and the first ensure attests once', async () => {
  let computations = 0;

  const attestation = createDeferredAttestation(async () => {
    computations += 1;

    return true;
  });

  const initialState: DeferredAttestationState = attestation.state();

  expect(initialState).toBe('unknown');
  expect(attestation.observe()).toBe(false);
  expect(await attestation.ensure()).toBe(true);
  expect(attestation.state()).toBe('attested');
  expect(attestation.observe()).toBe(true);
  expect(await attestation.ensure()).toBe(true);
  expect(computations).toBe(1);
});

test('concurrent first uses share exactly one computation', async () => {
  let computations = 0;

  const attestation = createDeferredAttestation(async () => {
    computations += 1;
    await sleep(5);

    return true;
  });

  const results = await Promise.all(Array.from({ length: 8 }, () => attestation.ensure()));

  expect(results).toEqual(Array.from({ length: 8 }, () => true));
  expect(computations).toBe(1);
  expect(attestation.state()).toBe('attested');
});

test('a rejecting computation denies and stays denied without recomputation', async () => {
  let computations = 0;

  const attestation = createDeferredAttestation(async () => {
    computations += 1;
    throw new Error('attestation failed');
  });

  expect(await attestation.ensure()).toBe(false);
  expect(attestation.state()).toBe('denied');
  expect(attestation.observe()).toBe(false);
  expect(await attestation.ensure()).toBe(false);
  expect(computations).toBe(1);
});

test('a false computation denies just like a rejection', async () => {
  const attestation = createDeferredAttestation(async () => false);

  expect(await attestation.ensure()).toBe(false);
  expect(attestation.state()).toBe('denied');
  expect(await attestation.ensure()).toBe(false);
  expect(attestation.observe()).toBe(false);
});

test('a synchronous throw inside the computation becomes a denial', async () => {
  const attestation = createDeferredAttestation(() => {
    throw new Error('synchronous failure');
  });

  expect(await attestation.ensure()).toBe(false);
  expect(attestation.state()).toBe('denied');
});

test('drift revalidation flips an attested state to denied for good', async () => {
  let qualified = true;
  let computations = 0;

  const attestation = createDeferredAttestation(async () => {
    computations += 1;

    return qualified;
  });

  expect(await attestation.ensure()).toBe(true);
  qualified = false;
  expect(await attestation.revalidate()).toBe(false);
  expect(attestation.state()).toBe('denied');
  expect(attestation.observe()).toBe(false);
  expect(await attestation.ensure()).toBe(false);
  expect(computations).toBe(2);
});

test('healthy revalidation keeps the attested state', async () => {
  let computations = 0;

  const attestation = createDeferredAttestation(async () => {
    computations += 1;

    return true;
  });

  expect(await attestation.ensure()).toBe(true);
  expect(await attestation.revalidate()).toBe(true);
  expect(attestation.state()).toBe('attested');
  expect(computations).toBe(2);
});

test('revalidation never attests an unattested state', async () => {
  let computations = 0;

  const attestation = createDeferredAttestation(async () => {
    computations += 1;

    return true;
  });

  expect(await attestation.revalidate()).toBe(false);
  expect(attestation.state()).toBe('unknown');
  expect(computations).toBe(0);
  expect(await attestation.ensure()).toBe(true);
  expect(await attestation.revalidate()).toBe(true);
});

test('concurrent revalidations share exactly one drift computation', async () => {
  let computations = 0;

  const attestation = createDeferredAttestation(async () => {
    computations += 1;
    await sleep(5);

    return true;
  });

  expect(await attestation.ensure()).toBe(true);

  const drift = await Promise.all(Array.from({ length: 6 }, () => attestation.revalidate()));

  expect(drift).toEqual(Array.from({ length: 6 }, () => true));
  expect(computations).toBe(2);
  expect(attestation.state()).toBe('attested');
});

test('markAttested is the synchronous publish path: unknown becomes attested without any computation', async () => {
  let computations = 0;

  const attestation = createDeferredAttestation(async () => {
    computations += 1;

    return true;
  });

  expect(attestation.state()).toBe('unknown');
  expect(attestation.observe()).toBe(false);

  attestation.markAttested();

  expect(attestation.state()).toBe('attested');
  expect(attestation.observe()).toBe(true);
  expect(await attestation.ensure()).toBe(true);
  expect(computations).toBe(0);
});

test('a published attestation keeps drift revalidation exact', async () => {
  let qualified = true;
  let computations = 0;

  const attestation = createDeferredAttestation(async () => {
    computations += 1;

    return qualified;
  });

  attestation.markAttested();
  expect(attestation.state()).toBe('attested');

  qualified = false;

  expect(await attestation.revalidate()).toBe(false);
  expect(attestation.state()).toBe('denied');
  expect(attestation.observe()).toBe(false);
  expect(await attestation.ensure()).toBe(false);
  expect(computations).toBe(1);
});

test('the async compute settles through the same publish path as markAttested', async () => {
  const attestation = createDeferredAttestation(async () => true);

  expect(await attestation.ensure()).toBe(true);
  expect(attestation.state()).toBe('attested');

  // A second publish is idempotent: the settle path and markAttested agree.
  attestation.markAttested();

  expect(attestation.state()).toBe('attested');
  expect(attestation.observe()).toBe(true);
});
