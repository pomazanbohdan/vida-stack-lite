import { describe, test } from 'bun:test';
import {
  requireHostWork,
  acceptReceiptOrder,
  closeChangedAdmission,
  closeCorrectionLedgers,
  rejectUnissuedReport,
} from './helpers/run-mutation-admission.ts';
import { checkTerminalSynthesis } from './helpers/run-mutation-terminal.ts';
import { checkAttemptBinding, checkReadonlyOwner, checkProjectOwner } from './helpers/run-mutation-cas.ts';
import {
  checkDeveloperFrontier,
  reportReplacement,
  recoverWave,
  refusePartialWave,
} from './helpers/run-mutation-research.ts';
import { validateProposal, acceptWriterReport, recoverLease } from './helpers/run-mutation-delivery.ts';
import { checkSelector } from './helpers/run-mutation-selector.ts';

describe('vida-agent run mutation path', () => {
  test('requires current Host Work before starting a configured workflow', requireHostWork);
  test('accepts the same configured project set in either receipt order', acceptReceiptOrder, 30_000);
  test('closes admission after the caller intake changes between public reads', closeChangedAdmission, 5_000);
  test(
    'closes both owned ledgers when a shape-valid correction plan belongs to other work',
    closeCorrectionLedgers,
    5_000,
  );
  test('rejects a configured-frontier report whose action was not issued', rejectUnissuedReport, 30_000);
  test(
    'returns terminal research synthesis bound to its admitted artifact and rejects changed bytes',
    checkTerminalSynthesis,
    60_000,
  );
  test('keeps CAS and report handling bound to one admitted attempt', checkAttemptBinding, 60_000);
  test(
    'inspects completed task_execution readonly owner against the suspended configured frontier',
    checkReadonlyOwner,
    60_000,
  );
  test('inspects completed task_execution readonly owner in the Source project', checkProjectOwner, 60_000);
  test(
    'persists maintained synthesis and issues the configured developer frontier without dispatch',
    checkDeveloperFrontier,
    60_000,
  );
  test('reports a fresh paused read-only replacement through public run', reportReplacement, 60_000);
  test('recovers an unexposed research wave after activation preparation fails', recoverWave, 60_000);
  test(
    'refuses partially issued research preparation before context admission through public run',
    refusePartialWave,
    60_000,
  );
  test('validates an accepted delivery proposal through public run', validateProposal, 90_000);
  test('accepts a changed initial Source writer report through public run', acceptWriterReport, 60_000);
  test('recovers an authorized source lease after accepted research through public run', recoverLease, 60_000);

  for (const selectorPhase of ['released', 'staged'] as const) {
    test(
      `binds admission to the ${selectorPhase} journal and released maintenance proof`,
      () => checkSelector(selectorPhase),
      90_000,
    );
  }
});
