import { ResearchDecisionError } from '../../src/research-journal-contract.ts';

export function captureResearchDecisionError(validate: () => void) {
  try {
    validate();
  } catch (error) {
    if (!(error instanceof ResearchDecisionError)) throw error;

    return { message: error.message, code: error.code };
  }

  throw new Error('expected a research decision error');
}
