import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseConfig } from '@taste/config';
import { type ScanRequest, Store } from '@taste/db';
import type { ScanReport, Verdict } from '@taste/shared';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { buildApp } from './app.ts';
import { localPath } from './auth.ts';
import { LiveUpdates } from './live.ts';
import { type PackageInfo, type Registry, RegistryError } from './registry.ts';
import { createWorkos } from './workos.ts';

const SITE = 'https://taste.test';
const CLIENT = 'client_test';
const ISSUER = `https://api.workos.com/user_management/${CLIENT}`;
const ORIGIN = { origin: SITE };
const { publicKey, privateKey } = await generateKeyPair('RS256');
const stranger = await generateKeyPair('RS256');
const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), alg: 'RS256', kid: 'k1' }] });

type Claims = { sub?: string; issuer?: string; client?: string; expiresIn?: number; key?: CryptoKey };
function token({
  sub = 'user_1',
  issuer = ISSUER,
  client = CLIENT,
  expiresIn = 300,
  key = privateKey,
}: Claims = {}) {
  return new SignJWT({ client_id: client, sid: 'session_1' })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setSubject(sub)
    .setIssuer(issuer)
    .setExpirationTime(Math.floor(Date.now() / 1000) + expiresIn)
    .sign(key);
}

const people: Record<string, { email: string; email_verified: boolean }> = {
  user_1: { email: 'dev@example.com', email_verified: true },
  user_admin: { email: 'Admin@Example.com', email_verified: true },
  user_fake_admin: { email: 'admin@example.com', email_verified: false },
};

async function setup(options: { env?: Record<string, string>; log?: string[] } = {}) {
  const config = parseConfig({
    NODE_ENV: 'production',
    PUBLIC_BASE_URL: SITE,
    GEMINI_API_KEY: 'x',
    GEMINI_MODEL: 'x',
    SPRITES_TOKEN: 'x',
    TEST_SPRITES: 'taste-test-1',
    ADMIN_EMAIL: 'admin@example.com',
    WORKOS_CLIENT_ID: CLIENT,
    WORKOS_API_KEY: 'workos-api-key',
    WORKOS_COOKIE_PASSWORD: 'p'.repeat(32),
    DAILY_SCAN_LIMIT: '2',
    ...options.env,
  });
  const store = new Store(':memory:', 1);
  store.setCleanCheckpoint('taste-test-1', 'clean-1');
  const workosCalls: { url: string; body: Record<string, string> }[] = [];
  let who = 'user_1';
  const workos =
    config.login &&
    createWorkos({
      login: config.login,
      store,
      keys,
      fetch: async (url, init) => {
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, string>) : {};
        workosCalls.push({ url: String(url), body });
        const id = /\/users\/(\w+)$/.exec(String(url))?.[1];
        if (id) return Response.json({ id, ...people[id] });
        if (body.code === 'bad' || body.refresh_token === 'revoked')
          return new Response('{}', { status: 400 });
        const access_token = await token({ sub: who });
        return Response.json({ access_token, refresh_token: 'refresh-2', user: { id: who, ...people[who] } });
      },
    });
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
        installScripts: [],
        commands: [],
        demo: false,
      };
    },
  };
  let woken = 0;
  const repaired: string[] = [];
  const live = new LiveUpdates();
  const worker = { wake: () => void woken++, repair: async (name: string) => void repaired.push(name) };
  const logTo = { write: (line: string) => void options.log?.push(line) };
  const app = await buildApp({ config, store, registry, worker, live, workos, web: '/nowhere', logTo });

  const cookies = (response: { cookies: { name: string; value: string }[] }) =>
    Object.fromEntries(response.cookies.filter((c) => c.value).map((c) => [c.name, c.value]));
  /** Goes through the whole browser login and returns the session cookie. */
  const signIn = async (user = 'user_1', returnTo = '/dashboard') => {
    who = user;
    const start = await app.inject({ url: `/auth/login?return=${encodeURIComponent(returnTo)}` });
    const state = new URL(String(start.headers.location)).searchParams.get('state');
    const back = await app.inject({
      url: `/auth/callback?code=good&state=${state}`,
      cookies: cookies(start),
    });
    return { start, back, session: cookies(back) };
  };
  return { app, store, live, signIn, cookies, workosCalls, repaired, woken: () => woken };
}

const saved = (store: Store, name: string, verdict: Verdict, over: Partial<ScanRequest> = {}): string => {
  store.requestScan({
    package: name,
    version: '1.0.0',
    description: null,
    publishedAt: null,
    installScripts: [],
    demo: false,
    trigger: 'user',
    userId: null,
    fresh: true,
    dailyLimit: null,
    ...over,
  });
  const id = store.claimNext()?.scan.id ?? '';
  store.finishScan(id, {
    installVerdict: verdict,
    usageVerdict: verdict,
    verdict,
    score: 0,
    summary: 's',
    explanation: null,
    coverage: null,
    notTested: [],
  });
  store.setSprite('taste-test-1', 'free');
  return id;
};

test('browser login: hosted page, checked state, HTTP-only cookie', async () => {
  const { app, signIn, workosCalls } = await setup();
  const { start, back, session } = await signIn('user_1', '/packages');
  const url = new URL(String(start.headers.location));
  assert.equal(url.origin + url.pathname, 'https://api.workos.com/user_management/authorize');
  assert.equal(url.searchParams.get('redirect_uri'), `${SITE}/auth/callback`);
  assert.ok((url.searchParams.get('state') ?? '').length >= 40);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(back.headers.location, '/packages');
  const cookie = back.cookies.find((c) => c.name === 'taste_session');
  assert.deepEqual(
    [cookie?.httpOnly, cookie?.secure, cookie?.sameSite, cookie?.path],
    [true, true, 'Lax', '/'],
  );
  assert.equal(workosCalls[0]?.body.code_verifier?.length, 43);

  const me = (await app.inject({ url: '/api/me', cookies: session })).json();
  assert.deepEqual(me.user, { email: 'dev@example.com', name: null, admin: false });
});

test('the log never holds a login code, a cookie or a token', async () => {
  const lines: string[] = [];
  const { app, signIn } = await setup({ log: lines });
  const { session } = await signIn();
  const bearer = await token();
  await app.inject({ url: '/api/me?note=private', headers: { authorization: `Bearer ${bearer}` } });
  const log = lines.join('');
  assert.match(log, /"path":"\/auth\/callback"/);
  assert.match(log, /"path":"\/api\/me"/);
  for (const secret of ['good', 'state', 'private', 'remoteAddress', session.taste_session ?? '-', bearer])
    assert.ok(!log.includes(secret), secret.slice(0, 20));
});

test('a callback with a missing, wrong or reused state signs nobody in', async () => {
  const { app, cookies } = await setup();
  const start = await app.inject({ url: '/auth/login' });
  const state = new URL(String(start.headers.location)).searchParams.get('state');
  for (const [url, jar] of [
    [`/auth/callback?code=good&state=${state}`, {}],
    ['/auth/callback?code=good&state=wrong', cookies(start)],
    ['/auth/callback?code=good', cookies(start)],
    [`/auth/callback?state=${state}`, cookies(start)],
    [`/auth/callback?code=bad&state=${state}`, cookies(start)],
    [`/auth/callback?code=good&state=${state}`, { taste_login: 'forged' }],
  ] as const) {
    const response = await app.inject({ url, cookies: jar });
    assert.equal(response.headers.location, '/?login=failed', url);
    assert.equal(cookies(response).taste_session, undefined);
  }
});

test('after login only our own pages can be the next stop', () => {
  assert.equal(localPath('/packages/@scope/x/1.0.0?a=b'), '/packages/@scope/x/1.0.0?a=b');
  for (const bad of [
    '//evil.com',
    '/\\evil.com',
    'https://evil.com',
    'javascript:alert(1)',
    '/a b',
    '/auth/login',
    '',
    undefined,
    5,
  ]) {
    assert.equal(localPath(bad), '/dashboard', String(bad));
  }
});

test('the CLI token and the browser session belong to the same user', async () => {
  const { app, signIn, store } = await setup();
  const authorization = `Bearer ${await token()}`;
  const asked = await app.inject({
    method: 'POST',
    url: '/api/scans',
    headers: { authorization },
    payload: { package: 'left-pad' },
  });
  assert.deepEqual([asked.statusCode, asked.json().kind], [200, 'created']);
  const { session } = await signIn('user_1');
  const dashboard = (await app.inject({ url: '/api/dashboard', cookies: session })).json();
  assert.deepEqual(
    dashboard.scans.map((s: ScanReport) => s.package),
    ['left-pad'],
  );
  assert.equal(dashboard.usedToday, 1);
  assert.equal(store.adminScans()[0]?.requestedBy[0], 'dev@example.com');
});

test('forged, foreign, expired and broken tokens are refused', async () => {
  const { app } = await setup();
  const [header, , signature] = (await token()).split('.');
  const bad = [
    await token({ key: stranger.privateKey }),
    await token({ issuer: 'https://evil.example' }),
    await token({ client: 'client_other' }),
    await token({ expiresIn: -10 }),
    `${header}.${Buffer.from(JSON.stringify({ sub: 'user_admin', iss: ISSUER, exp: 9999999999 })).toString('base64url')}.${signature}`,
    `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: 'user_1', iss: ISSUER })).toString('base64url')}.`,
    'nonsense',
  ];
  for (const each of bad) {
    const headers = { authorization: `Bearer ${each}` };
    assert.equal((await app.inject({ url: '/api/dashboard', headers })).statusCode, 401);
  }
  assert.equal(
    (await app.inject({ url: '/api/dashboard', cookies: { taste_session: 'forged' } })).statusCode,
    401,
  );
});

test('an expired session is renewed once, and ends when it was revoked', async () => {
  const { app, store, workosCalls, cookies } = await setup();
  const { createSealer } = await import('./seal.ts');
  const sealer = createSealer('p'.repeat(32));
  store.saveUser({ workosUserId: 'user_1', email: 'dev@example.com', emailVerified: true, name: null });
  const cookie = async (r: string) => ({
    taste_session: await sealer.seal({ a: await token({ expiresIn: -5 }), r }, 'session', 1000),
  });

  const jar = await cookie('refresh-1');
  const both = await Promise.all([1, 2].map(() => app.inject({ url: '/api/me', cookies: jar })));
  for (const response of both) {
    assert.equal(response.json().user.email, 'dev@example.com');
    assert.ok(cookies(response).taste_session, 'the new session is sent back');
  }
  assert.equal(workosCalls.filter((call) => call.body.grant_type === 'refresh_token').length, 1);

  const ended = await app.inject({ url: '/api/me', cookies: await cookie('revoked') });
  assert.equal(ended.json().user, null);
  assert.equal(ended.cookies.find((c) => c.name === 'taste_session')?.value, '');
});

test('another site cannot make a visitor start anything', async () => {
  const { app, signIn } = await setup();
  const { session } = await signIn();
  const post = (headers: Record<string, string>) =>
    app.inject({ method: 'POST', url: '/api/scans', cookies: session, headers, payload: { package: 'x' } });
  assert.equal((await post({ origin: 'https://evil.com' })).statusCode, 403);
  assert.equal((await post({})).statusCode, 403);
  assert.equal((await post(ORIGIN)).statusCode, 200);
});

test('signing out clears the cookie and ends the session at WorkOS', async () => {
  const { app, signIn } = await setup();
  const { session } = await signIn();
  const out = await app.inject({ method: 'POST', url: '/auth/logout', cookies: session, headers: ORIGIN });
  assert.match(out.json().next, /sessions\/logout\?session_id=session_1/);
  assert.equal(out.cookies.find((c) => c.name === 'taste_session')?.value, '');
});

test('starting a scan needs a login, a valid name and room in the daily limit', async () => {
  const { app, signIn, woken } = await setup();
  const post = (name: unknown, jar = {}) =>
    app.inject({
      method: 'POST',
      url: '/api/scans',
      cookies: jar,
      headers: ORIGIN,
      payload: { package: name, userId: 'someone-else' },
    });
  assert.equal((await post('x')).statusCode, 401);
  const { session } = await signIn();
  for (const name of ['../x', 'https://evil.com/x.tgz', 'x; id', '', 5, 'a'.repeat(500)]) {
    assert.equal((await post(name, session)).statusCode, 400, String(name));
  }
  assert.equal((await post('missing', session)).statusCode, 404);
  assert.equal((await post('a', session)).json().kind, 'created');
  assert.equal((await post('a', session)).json().kind, 'joined');
  assert.equal((await post('b', session)).json().kind, 'created');
  const over = await post('c', session);
  assert.deepEqual([over.statusCode, over.json().code], [429, 'daily_limit']);
  assert.equal(woken(), 2, 'only new scans wake the worker');
});

test('reading results needs no login and never shows who asked', async () => {
  const { app, store } = await setup();
  const user = store.saveUser({
    workosUserId: 'user_1',
    email: 'private@example.com',
    emailVerified: true,
    name: 'Private',
  });
  const id = saved(store, '@scope/thing', 'green', { userId: user.id });
  const pages = await Promise.all(
    [
      '/api/packages',
      '/api/packages?query=thing&verdict=green',
      '/api/report?package=%40scope%2Fthing&version=1.0.0',
      `/api/scans/${id}`,
      '/api/lookup?package=%40scope%2Fthing',
      '/api/presets',
    ].map((url) => app.inject({ url })),
  );
  for (const page of pages) {
    assert.equal(page.statusCode, 200);
    assert.doesNotMatch(page.body, new RegExp(`private|${user.id}`, 'i'));
  }
  assert.equal(pages[4]?.json().saved.id, id);
  assert.equal((await app.inject({ url: '/api/report?package=nope&version=1.0.0' })).statusCode, 404);
  assert.equal((await app.inject({ url: '/api/packages?page=0' })).statusCode, 400);
});

test('anyone can run an example, but only one in ten minutes for everyone together', async () => {
  const { app, store } = await setup();
  const post = (name: string) =>
    app.inject({ method: 'POST', url: '/api/presets/run', headers: ORIGIN, payload: { package: name } });
  assert.equal((await post('left-pad')).statusCode, 404, 'only examples');
  assert.equal((await post('chalk')).json().kind, 'created');
  const second = await post('esbuild');
  assert.equal(second.statusCode, 429);
  assert.ok(second.json().retryAt > Date.now());
  assert.ok((await app.inject({ url: '/api/presets' })).json().nextRunAt > Date.now());
  assert.equal(store.runningOrQueued(), 1);
});

test('admin pages are only for the verified admin address, checked every time', async () => {
  const { app, signIn, store, repaired } = await setup();
  const failed = saved(store, 'x', 'green');
  const urls: ['GET' | 'POST', string][] = [
    ['GET', '/api/admin'],
    ['POST', `/api/admin/scans/${failed}/retry`],
    ['POST', '/api/admin/sprites/taste-test-1/reset'],
  ];
  for (const user of [null, 'user_1', 'user_fake_admin']) {
    const jar = user ? (await signIn(user)).session : {};
    for (const [method, url] of urls) {
      assert.equal(
        (await app.inject({ method, url, cookies: jar, headers: ORIGIN })).statusCode,
        404,
        `${user} ${url}`,
      );
    }
  }
  assert.deepEqual(repaired, []);
  const { session } = await signIn('user_admin');
  const page = await app.inject({ url: '/api/admin', cookies: session });
  assert.equal(page.json().sprites[0].name, 'taste-test-1');
  const reset = await app.inject({
    method: 'POST',
    url: urls[2]?.[1] ?? '',
    cookies: session,
    headers: ORIGIN,
  });
  assert.deepEqual([reset.statusCode, repaired], [200, ['taste-test-1']]);
  const retry = await app.inject({
    method: 'POST',
    url: urls[1]?.[1] ?? '',
    cookies: session,
    headers: ORIGIN,
  });
  assert.equal(retry.statusCode, 409, 'a finished scan is not repeated');
});

test('the live view starts with the saved state, follows changes and closes at the end', async () => {
  const { app, store, live } = await setup();
  store.requestScan({
    package: 'x',
    version: '1.0.0',
    description: null,
    publishedAt: null,
    installScripts: [],
    demo: false,
    trigger: 'user',
    userId: null,
    fresh: true,
    dailyLimit: null,
  });
  const id = store.claimNext()?.scan.id ?? '';
  await app.listen({ port: 0, host: '127.0.0.1' });
  const address = app.server.address();
  const port = typeof address === 'object' ? address?.port : 0;
  const response = await fetch(`http://127.0.0.1:${port}/api/scans/${id}/live`);
  assert.match(response.headers.get('content-type') ?? '', /event-stream/);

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

  const again = await (await fetch(`http://127.0.0.1:${port}/api/scans/${id}/live`)).text();
  assert.match(again, /"status":"failed"[\s\S]*event: end/, 'a finished scan answers and closes at once');
  await app.close();
});

test('a visitor cannot dodge the rate limit by claiming other addresses', async () => {
  const { app } = await setup();
  const ask = (i: number, real = '203.0.113.7') =>
    app.inject({ url: '/api/lookup?package=x', headers: { 'x-forwarded-for': `10.0.0.${i}, ${real}` } });
  const answers = [];
  for (let i = 0; i < 31; i++) answers.push((await ask(i)).statusCode);
  assert.deepEqual([answers.at(0), answers.at(29), answers.at(30)], [200, 200, 429]);
  assert.equal((await ask(1, '203.0.113.8')).statusCode, 200, 'someone else is not affected');
});

test('errors never repeat internal details, and pages carry protective headers', async () => {
  const { app } = await setup();
  const missing = await app.inject({ url: '/api/nope' });
  assert.deepEqual([missing.statusCode, missing.json()], [404, { error: 'Not found.' }]);
  assert.match(String(missing.headers['content-security-policy']), /default-src 'self'/);
  assert.equal((await app.inject({ url: '/api/health' })).statusCode, 200);
});

test('in development a token stands in for login, and production ignores it', async () => {
  const dev = { NODE_ENV: 'development', WORKOS_API_KEY: '', DEV_ACCESS_TOKEN: 'a-long-development-token' };
  const { app } = await setup({ env: dev });
  const ask = (value: string) =>
    app.inject({
      method: 'POST',
      url: '/api/scans',
      headers: { authorization: `Bearer ${value}` },
      payload: { package: 'x' },
    });
  assert.equal((await ask('a-long-development-token')).statusCode, 200);
  assert.equal((await ask('wrong')).statusCode, 401);
  assert.equal((await app.inject({ url: '/auth/login' })).statusCode, 503);

  const production = await setup({ env: { DEV_ACCESS_TOKEN: 'a-long-development-token' } });
  const refused = await production.app.inject({
    url: '/api/dashboard',
    headers: { authorization: 'Bearer a-long-development-token' },
  });
  assert.equal(refused.statusCode, 401);
});
