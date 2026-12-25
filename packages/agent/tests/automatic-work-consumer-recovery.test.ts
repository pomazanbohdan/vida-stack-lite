import { test, afterEach } from 'bun:test';
import { retainPendingAutomaticWorkAdmissionCase } from './helpers/automatic-work-admission-fixture.js';
import {
  consumerWrapperRecoversFencedOperation,
  readonlyResearchSurvivesAbsorption,
} from './helpers/automatic-work-consumer-recovery-cases.ts';

afterEach(retainPendingAutomaticWorkAdmissionCase);

test('public consumer wrapper checks the separate Mastra store and recovers the same fenced operation', () =>
  consumerWrapperRecoversFencedOperation());

test('successful normalized readonly research is retained as historical provenance on absorption', () =>
  readonlyResearchSurvivesAbsorption());
