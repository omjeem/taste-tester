import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseConfig } from '@taste/config';
import { type ScanRequest, Store } from '@taste/db';
import type { ScanReport, Verdict } from '@taste/shared';
import { buildApp } from './app.ts';
import { FLOOD } from './guard.ts';
import { LiveUpdates } from './live.ts';
import { type PackageInfo, type Registry, RegistryError } from './registry.ts';

const SITE = 'https://taste.test';
const ORIGIN = { origin: SITE };

async function setup(options: { env?: Record<string, string>; log?: string[] } = {}) {
  const config = parseConfig({
    NODE_ENV: 'production',
    PUBLIC_BASE_URL: SITE,
    GEMINI_API_KEY: 'x',
    GEMINI_MODEL: 'x',
    SPRITES_TOKEN: 'x',
    TEST_SPRITES: 'taste-test-1',
    DAILY_SCAN_LIMIT: '2',
    ...options.env,
  });
  const store = new Store(':memory:', 1);
  store.setCleanCheckpoint('taste-test-1', 'clean-1');
  const asked: string[] = [];
  const registry: Registry = {
    find: async ({ name, wanted }): Promise<PackageInfo> => {
      if (name === 'missing')
        throw new RegistryError('not_found', 'missing is not on the public npm registry.');
      const version = wanted === 'latest' ? '1.0.0' : wanted;
      return {
        name,
        version,
        description: 'd',
        readme: null,
        publishedAt: null,
        firstPublishedAt: name === 'a' ? 1000 : null,
        olderVersion: null,
        installScripts: [],
        commands: [],
        demo: false,
      };
    },
    downloads: async (name) => {
      asked.push(name);
      return 1234;
    },
  };
  let woken = 0;
  const live = new LiveUpdates();
  const worker = { wake: () => void woken++ };
  const logTo = { write: (line: string) => void options.log?.push(line) };
  const app = await buildApp({ config, store, registry, worker, live, web: '/nowhere', logTo });

  /** Someone with a browser: keeps the cookie that the site sent. */
  const visitor = (address = '203.0.113.7') => {
    let jar: Record<string, string> = {};
    const headers = { 'fly-client-ip': address };
    const get = async (url: string) => {
      const response = await app.inject({ url, cookies: jar, headers });
      for (const { name, value } of response.cookies) jar = { ...jar, [name]: value };
      return response;
    };
    const start = async (name: unknown, more: Record<string, unknown> = {}) => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/scans',
        cookies: jar,
        headers: { ...headers, ...ORIGIN },
        payload: { package: name, ...more },
      });
      for (const { name: key, value } of response.cookies) jar = { ...jar, [key]: value };
      return response;
    };
    const forget = () => {
      jar = {};
    };
    return { get, start, forget, cookie: () => jar.taste_visitor };
  };
  return { app, store, live, visitor, asked, woken: () => woken };
}

const saved = (store: Store, name: string, verdict: Verdict, over: Partial<ScanRequest> = {}): string => {
  store.requestScan({
    package: name,
    version: '1.0.0',
    description: null,
    publishedAt: null,
    installScripts: [],
    demo: false,
    fresh: true,
    by: null,
    ...over,
  });
  const id = store.claimNext()?.scan.id ?? '';
  store.finishScan(id, {
    installVerdict: verdict,
    usageVerdict: verdict,
    verdict,
    tags: [],
    summary: 's',
    explanation: null,
    coverage: null,
    notTested: [],
    compareWith: null,
  });
  store.setSprite('taste-test-1', 'free');
  return id;
};

test('anyone can test any package, without an account', async () => {
  const { visitor, woken } = await setup({ env: { DAILY_SCAN_LIMIT: '10' } });
  const { start } = visitor();
  for (const name of ['../x', 'https://evil.com/x.tgz', 'x; id', '', 5, 'a'.repeat(500)]) {
    assert.equal((await start(name)).statusCode, 400, String(name));
  }
  assert.equal((await start('missing')).statusCode, 404);
  assert.equal((await start('a')).json().kind, 'created');
  assert.equal((await start('a')).json().kind, 'joined');
  assert.equal((await start('@scope/b@2.0.0')).json().kind, 'created');
  assert.equal(woken(), 2, 'only new scans wake the worker');
});

test('a visitor gets one cookie when they arrive, and keeps it', async () => {
  const { app, visitor } = await setup();
  const first = await app.inject({ url: '/api/packages' });
  const cookie = first.cookies.find((c) => c.name === 'taste_visitor');
  assert.match(cookie?.value ?? '', /^[\w-]{22}$/);
  assert.deepEqual(
    [cookie?.httpOnly, cookie?.secure, cookie?.sameSite, cookie?.path],
    [true, true, 'Lax', '/'],
  );
  const { get } = visitor();
  await get('/api/packages');
  assert.equal((await get('/api/packages')).cookies.length, 0, 'not sent again');
  const odd = await app.inject({ url: '/api/packages', cookies: { taste_visitor: 'a b"<script>' } });
  assert.equal(odd.cookies.length, 1, 'something else in its place is replaced');
  assert.equal((await app.inject({ url: '/assets/x.js' })).cookies.length, 0, 'files are the same for all');
});

test('each visitor has a daily limit and sees only their own tests', async () => {
  const { visitor } = await setup();
  const [ann, ben] = [visitor('203.0.113.1'), visitor('203.0.113.2')];
  for (const name of ['a', 'b']) assert.equal((await ann.start(name)).statusCode, 200);
  const over = await ann.start('c');
  assert.deepEqual([over.statusCode, over.json().code], [429, 'visitor']);
  assert.match(over.json().error, /2 new tests a day/);
  assert.ok(over.json().retryAt > Date.now());
  assert.equal((await ben.start('c')).statusCode, 200);

  const mine = (await ann.get('/api/my-tests')).json();
  assert.deepEqual(mine.scans.map((s: ScanReport) => s.package).sort(), ['a', 'b']);
  assert.deepEqual([mine.usedToday, mine.dailyLimit], [2, 2]);
  assert.deepEqual((await visitor().get('/api/my-tests')).json().scans, []);
});

test('deleting the cookie gives no more than three tests at once and no endless supply', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { store, visitor } = await setup();
  const sneaky = visitor();
  const finishAll = () => {
    for (let next = store.claimNext(); next; next = store.claimNext()) {
      store.failScan(next.scan.id, 'x');
      store.setSprite('taste-test-1', 'free');
    }
  };
  const again = (n: number) => {
    sneaky.forget();
    return sneaky.start(`p${n}`);
  };
  for (const n of [1, 2, 3]) assert.equal((await again(n)).statusCode, 200);
  assert.equal((await again(4)).json().code, 'at_once');
  let started = 3;
  let answer = await again(5);
  for (let n = 10; started < 40; n++) {
    finishAll();
    t.mock.timers.tick(60_000); // Slow enough to stay below the flood guard.
    answer = await again(n);
    if (answer.statusCode !== 200) break;
    started++;
  }
  assert.deepEqual([started, answer.statusCode, answer.json().code], [30, 429, 'address']);
  assert.equal((await visitor('198.51.100.9').start('x')).statusCode, 200, 'someone else is not affected');
});

test('an address that floods the site is blocked, and nobody else is', async () => {
  const log: string[] = [];
  const { app, visitor } = await setup({ log });
  const flood = async (url: string, times: number, address = '203.0.113.7') => {
    let last = await app.inject({ url, headers: { 'fly-client-ip': address } });
    for (let i = 1; i < times; i++) last = await app.inject({ url, headers: { 'fly-client-ip': address } });
    return last;
  };
  const slow = await flood('/packages', FLOOD.perMinute + 1);
  assert.deepEqual(
    [slow.statusCode, Number(slow.headers['retry-after']) <= 60],
    [429, true],
    'pages count too',
  );
  const blocked = await flood('/api/packages', FLOOD.blockFrom);
  assert.equal(blocked.statusCode, 403);
  assert.match(blocked.json().error, /blocked for 60 minutes/);
  assert.equal((await visitor('203.0.113.8').get('/api/packages')).statusCode, 200);
  assert.equal(log.filter((line) => line.includes('blocked for 60 minutes')).length, 1, 'logged once');
  assert.doesNotMatch(log.join(''), /203\.0\.113/, 'the log has no addresses');
});

test('a flood cannot hide behind a faked address, and an unknown address blocks nobody', async () => {
  const { app } = await setup();
  const ask = (headers: Record<string, string>) => app.inject({ url: '/api/lookup?package=x', headers });
  const answers = [];
  for (let i = 0; i < 31; i++) {
    const faked = { 'x-forwarded-for': `10.0.0.${i}`, 'x-real-ip': `198.51.100.${i}` };
    answers.push((await ask({ ...faked, 'fly-client-ip': '203.0.113.7' })).statusCode);
  }
  assert.deepEqual([answers.at(0), answers.at(29), answers.at(30)], [200, 200, 429]);
  for (let i = 0; i < 40; i++)
    assert.equal((await ask({ 'fly-client-ip': i % 2 ? '10.0.0.1' : 'nonsense' })).statusCode, 200);
});

test('another site cannot make a visitor start anything', async () => {
  const { app } = await setup();
  const post = (headers: Record<string, string>) =>
    app.inject({ method: 'POST', url: '/api/scans', headers, payload: { package: 'x' } });
  assert.equal((await post({ origin: 'https://evil.com' })).statusCode, 403);
  assert.equal((await post({ origin: 'null' })).statusCode, 403);
  assert.equal((await post(ORIGIN)).statusCode, 200);
  assert.equal((await post({})).statusCode, 200, 'the taste command is not a browser and sends no origin');
});

test('results are open to anyone and never show who asked', async () => {
  const { app, store, visitor } = await setup();
  const ann = visitor();
  await ann.start('@scope/thing');
  const id = store.claimNext()?.scan.id ?? '';
  store.failScan(id, 'x');
  store.setSprite('taste-test-1', 'free');
  const done = saved(store, '@scope/thing', 'green');
  const pages = await Promise.all(
    [
      '/api/packages',
      '/api/packages?query=thing&verdict=green',
      '/api/report?package=%40scope%2Fthing&version=1.0.0',
      `/api/scans/${id}`,
      '/api/lookup?package=%40scope%2Fthing',
      '/api/presets',
      '/api/health',
    ].map((url) => app.inject({ url })),
  );
  for (const page of pages) {
    assert.equal(page.statusCode, 200);
    assert.doesNotMatch(page.body, new RegExp(`visitor|address|203\\.0\\.113|${ann.cookie()}`, 'i'));
  }
  assert.equal(pages[4]?.json().saved.id, done);
  assert.equal((await app.inject({ url: '/api/report?package=nope&version=1.0.0' })).statusCode, 404);
  assert.equal((await app.inject({ url: '/api/packages?page=0' })).statusCode, 400);
});

test('the live view starts with the saved state, follows changes and closes at the end', async () => {
  const { app, store, live, visitor } = await setup();
  await visitor().start('x');
  const id = store.claimNext()?.scan.id ?? '';
  await app.listen({ port: 0, host: '127.0.0.1' });
  const address = app.server.address();
  const port = typeof address === 'object' ? address?.port : 0;
  const url = `http://127.0.0.1:${port}/api/scans/${id}/live`;
  const headers = { 'fly-client-ip': '203.0.113.7' };
  const response = await fetch(url, { headers });
  assert.match(response.headers.get('content-type') ?? '', /event-stream/);

  const others = await Promise.all(
    Array.from({ length: FLOOD.liveViews }, () => fetch(url, { headers }).then((r) => r.status)),
  );
  assert.equal(others.filter((status) => status === 429).length, 1, 'one too many from the same address');

  setTimeout(() => {
    store.setStage(id, 'installing');
    live.publish(id);
  }, 30);
  setTimeout(() => {
    store.failScan(id, 'stopped');
    live.publish(id);
  }, 400);
  const text = await response.text(); // Only returns once the server has closed the stream.
  const stages = [...text.matchAll(/^data: (\{"id".*)$/gm)].map(
    (m) => (JSON.parse(m[1] ?? '') as ScanReport).stage,
  );
  assert.deepEqual(stages, ['resetting', 'installing', 'finished']);
  assert.match(text, /event: end/);
  assert.equal(live.open, 0, 'nothing is left listening');

  const again = await (await fetch(url, { headers })).text();
  assert.match(again, /"status":"failed"[\s\S]*event: end/, 'a finished scan answers and closes at once');
  await app.close();
});

test('the live view stays open while an older version is compared', async () => {
  const { app, store, live, visitor } = await setup();
  await visitor().start('x');
  const id = store.claimNext()?.scan.id ?? '';
  const done = { installVerdict: 'green', usageVerdict: 'green', verdict: 'green', summary: 's' } as const;
  const rest = { explanation: null, coverage: null, notTested: [], compareWith: '0.9.0' };
  store.finishScan(id, { ...done, ...rest, tags: ['Runs a script on install'] });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const address = app.server.address();
  const port = typeof address === 'object' ? address?.port : 0;
  const headers = { 'fly-client-ip': '203.0.113.9' };
  const response = await fetch(`http://127.0.0.1:${port}/api/scans/${id}/live`, { headers });
  const news = { version: '0.9.0', state: 'done', news: ['x'], lines: [], only: null } as const;
  setTimeout(() => {
    store.saveComparison(id, { ...news, news: ['x'], lines: [] }, { ...done, verdict: 'yellow' });
    live.publish(id);
  }, 200);
  const text = await response.text(); // Only returns once the server has closed the stream.
  const states = [...text.matchAll(/^data: (\{"id".*)$/gm)].map((m) => {
    const report = JSON.parse(m[1] ?? '') as ScanReport;
    return [report.status, report.comparison?.state, report.verdict];
  });
  assert.deepEqual(states, [
    ['done', 'running', 'green'],
    ['done', 'done', 'yellow'],
  ]);
  await app.close();
});

test('the log only holds problems, without a cookie, an address or what comes after the path', async () => {
  const lines: string[] = [];
  const { store, visitor } = await setup({ log: lines });
  const ann = visitor();
  await ann.get('/api/my-tests?note=private');
  await ann.start('a');
  assert.deepEqual(lines, [], 'ordinary requests leave no trace');

  store.close();
  const broken = await ann.get('/api/my-tests?note=private');
  assert.deepEqual([broken.statusCode, broken.json()], [500, { error: 'Something went wrong on our side.' }]);
  assert.match(lines.join(''), /"path":"\/api\/my-tests"/);
  for (const secret of ['private', '203.0.113', ann.cookie() ?? '-'])
    assert.ok(!lines.join('').includes(secret), secret);
});

test('errors never repeat internal details, and pages carry protective headers', async () => {
  const { app } = await setup();
  const missing = await app.inject({ url: '/api/nope' });
  assert.deepEqual([missing.statusCode, missing.json()], [404, { error: 'Not found.' }]);
  assert.match(String(missing.headers['content-security-policy']), /default-src 'self'/);
  const health = await app.inject({ url: '/api/health' });
  assert.deepEqual(health.json(), {
    ok: true,
    database: true,
    testMachines: { free: 1 },
    unfinishedTests: 0,
  });
  for (const gone of ['/api/admin', '/api/me', '/auth/login'])
    assert.equal((await app.inject({ url: gone })).statusCode, 404, `${gone} is gone`);
});

test('says how much a package is used, but only for packages that were tested here', async () => {
  const { visitor, asked } = await setup();
  const { get, start } = visitor();
  assert.equal((await get('/api/about?package=a')).statusCode, 404);
  assert.deepEqual(asked, [], 'npm is not asked for just any name');
  await start('a');
  const facts = { weeklyDownloads: 1234, firstPublishedAt: 1000 };
  const all = await Promise.all([get('/api/about?package=a'), get('/api/about?package=a')]);
  assert.deepEqual(
    [...all, await get('/api/about?package=a')].map((r) => r.json()),
    [facts, facts, facts],
  );
  assert.deepEqual(asked, ['a'], 'once for everybody');
});

test('an example about one version stays with that version', async () => {
  const { store, visitor } = await setup();
  const wanted = saved(store, 'swagger-ui-dist', 'yellow', { version: '5.18.0' });
  saved(store, 'swagger-ui-dist', 'green', { version: '6.0.0' });
  saved(store, 'chalk', 'green', { version: '1.0.0' });
  const newest = saved(store, 'chalk', 'green', { version: '2.0.0' });
  const { presets } = (await visitor().get('/api/presets')).json();
  const latest = (name: string) => presets.find((p: { package: string }) => p.package === name)?.latest;
  assert.equal(latest('swagger-ui-dist')?.id, wanted);
  assert.equal(latest('chalk')?.id, newest);
  assert.equal(latest('esbuild'), null, 'nobody tested it here yet');
});

test('says at once when there is no test machine, instead of letting people wait', async () => {
  const { store, visitor, woken } = await setup();
  saved(store, 'known', 'green');
  store.setSprite('taste-test-1', 'unprepared');
  const { start, get } = visitor();
  const refused = await start('new-one');
  assert.deepEqual([refused.statusCode, refused.json().code], [503, 'no_machine']);
  assert.match(refused.json().error, /No test machine is set up here/);
  assert.equal(woken(), 0);
  assert.equal((await start('known@1.0.0')).json().kind, 'saved');
  assert.equal((await get('/api/my-tests')).json().usedToday, 0, 'it does not count');
});
