import { test, afterEach } from 'bun:test';
import { retainPendingAutomaticWorkAdmissionCase } from './helpers/automatic-work-admission-fixture.js';
import { correctiveCaseTimeoutMs, publicSameWorkCorrection } from './helpers/automatic-work-correction-cases.ts';

afterEach(retainPendingAutomaticWorkAdmissionCase);

for (const scenario of ['validate', 'test', 'runtime-rebind', 'success', 'readonly', 'test-write'])
  test(
    'public same-work correction after real report resume sync ' + scenario,
    () => publicSameWorkCorrection(scenario),
    correctiveCaseTimeoutMs(scenario),
  );
