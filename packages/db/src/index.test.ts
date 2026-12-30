import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Verdict } from '@taste/shared';
import { type FinishedScan, type RequestResult, REUSE_FOR_MS, type ScanRequest, Store } from './index.ts';

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

const ask = (over: Partial<ScanRequest> = {}): ScanRequest => ({
  package: 'ms',
  version: '2.1.3',
  description: null,
  publishedAt: null,
  installScripts: [],
  demo: false,
  trigger: 'user',
  userId: null,
  fresh: false,
  dailyLimit: null,
  ...over,
});
const result = (verdict: Verdict): FinishedScan => ({
  installVerdict: verdict,
  usageVerdict: verdict,
  verdict,
  score: 0,
  summary: 'x',
  explanation: null,
  coverage: null,
  notTested: [],
});

function setup(rulesVersion = 1): Store {
  const store = new Store(':memory:', rulesVersion);
  store.setCleanCheckpoint('taste-test-1', 'v1', NOW);
  return store;
}
function finished(store: Store, verdict: Verdict, at = NOW, over: Partial<ScanRequest> = {}): string {
  const asked = store.requestScan(ask({ fresh: true, ...over }), at);
  assert.equal(asked.kind, 'created');
  const claimed = store.claimNext(at);
  assert.ok(claimed);
  store.finishScan(claimed.scan.id, result(verdict), at);
  store.setSprite('taste-test-1', 'free', null, at);
  return claimed.scan.id;
}

test('two requests for the same version share one scan', () => {
  const store = setup();
  const idOf = (r: RequestResult) => (r.kind === 'limit' ? null : r.scan.id);
  const first = store.requestScan(ask(), NOW);
  const second = store.requestScan(ask(), NOW);
  assert.deepEqual([first.kind, second.kind], ['created', 'joined']);
  assert.equal(idOf(first), idOf(second));
  store.claimNext(NOW);
  assert.equal(store.requestScan(ask(), NOW).kind, 'joined', 'also joins while it runs');
  assert.equal(store.requestScan(ask({ fresh: true }), NOW).kind, 'joined', 'a fresh request joins too');
});

test('a result with nothing suspicious is reused for a week, then tested again', () => {
  const store = setup();
  finished(store, 'green');
  assert.equal(store.requestScan(ask(), NOW + REUSE_FOR_MS - 1).kind, 'saved');
  assert.equal(store.requestScan(ask(), NOW + REUSE_FOR_MS).kind, 'created');
});

test('yellow and red results do not expire, but a fresh scan can be forced', () => {
  for (const verdict of ['yellow', 'red'] as const) {
    const store = setup();
    finished(store, verdict);
    assert.equal(store.requestScan(ask(), NOW + 365 * DAY).kind, 'saved');
    assert.equal(store.requestScan(ask({ fresh: true }), NOW + 1).kind, 'created');
  }
});

test('failed scans, other versions and older rules are never reused', () => {
  const store = setup();
  store.requestScan(ask(), NOW);
  const claimed = store.claimNext(NOW);
  store.failScan(claimed?.scan.id ?? '', 'timed out', NOW);
  store.setSprite('taste-test-1', 'free');
  assert.equal(store.requestScan(ask(), NOW).kind, 'created');

  const other = setup();
  finished(other, 'red');
  assert.equal(other.requestScan(ask({ version: '2.1.2' }), NOW).kind, 'created');

  const dir = mkdtempSync(join(tmpdir(), 'taste-db-'));
  const old = new Store(join(dir, 't.db'), 1);
  old.setCleanCheckpoint('taste-test-1', 'v1', NOW);
  finished(old, 'red');
  old.close();
  const newer = new Store(join(dir, 't.db'), 2);
  assert.equal(newer.requestScan(ask(), NOW).kind, 'created');
  newer.close();
  rmSync(dir, { recursive: true });
});

test('a failed scan can never carry a verdict', () => {
  const store = setup();
  store.requestScan(ask(), NOW);
  const id = store.claimNext(NOW)?.scan.id ?? '';
  store.failScan(id, 'the install did not finish', NOW);
  store.finishScan(id, result('green'), NOW);
  const report = store.report(id);
  assert.equal(report?.status, 'failed');
  assert.equal(report?.verdict, null);
  assert.equal(store.latest('ms', '2.1.3'), null);
  assert.equal(store.packages({ page: 1, pageSize: 10 }).total, 0);
});

test('one Sprite runs one scan at a time, oldest first', () => {
  const store = setup();
  store.requestScan(ask({ package: 'b' }), NOW + 1);
  store.requestScan(ask({ package: 'a' }), NOW);
  assert.equal(store.claimNext(NOW)?.scan.package, 'a');
  assert.equal(store.claimNext(NOW), null, 'the only Sprite is busy');
  store.setSprite('taste-test-1', 'broken', 'reset failed');
  assert.equal(store.claimNext(NOW), null, 'a broken Sprite is not used');
  store.setSprite('taste-test-1', 'free');
  assert.equal(store.claimNext(NOW)?.scan.package, 'b');
});

test('counts only new scans towards the daily limit', () => {
  const store = setup();
  const user = store.saveUser({ workosUserId: 'w1', email: 'A@x.com', emailVerified: true, name: null }, NOW);
  assert.equal(user.email, 'a@x.com');
  const mine = (name: string, at: number) =>
    store.requestScan(ask({ package: name, userId: user.id, dailyLimit: 2 }), at);
  assert.equal(mine('a', NOW).kind, 'created');
  assert.equal(mine('a', NOW + 1).kind, 'joined');
  assert.equal(mine('b', NOW + 2).kind, 'created');
  const blocked = mine('c', NOW + 3);
  assert.deepEqual(blocked, { kind: 'limit', limit: 2, retryAt: NOW + DAY });
  assert.equal(store.startedToday(user.id, NOW + 3), 2);
  assert.equal(mine('c', NOW + DAY + 1).kind, 'created', 'a day later there is room again');
});

test('public reports never show who asked', () => {
  const store = setup();
  const user = store.saveUser(
    { workosUserId: 'w1', email: 'private@x.com', emailVerified: true, name: 'P' },
    NOW,
  );
  const id = finished(store, 'green', NOW, { userId: user.id });
  const visible = JSON.stringify([
    store.report(id),
    store.packages({ page: 1, pageSize: 5 }),
    store.latest('ms', '2.1.3'),
  ]);
  assert.equal(visible.includes('private@x.com') || visible.includes(user.id), false);
  assert.deepEqual(store.adminScans()[0]?.requestedBy, ['private@x.com']);
  assert.equal(store.scansFor(user.id)[0]?.id, id);
});

test('lists the newest scan per version, with search, filter and pages', () => {
  const store = setup();
  finished(store, 'green', NOW, { package: 'left_pad' });
  finished(store, 'red', NOW + 10, { package: 'left_pad' });
  finished(store, 'green', NOW + 20, { package: 'leftxpad' });
  finished(store, 'yellow', NOW + 30, { package: '@scope/right' });
  const all = store.packages({ page: 1, pageSize: 2 });
  assert.equal(all.total, 3);
  assert.deepEqual(
    all.items.map((s) => s.package),
    ['@scope/right', 'leftxpad'],
  );
  assert.deepEqual(
    store.packages({ page: 2, pageSize: 2 }).items.map((s) => s.verdict),
    ['red'],
  );
  assert.equal(store.packages({ query: 'left_', page: 1, pageSize: 9 }).total, 1, '_ is not a wildcard');
  assert.equal(store.packages({ verdict: 'green', page: 1, pageSize: 9 }).total, 1);
});

test('a retry starts from nothing', () => {
  const store = setup();
  store.requestScan(ask(), NOW);
  const id = store.claimNext(NOW)?.scan.id ?? '';
  const stepId = store.addStep(id, {
    phase: 'install',
    tool: 'install',
    reason: 'r',
    script: null,
    exitCode: 0,
    timedOut: false,
    durationMs: 1.6,
  });
  const evidence = {
    stepId,
    type: 'file',
    target: '/x',
    process: 'node',
    blocked: false,
    points: 20,
    note: 'n',
  } as const;
  store.setEvidence(id, 'install', [evidence, evidence]);
  store.setEvidence(id, 'usage', [evidence]);
  store.setEvidence(id, 'install', []);
  assert.equal(store.report(id)?.evidence[0]?.phase, 'usage', 'each phase is replaced on its own');
  assert.equal(store.report(id)?.evidence.length, 1);
  store.failScan(id, 'stopped', NOW);
  assert.equal(store.requeue(id), true);
  const report = store.report(id);
  assert.deepEqual(
    [report?.status, report?.steps.length, report?.evidence.length, report?.error],
    ['queued', 0, 0, null],
  );
  assert.equal(store.requeue(id), false, 'it is already waiting');
});

test('scans that waited while the rules changed belong to the new rules', () => {
  const dir = mkdtempSync(join(tmpdir(), 'taste-db-'));
  try {
    const path = join(dir, 'taste.db');
    const before = new Store(path, 1);
    before.setCleanCheckpoint('taste-test-1', 'v1', NOW);
    const failed = before.requestScan(ask({ package: 'left-pad' }), NOW);
    before.claimNext(NOW);
    assert.ok(failed.kind === 'created');
    before.failScan(failed.scan.id, 'x', NOW);
    before.setSprite('taste-test-1', 'free', null, NOW);
    before.requestScan(ask(), NOW);
    before.close();

    const after = new Store(path, 2);
    after.adoptWaiting();
    assert.equal(after.requestScan(ask(), NOW).kind, 'joined', 'the waiting scan is not started twice');
    const claimed = after.claimNext(NOW);
    after.finishScan(claimed?.scan.id ?? '', result('green'), NOW);
    assert.equal(after.requestScan(ask(), NOW).kind, 'saved', 'its result counts for the new rules');

    assert.equal(after.requestScan(ask({ package: 'left-pad' }), NOW).kind, 'created');
    assert.equal(after.requeue(failed.scan.id), false, 'a new scan of the same version is already waiting');
    after.close();
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('keeps its data across a restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'taste-db-'));
  const path = join(dir, 'nested', 'taste.db');
  const first = new Store(path, 1);
  first.requestScan(ask(), NOW);
  first.close();
  const second = new Store(path, 1);
  assert.equal(second.requestScan(ask(), NOW).kind, 'joined');
  assert.equal(second.healthy(), true);
  second.close();
  rmSync(dir, { recursive: true });
});
