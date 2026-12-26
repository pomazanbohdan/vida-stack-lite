import { expect, test } from 'bun:test';
import { createDeferredAttestation, type DeferredAttestationState } from '../src/config/deferred-attestation.js';

function countedAttestation(compute: (attempt: number) => Promise<boolean> = async () => true) {
  let calls = 0;

  const attestation = createDeferredAttestation(() => {
    calls += 1;

    return compute(calls);
  });

  return { attestation, calls: () => calls };
}

test('unknown state denies observation and the first ensure attests once', async () => {
  const { attestation, calls } = countedAttestation();

  const initialState: DeferredAttestationState = attestation.state();

  expect(initialState).toBe('unknown');
  expect(attestation.observe()).toBe(false);
  expect(await attestation.ensure()).toBe(true);
  expect(attestation.state()).toBe('attested');
  expect(attestation.observe()).toBe(true);
  expect(await attestation.ensure()).toBe(true);
  expect(calls()).toBe(1);
});

test('concurrent first uses share exactly one computation', async () => {
  const pending = Promise.withResolvers<boolean>();
  const { attestation, calls } = countedAttestation(() => pending.promise);
  const results = Array.from({ length: 8 }, () => attestation.ensure());
  expect(attestation.observe()).toBe(false);
  pending.resolve(true);
  expect(await Promise.all(results)).toEqual(Array.from({ length: 8 }, () => true));
  expect(calls()).toBe(1);
  expect(attestation.state()).toBe('attested');
});

test('a rejecting computation denies and stays denied without recomputation', async () => {
  const { attestation, calls } = countedAttestation(async () => {
    throw new Error('attestation failed');
  });

  expect(await attestation.ensure()).toBe(false);
  expect(attestation.state()).toBe('denied');
  expect(attestation.observe()).toBe(false);
  expect(await attestation.ensure()).toBe(false);
  expect(calls()).toBe(1);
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
  const { attestation, calls } = countedAttestation(async () => qualified);

  expect(await attestation.ensure()).toBe(true);
  qualified = false;
  expect(await attestation.revalidate()).toBe(false);
  expect(attestation.state()).toBe('denied');
  expect(attestation.observe()).toBe(false);
  expect(await attestation.ensure()).toBe(false);
  expect(calls()).toBe(2);
});

test('healthy revalidation keeps the attested state', async () => {
  const { attestation, calls } = countedAttestation();

  expect(await attestation.ensure()).toBe(true);
  expect(await attestation.revalidate()).toBe(true);
  expect(attestation.state()).toBe('attested');
  expect(calls()).toBe(2);
});

test('revalidation never attests an unattested state', async () => {
  const { attestation, calls } = countedAttestation();

  expect(await attestation.revalidate()).toBe(false);
  expect(attestation.state()).toBe('unknown');
  expect(calls()).toBe(0);
  expect(await attestation.ensure()).toBe(true);
  expect(await attestation.revalidate()).toBe(true);
});

test('concurrent revalidations share exactly one drift computation', async () => {
  const pending = Promise.withResolvers<boolean>();
  const { attestation, calls } = countedAttestation(async (attempt) => (attempt === 1 ? true : pending.promise));
  expect(await attestation.ensure()).toBe(true);
  const results = Array.from({ length: 6 }, () => attestation.revalidate());
  expect(attestation.observe()).toBe(true);
  pending.resolve(true);
  expect(await Promise.all(results)).toEqual(Array.from({ length: 6 }, () => true));
  expect(calls()).toBe(2);
  expect(attestation.state()).toBe('attested');
});

test('markAttested is the synchronous publish path: unknown becomes attested without any computation', async () => {
  const { attestation, calls } = countedAttestation();

  expect(attestation.state()).toBe('unknown');
  expect(attestation.observe()).toBe(false);

  attestation.markAttested();

  expect(attestation.state()).toBe('attested');
  expect(attestation.observe()).toBe(true);
  expect(await attestation.ensure()).toBe(true);
  expect(calls()).toBe(0);
});

test('a published attestation keeps drift revalidation exact', async () => {
  let qualified = true;
  const { attestation, calls } = countedAttestation(async () => qualified);

  attestation.markAttested();
  expect(attestation.state()).toBe('attested');

  qualified = false;

  expect(await attestation.revalidate()).toBe(false);
  expect(attestation.state()).toBe('denied');
  expect(attestation.observe()).toBe(false);
  expect(await attestation.ensure()).toBe(false);
  expect(calls()).toBe(1);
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
