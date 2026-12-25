import { test, afterEach } from 'bun:test';
import { retainPendingAutomaticWorkAdmissionCase } from './helpers/automatic-work-admission-fixture.js';
import {
  publicReportRetrievesDurableObservation,
  acceptedSourceReportReleasesOwnership,
} from './helpers/automatic-work-source-report-cases.ts';

afterEach(retainPendingAutomaticWorkAdmissionCase);

test('public report retrieves an exact durable observation before stale CAS and source-delta checks', () =>
  publicReportRetrievesDurableObservation());

test.each(['new-report', 'durable-expired', 'durable-drift'])(
  'accepted completed source report atomically releases file ownership for readonly assurance and exact retry: %s',
  (scenario) => acceptedSourceReportReleasesOwnership(scenario),
);
