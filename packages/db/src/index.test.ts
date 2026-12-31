import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { Verdict } from '@taste/shared';
import {
  type Asker,
  type FinishedScan,
  REUSE_FOR_MS,
  type RequestResult,
  type ScanLimits,
  type ScanRequest,
  Store,
} from './index.ts';
import { migrations } from './migrations.ts';

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

const ask = (over: Partial<ScanRequest> = {}): ScanRequest => ({
  package: 'ms',
  version: '2.1.3',
  description: null,
  publishedAt: null,
  installScripts: [],
  demo: false,
  fresh: false,
  by: null,
  ...over,
});
const by = (visitor: string, address: string | null, limits: Partial<ScanLimits> = {}): Asker => ({
  visitor,
  address,
  limits: { perVisitor: 99, perAddress: 99, forEveryone: 99, atOnce: 99, waiting: 99, ...limits },
});
const result = (verdict: Verdict): FinishedScan => ({
  installVerdict: verdict,
  usageVerdict: verdict,
  verdict,
  tags: ['Runs a script on install'],
  summary: 'x',
  explanation: null,
  coverage: null,
  notTested: [],
  compareWith: null,
});

const FIRST = { page: 1, pageSize: 10 };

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

test('a result with nothing unusual is reused for a week, then tested again', () => {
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

test('a visitor has a daily limit, and only new scans count', () => {
  const store = setup();
  const mine = (name: string, at: number, who = 'v1') =>
    store.requestScan(ask({ package: name, by: by(who, null, { perVisitor: 2 }) }), at);
  assert.equal(mine('a', NOW).kind, 'created');
  assert.equal(mine('a', NOW + 1).kind, 'joined');
  assert.equal(mine('b', NOW + 2).kind, 'created');
  assert.deepEqual(mine('c', NOW + 3), { kind: 'limit', which: 'visitor', retryAt: NOW + DAY });
  assert.equal(mine('a', NOW + 3).kind, 'joined', 'joining is still possible');
  assert.equal(mine('c', NOW + 4, 'v2').kind, 'created', 'someone else is not affected');
  assert.equal(store.startedToday('v1', NOW + 4), 2);
  assert.equal(mine('d', NOW + DAY + 1).kind, 'created', 'a day later there is room again');
  assert.equal(mine('e', NOW + DAY + 1).kind, 'limit', 'but only for one: the second one still counts');
});

test('deleting the cookie does not help, because the address has a limit too', () => {
  const store = setup();
  const start = (n: number, address: string | null) =>
    store.requestScan(ask({ package: `p${n}`, by: by(`v${n}`, address, { perAddress: 3 }) }), NOW + n);
  for (const n of [1, 2, 3]) assert.equal(start(n, 'home').kind, 'created');
  assert.deepEqual(start(4, 'home'), { kind: 'limit', which: 'address', retryAt: NOW + 1 + DAY });
  assert.equal(start(5, 'office').kind, 'created');
  for (const n of [6, 7, 8, 9]) assert.equal(start(n, null).kind, 'created', 'unknown is not one address');
});

test('all visitors together have a daily limit, and our own scripts have none', () => {
  const store = setup();
  const start = (n: number, asker: Asker | null) =>
    store.requestScan(ask({ package: `p${n}`, by: asker }), NOW + n);
  assert.equal(start(1, null).kind, 'created');
  for (const n of [2, 3]) assert.equal(start(n, by(`v${n}`, `a${n}`, { forEveryone: 2 })).kind, 'created');
  const over = start(4, by('v4', 'a4', { forEveryone: 2 }));
  assert.deepEqual(over, { kind: 'limit', which: 'everyone', retryAt: NOW + 2 + DAY });
  assert.equal(start(5, null).kind, 'created');
});

test('nobody can fill the queue alone, and the queue has an end', () => {
  const store = setup();
  const start = (n: number, who: Asker) => store.requestScan(ask({ package: `p${n}`, by: who }), NOW + n);
  const two = { atOnce: 2 };
  assert.equal(start(1, by('v1', 'home', two)).kind, 'created');
  assert.equal(start(2, by('v2', 'home', two)).kind, 'created');
  const tooMany = { kind: 'limit', which: 'at_once', retryAt: null };
  assert.deepEqual(start(3, by('v3', 'home', two)), tooMany, 'the same address with another cookie');
  assert.deepEqual(start(3, by('v1', 'office', { atOnce: 1 })), tooMany, 'the same cookie elsewhere');
  const first = store.claimNext(NOW);
  store.finishScan(first?.scan.id ?? '', result('green'), NOW);
  assert.equal(start(4, by('v3', 'home', two)).kind, 'created', 'one has finished');
  assert.equal(start(5, by('v5', 'x', { waiting: 3 })).kind, 'created');
  const full = start(6, by('v6', 'y', { waiting: 3 }));
  assert.deepEqual(full, { kind: 'limit', which: 'waiting', retryAt: null });
});

test('public reports never show who asked', () => {
  const store = setup();
  const id = finished(store, 'green', NOW, { by: by('secret-visitor', 'secret-address') });
  const visible = JSON.stringify([
    store.report(id),
    store.packages({ page: 1, pageSize: 5 }),
    store.latest('ms', '2.1.3'),
    store.scansFor('secret-visitor'),
  ]);
  assert.doesNotMatch(visible, /secret/);
  assert.deepEqual(
    store.scansFor('secret-visitor').map((scan) => scan.id),
    [id],
  );
  assert.deepEqual(store.scansFor('someone-else'), []);
});

test('an older database forgets the accounts, and shows no results without tags', () => {
  const dir = mkdtempSync(join(tmpdir(), 'taste-db-'));
  try {
    const path = join(dir, 'taste.db');
    const old = new DatabaseSync(path);
    old.exec(`PRAGMA foreign_keys = ON; ${migrations[0]} ${migrations[1]} PRAGMA user_version = 2;
      INSERT INTO users VALUES ('u1', 'w1', 'person@example.com', 1, 'P', 1);
      INSERT INTO scans (id, package, version, rules_version, status, trigger, verdict, created_at, finished_at)
        VALUES ('s1', 'ms', '2.1.3', 1, 'done', 'user', 'red', ${NOW}, ${NOW});
      INSERT INTO scans (id, package, version, rules_version, status, trigger, error, created_at, finished_at)
        VALUES ('s2', 'ms', '2.1.3', 1, 'failed', 'user', 'too slow', ${NOW}, ${NOW});
      INSERT INTO steps (scan_id, phase, tool, reason, duration_ms) VALUES ('s2', 'install', 'install', 'r', 1);
      INSERT INTO user_scans VALUES ('u1', 's1', ${NOW}, 1);
      INSERT INTO sprites (name, status, clean_checkpoint_id, updated_at) VALUES ('taste-test-1', 'free', 'c1', 1);`);
    old.close();
    const store = new Store(path, 1);
    // Its old words would now say something else, so it waits until somebody tests that version again.
    assert.deepEqual(
      [store.latest('ms', '2.1.3'), store.latestOf('ms'), store.report('s1'), store.packages(FIRST).total],
      [null, null, null, 0],
    );
    assert.equal(store.report('s2')?.steps.length, 1, 'a failed test has no such words');
    assert.equal(store.sprite('taste-test-1')?.cleanCheckpointId, 'c1');
    assert.equal(store.requestScan(ask({ fresh: true, by: by('v1', null) }), NOW).kind, 'created');
    store.close();
    const reader = new DatabaseSync(path);
    assert.equal(
      reader.prepare("SELECT count(*) AS n FROM scans WHERE id = 's1'").get()?.n,
      1,
      'still there',
    );
    assert.doesNotMatch(JSON.stringify(reader.prepare('SELECT sql FROM sqlite_master').all()), /user|email/);
    reader.close();
  } finally {
    rmSync(dir, { recursive: true });
  }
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
    tag: 'Opens SSH keys',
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

test('remembers what npm knows, and keeps it when npm does not answer', () => {
  const store = setup();
  assert.equal(store.facts('ms'), null);
  assert.equal(store.knows('ms'), false);
  store.requestScan(ask(), NOW);
  assert.equal(store.knows('ms'), true);
  store.saveFacts('ms', { weeklyDownloads: null, firstPublishedAt: 5 });
  assert.deepEqual(store.facts('ms'), { weeklyDownloads: null, firstPublishedAt: 5, checkedAt: 0 });
  store.saveFacts('ms', { weeklyDownloads: 12, firstPublishedAt: null }, NOW);
  store.saveFacts('ms', { weeklyDownloads: null, firstPublishedAt: null });
  assert.deepEqual(store.facts('ms'), { weeklyDownloads: 12, firstPublishedAt: 5, checkedAt: NOW });
});

test('tags come back in the same order', () => {
  const store = setup();
  store.requestScan(ask(), NOW);
  const id = store.claimNext(NOW)?.scan.id ?? '';
  assert.deepEqual(store.report(id)?.tags, [], 'none while it runs');
  store.finishScan(id, { ...result('yellow'), tags: ['Opens SSH keys', 'Contacts a.io'] }, NOW);
  assert.deepEqual(store.latest('ms', '2.1.3')?.tags, ['Opens SSH keys', 'Contacts a.io']);
  assert.deepEqual(store.report(id)?.tags, ['Opens SSH keys', 'Contacts a.io']);
});

const older = (version: string) => {
  const { fresh: _fresh, by: _by, ...details } = ask({ version });
  return details;
};

test('an older version is only tested when no visitor waits, and no list mentions it', () => {
  const store = setup();
  const id = finished(store, 'yellow');
  assert.equal(store.requestComparison(older('2.0.0'), id, NOW), true);
  assert.equal(store.requestComparison(older('2.0.0'), id, NOW), false, 'it is waiting already');
  const mine = store.requestScan(ask({ package: 'mine' }), NOW + 5);
  assert.ok(mine.kind === 'created');
  assert.equal(store.report(mine.scan.id)?.queuePosition, 0, 'the older version does not count');

  const first = store.claimNext(NOW + 6);
  assert.equal(first?.scan.package, 'mine', 'although it came later');
  store.finishScan(first?.scan.id ?? '', result('green'), NOW + 7);
  store.setSprite('taste-test-1', 'free');
  const second = store.claimNext(NOW + 8);
  assert.deepEqual([second?.scan.version, second?.scan.comparedFor], ['2.0.0', { id, version: '2.1.3' }]);
  assert.deepEqual(store.comparisonScan(id), { id: second?.scan.id, status: 'running' });
  store.finishScan(second?.scan.id ?? '', result('green'), NOW + 9);

  assert.deepEqual(
    store.packages(FIRST).items.map((s) => `${s.package}@${s.version}`),
    ['mine@2.1.3', 'ms@2.1.3'],
  );
  assert.equal(store.latestOf('ms')?.version, '2.1.3');
  assert.equal(store.latest('ms', '2.0.0')?.id, second?.scan.id, 'but its report can be opened');
  assert.equal(store.resultOf('ms', '2.0.0')?.id, second?.scan.id);
  assert.equal(
    store.requestScan(ask({ version: '2.0.0' }), NOW + 10).kind,
    'created',
    'a visitor gets a test of their own, with an explanation',
  );
});

test('a visitor who asks for a version that waits to be compared gets an ordinary test', () => {
  const store = setup();
  const id = finished(store, 'yellow');
  store.requestComparison(older('2.0.0'), id, NOW);
  const asked = store.requestScan(ask({ version: '2.0.0', by: by('v1', null) }), NOW + 1);
  assert.equal(asked.kind, 'joined');
  const claimed = store.claimNext(NOW + 2);
  assert.deepEqual([claimed?.scan.version, claimed?.scan.comparedFor], ['2.0.0', null]);
  assert.equal(store.comparisonScan(id), null);
});

test('waits for a comparison, saves it, and gives up when the rules changed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'taste-db-'));
  try {
    const path = join(dir, 'taste.db');
    const store = new Store(path, 1);
    store.setCleanCheckpoint('taste-test-1', 'v1', NOW);
    const scan = (name: string, over: Partial<FinishedScan>) => {
      const asked = store.requestScan(ask({ package: name }), NOW);
      const id = store.claimNext(NOW)?.scan.id ?? '';
      assert.equal(asked.kind, 'created');
      store.finishScan(id, { ...result('green'), compareWith: '2.0.0', ...over }, NOW);
      store.setSprite('taste-test-1', 'free');
      return id;
    };
    const [a, b, none] = [scan('a', {}), scan('b', {}), scan('c', { tags: [] })];
    assert.equal(store.report(none)?.comparison, null, 'without tags nothing can be new');
    assert.deepEqual(store.waitingToCompare().sort(), [a, b].sort());
    assert.deepEqual(store.waitingToCompare({ package: 'a', version: '2.0.0' }), [a]);
    assert.deepEqual(store.waitingToCompare({ package: 'a', version: '1.0.0' }), []);

    const done = { version: '2.0.0', state: 'done', news: ['x'], lines: [1], only: null } as const;
    const raised = {
      verdict: 'yellow',
      installVerdict: 'yellow',
      usageVerdict: 'green',
      summary: 'y',
    } as const;
    store.saveComparison(a, { ...done, news: ['x'], lines: [1] }, raised);
    const saved = store.latest('a', '2.1.3');
    assert.deepEqual([saved?.comparison, saved?.verdict, saved?.summary], [done, 'yellow', 'y']);
    store.close();

    const after = new Store(path, 2);
    after.adoptWaiting();
    assert.deepEqual(
      [a, b].map((id) => after.report(id)?.comparison?.state),
      ['done', 'failed'],
    );
    after.close();
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('nobody waits for a test machine that never comes', () => {
  const store = setup();
  const id = finished(store, 'yellow');
  const visitor = by('v1', null);
  const ready = store.requestScan(ask({ package: 'a', by: visitor }), NOW);
  assert.ok(ready.kind === 'created');
  const machines = () => store.report(ready.scan.id)?.testMachines;
  assert.equal(machines(), 'ready');

  store.setSprite('taste-test-1', 'broken', 'the API was busy');
  assert.equal(machines(), 'broken');
  assert.equal(store.requestScan(ask({ package: 'b', by: visitor }), NOW).kind, 'created', 'that passes');

  store.setSprite('taste-test-1', 'unprepared');
  assert.equal(machines(), 'none');
  const refused = store.requestScan(ask({ package: 'c', by: visitor }), NOW);
  assert.deepEqual(refused, { kind: 'limit', which: 'no_machine', retryAt: null });
  assert.equal(store.requestScan(ask({ by: visitor }), NOW).kind, 'saved', 'saved results still work');
  assert.equal(
    store.requestScan(ask({ package: 'd' }), NOW).kind,
    'created',
    'our own scripts may prepare work',
  );
  assert.equal(store.report(id)?.testMachines, null, 'a finished test waits for nothing');
});
