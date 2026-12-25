import { test } from 'bun:test';
import { CLEAN_INIT_FAULT_CASE_TIMEOUT_MS } from './helpers/consumer-clean-initialization-support.ts';
import { recoverLostAcknowledgements } from './helpers/consumer-clean-initialization-recovery-cases.ts';

test(
  'clean-init recovers real archive, initializer and retirement lost acknowledgements',
  recoverLostAcknowledgements,
  CLEAN_INIT_FAULT_CASE_TIMEOUT_MS,
);
