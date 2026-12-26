import { test } from 'bun:test';
import {
  publicReportRetrievesDurableObservation,
  acceptedSourceReportReleasesOwnership,
} from './helpers/automatic-work-source-report-cases.ts';

test('public report retrieves an exact durable observation before stale CAS and source-delta checks', () =>
  publicReportRetrievesDurableObservation());

test.each(['new-report', 'durable-expired', 'durable-drift'])(
  'accepted completed source report atomically releases file ownership for readonly assurance and exact retry: %s',
  (scenario) => acceptedSourceReportReleasesOwnership(scenario),
);
