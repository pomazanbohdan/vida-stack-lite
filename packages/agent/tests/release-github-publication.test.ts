import { identity } from './helpers/github-publication.ts';
import { describe, test } from 'bun:test';
import { preparation } from './helpers/release-github-publication-preparation.ts';
import * as retirement from './helpers/release-github-publication-retirement.ts';
import * as baseline from './helpers/release-github-publication-baseline.ts';
import * as entry from './helpers/release-github-publication-entry.ts';
import * as read from './helpers/release-github-publication-read.ts';
import * as stream from './helpers/release-github-publication-stream.ts';
import * as owner from './helpers/release-github-publication-owner.ts';

describe('issued native pair retirement fence', () => {
  test('checks the bound ruleset and every visible run without disqualifying a completed old run', retirement.census);

  const { retirementRule, lastRetirementRunPage } = retirement;

  for (const check of [
    {
      suffix: '/rulesets/104',
      reply: { ...retirementRule, bypass_actors: [{ actor_id: 41 }] },
      error: /without bypass/,
    },
    { suffix: '/rulesets/104', reply: { ...retirementRule, enforcement: 'evaluate' }, error: /active creation/ },
    {
      suffix: lastRetirementRunPage,
      reply: {
        total_count: 101,
        workflow_runs: [{ id: 101, workflow_id: 374583166, head_sha: identity.source_commit, status: 'queued' }],
      },
      error: /unfinished runs/,
    },
    {
      suffix: lastRetirementRunPage,
      reply: { total_count: 102, workflow_runs: [] },
      error: /run census is incomplete/,
    },
    {
      suffix: '/releases?per_page=100&page=1',
      reply: [{ id: 31, tag_name: 'v0.1.7', draft: true }],
      error: /release or draft/,
    },
    { suffix: '/git/ref/tags/v0.1.6', reply: { ref: 'refs/tags/v0.1.6' }, error: /tag exists/ },
  ])
    test(`refuses ${check.suffix} with ${check.error.source}`, () => retirement.conflict(check));
  test('refuses version reuse and a workflow that reactivates during the census', retirement.reactivation);
});

test('publisher receipt joins the independently observed hosted release', baseline.receipt);

describe('published version baseline', () => {
  test(
    'public preparation observes the publication and selects a descendant commit despite manifest WIP',
    preparation,
    15_000,
  );
  test('reads exact managed assets without mutation', baseline.inventory);
  test.each(['draft', 'foreign', 'lightweight', 'request', 'bytes', 'missing', 'extra', 'drift'])(
    'rejects %s without mutation',
    baseline.rejectInventory,
  );

  for (const [title, check] of [
    ['read transport rejects mutation methods before fetch', read.readOnly],
    ['bounded read client reconstructs ranges with one storage deadline', read.ranges],
    ['bounded read client preserves direct API200 and initial storage200 bodies', read.bodies],
    ['bounded read client returns one exact short206 range as a complete asset', read.complete],
    ['bounded read client rejects a later200 after a partial206 without retry', stream.later200],
    ['bounded read client uses one300000ms storage deadline and refuses a later abort', stream.deadline],
    ['bounded read client rejects oversized, encoded, and truncated range responses', stream.oversize],
    ['bounded read client aborts its owned storage request after rejected range proof', stream.abort],
    ['bounded read client awaits complete storage200 bytes before aborting owned transport', stream.consume],
    ['bounded read client propagates an abort during storage body consumption', stream.bodyAbort],
    ['bounded read client refuses changed totals, overlaps, and short later ranges without retry', stream.later],
    ['bounded read client assembles out-of-order ranges and limits concurrent reads', stream.concurrency],
    ['bounded read client cancels sibling ranges and observes their exit before refusing', stream.cancel],
    ['bounded read client rejects invalid asset ids before fetch', read.invalidId],
  ] as const)
    test(title, check);
  test.each([2 * 1024 * 1024, 2 * 1024 * 1024 + 1])(
    'bounded read client reconstructs the exact %i-byte boundary',
    read.boundary,
  );
  test.each(['direct', 'storage'])('bounded read client preserves empty200 through %s', read.empty);
  test.each([
    ['missing range', null],
    ['wrong start', 'bytes 1-3/4'],
    ['unsafe total', 'bytes 0-3/9007199254740992'],
    ['zero total', 'bytes 0-0/0'],
    ['unknown total', 'bytes 0-3/*'],
    ['nonnumeric total', 'bytes 0-3/NaN'],
    ['noncanonical offset', 'bytes 00-3/4'],
    ['foreign range unit', 'items 0-3/4'],
    ['reversed bounds', 'bytes 3-0/4'],
  ])('bounded read client rejects %s without retry', read.rangeFailure);
  test.each([
    ['overlong body', 'abcde', '4'],
    ['short Content-Length', 'abcd', '3'],
    ['long Content-Length', 'abcd', '5'],
    ['noncanonical Content-Length', 'abcd', '04'],
  ])('bounded read client refuses %s without retry', read.lengthFailure);
  test.each([
    ['first', 302],
    ['later', 302],
    ['first', 307],
    ['later', 307],
    ['first', 404],
    ['later', 503],
    ['first', 204],
    ['later', 416],
  ] as const)('bounded read client rejects storage status %s/%i without following or retrying', read.status);
  test.each([
    null,
    'not-a-url',
    'http://release-assets.githubusercontent.com/file',
    'https://foreign.invalid/file',
    'https://release-assets.githubusercontent.com.foreign.invalid/file',
    'https://user:password@release-assets.githubusercontent.com/file',
    'https://release-assets.githubusercontent.com:444/file',
    'https://release-assets.githubusercontent.com/file#fragment',
  ])('bounded read client refuses untrusted storage location %s before storage fetch', read.location);
  test.each(['identity', 'Identity'])('bounded read client accepts explicit %s content encoding', read.encoding);
  test.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
    'publisher public entry supplies the original full-download transport',
    entry.fullMode,
  );
});

describe('GitHub release publication owner', () => {
  for (const [title, check] of [
    ['diagnostics are exclusive, bounded, terminal, and do not retain poisoned data', entry.diagnostics],
    ['overlapping traced fetches keep their diagnostics isolated', entry.overlap],
    ['rejects an unapproved publisher invocation before diagnostic creation or provider access', entry.unapproved],
    ['publishes one claim, annotated tag, draft release, and exact assets', owner.publishClaim],
    [
      'reconciles a created draft that is initially absent from the list without replaying creation',
      () => owner.delayed(false),
    ],
    [
      'publishes the same draft when its list entry is delayed beyond the immediate readback',
      () => owner.delayed(true),
    ],
    ['validates only the matching release metadata and refuses a list without exact tags', owner.metadata],
    ['refuses a competing release discovered after assets are uploaded', owner.competing],
    ['records a verified publisher readback failure reason without raw remote details', owner.readback],
    ['a completed retry is read-only and supplies the durable claim to recovery', owner.retry],
    ['rejects a tag bound to a different source before writes', owner.tag],
    ['rejects durable claim drift in newly formed producer assets before writes', owner.claim],
    ['does not fill a missing asset on an already published release', () => owner.malformed('missing')],
    ['rejects a malformed release boolean before publication', () => owner.malformed('boolean')],
  ] as const)
    test(title, check);
  test.each([
    ['missing-id', 'created_draft_missing_by_id'],
    ['wrong-id', 'created_draft_id_mismatch'],
    ['published-id', 'release_metadata_mismatch'],
    ['unlisted', 'created_draft_missing_from_list'],
    ['duplicate', 'release_list_ambiguous'],
    ['tag-drift', 'tag_changed_during_draft_readback'],
  ] as const)('refuses %s during delayed draft readback before uploading assets', owner.draftFailure);
  test.each([
    ['tag object', '/git/tags'],
    ['tag ref', '/git/refs'],
    ['draft release', '/releases'],
    ['asset upload', 'UPLOAD'],
    ['publish transition', '/releases/77'],
  ])('reconciles a response lost after %s effect without duplicate remote records', owner.reconcile);
  test.each(['starter', 'extra', 'mismatch', 'duplicate'])(
    'rejects malformed remote asset inventory: %s',
    owner.malformed,
  );
});
