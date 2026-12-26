import {
  atIndex,
  artifact,
  firstTicket,
  requiredLease,
  requiredValue,
  setFixtureField,
  type MutableHostStateWrite,
} from './host-state-test-shared.ts';

type InvalidWrite = [string, (input: MutableHostStateWrite) => void];

export const invalidCreates: InvalidWrite[] = [
  [
    'old checkpoint',
    (input: MutableHostStateWrite) => {
      setFixtureField(input.nextWork, 'schema', 'WorkCheckpoint/v2');
    },
  ],
  [
    'old ledger',
    (input: MutableHostStateWrite) => {
      setFixtureField(input.nextLedger, 'schema', 'CoordinationLedger/v2');
    },
  ],
  [
    'unknown field',
    (input: MutableHostStateWrite) => {
      setFixtureField(input.nextWork, 'legacy', true);
    },
  ],
  [
    'foreign workspace',
    (input: MutableHostStateWrite) => {
      input.nextWork.workspace_id = '3'.repeat(64);
    },
  ],
  [
    'unsafe implementation path',
    (input: MutableHostStateWrite) => {
      input.nextWork.binding.implementation_paths = ['.git/config'];
    },
  ],
  [
    'unsafe artifact path',
    (input: MutableHostStateWrite) => {
      input.nextWork.contracts.scope.path = '../scope.json';
    },
  ],
  [
    'wrong contract digest',
    (input: MutableHostStateWrite) => {
      input.nextWork.contracts.scope.sha256 = '4'.repeat(64);
    },
  ],
  [
    'legacy artifact reference',
    (input: MutableHostStateWrite) => {
      const ref = artifact();
      setFixtureField(ref, 'schema', 'ResearchResult/v2');
      input.nextWork.artifacts = [ref];
    },
  ],
  [
    'foreign artifact scope',
    (input: MutableHostStateWrite) => {
      const ref = artifact();
      ref.scope_id = 'other';
      input.nextWork.artifacts = [ref];
    },
  ],
  [
    'duplicate artifact identity',
    (input: MutableHostStateWrite) => {
      input.nextWork.artifacts = [artifact(), { ...artifact(), path: '.agent/other.json' }];
    },
  ],
  [
    'inactive resource ownership',
    (input: MutableHostStateWrite) => {
      firstTicket(input.nextLedger).status = 'queued';
    },
  ],
  [
    'expired lease',
    (input: MutableHostStateWrite) => {
      setFixtureField(firstTicket(input.nextLedger), 'expires_at', '2020-01-01T00:00:00Z');
    },
  ],
  [
    'invalid lease date',
    (input: MutableHostStateWrite) => {
      setFixtureField(firstTicket(input.nextLedger), 'expires_at', 'not-a-date');
    },
  ],
  [
    'foreign lease reference',
    (input: MutableHostStateWrite) => {
      setFixtureField(requiredLease(input.nextWork), 'ticket_id', 'other');
    },
  ],
  [
    'unscoped lease resource',
    (input: MutableHostStateWrite) => {
      firstTicket(input.nextLedger).active_resources = ['file:other.ts'];
    },
  ],
  [
    'incomplete leased scope',
    (input: MutableHostStateWrite) => {
      firstTicket(input.nextLedger).active_resources = [];
    },
  ],
  [
    'blocked leased scope',
    (input: MutableHostStateWrite) => {
      input.nextWork.binding.allowed_resources.push('component:pending');
      firstTicket(input.nextLedger).blocked_resources = ['component:pending'];
    },
  ],
  [
    'aliased resource paths',
    (input: MutableHostStateWrite) => {
      input.nextWork.binding.allowed_resources.push('file:SRC/task.ts');
    },
  ],
  [
    'resource duplicate',
    (input: MutableHostStateWrite) => {
      firstTicket(input.nextLedger).blocked_resources = ['file:src/task.ts'];
    },
  ],
  [
    'generation other than one on create',
    (input: MutableHostStateWrite) => {
      setFixtureField(firstTicket(input.nextLedger), 'generation', 2);
      setFixtureField(requiredLease(input.nextWork), 'generation', 2);
    },
  ],
  [
    'revision jump',
    (input: MutableHostStateWrite) => {
      input.nextWork.revision = 3;
    },
  ],
];

export const invalidUpdates: InvalidWrite[] = [
  [
    'source',
    (data: MutableHostStateWrite) => {
      data.nextWork.binding.work_source_revision = 'changed';
    },
  ],
  [
    'configuration',
    (data: MutableHostStateWrite) => {
      data.nextWork.binding.config_digest = '5'.repeat(64);
    },
  ],
  [
    'run identity',
    (data: MutableHostStateWrite) => {
      data.nextWork.execution.run_id = 'different';
    },
  ],
  [
    'input identity',
    (data: MutableHostStateWrite) => {
      data.nextWork.execution.input_digest = '5'.repeat(64);
    },
  ],
  [
    'reference address',
    (data: MutableHostStateWrite) => {
      data.nextWork.contracts.scope.path = '.agent/moved.json';
    },
  ],
  [
    'artifact removal',
    (data: MutableHostStateWrite) => {
      data.nextWork.artifacts = [];
    },
  ],
  [
    'artifact replacement',
    (data: MutableHostStateWrite) => {
      atIndex(data.nextWork.artifacts, 0, 'artifact').sha256 = '5'.repeat(64);
    },
  ],
  [
    'unfenced owner change',
    (data: MutableHostStateWrite) => {
      firstTicket(data.nextLedger).thread_id = 'other';
      const lease = data.nextWork.lease;

      if (!lease) throw new Error('fixture lease is missing');
      lease.thread_id = 'other';
    },
  ],
  [
    'ticket deletion',
    (data: MutableHostStateWrite) => {
      data.nextWork.lease = null;
      data.nextLedger.tickets = [];
    },
  ],
  [
    'expiry regression',
    (data: MutableHostStateWrite) => {
      firstTicket(data.nextLedger).expires_at = new Date(Date.now() + 1000).toISOString();
    },
  ],
  [
    'wrong expected digest',
    (data: MutableHostStateWrite) => {
      requiredValue(data.expectedWork, 'fixture expected work version').digest = '5'.repeat(64);
    },
  ],
];
