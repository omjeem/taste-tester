import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cached, createRegistry, DEMO_NAME, RegistryError } from './registry.ts';

const document = {
  'dist-tags': { latest: '2.1.0', next: '3.0.0-rc.1' },
  time: { created: '2012-12-05T00:00:00.000Z', '2.1.0': '2026-01-02T03:04:05.000Z' },
  readme: '# Thing',
  versions: {
    '1.0.0': { version: '1.0.0', scripts: { postinstall: 'node x.js', test: 'y' }, bin: 'cli.js' },
    '2.0.0': { version: '2.0.0' },
    '2.1.0': { version: '2.1.0', description: 'A thing', bin: { thing: 'a.js', other: 'b.js' } },
    '2.9.0': { version: '2.9.0', gypfile: true },
    '3.0.0-rc.1': { version: '3.0.0-rc.1' },
  },
};
function registry(body: unknown = document, status = 200) {
  const asked: string[] = [];
  const fetcher = (async (url: string | URL | Request) => {
    asked.push(String(url));
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  }) as typeof fetch;
  const { find, downloads } = createRegistry(fetcher);
  return { find: (name: string, wanted: string) => find({ name, wanted }), downloads, asked };
}

test('finds the exact version behind a tag, a range or a version', async () => {
  const { find } = registry();
  for (const [wanted, version] of [
    ['latest', '2.1.0'],
    ['next', '3.0.0-rc.1'],
    ['1.0.0', '1.0.0'],
    ['^2.0.0', '2.1.0'], // not 2.9.0: like npm, "latest" wins when it fits
    ['~2.0.0', '2.0.0'],
    ['>=2.5.0', '2.9.0'],
  ] as const) {
    assert.equal((await find('thing', wanted)).version, version, wanted);
  }
});

test('collects what the scan needs to know', async () => {
  const { find, asked } = registry();
  const latest = await find('@scope/thing', 'latest');
  assert.deepEqual(asked, ['https://registry.npmjs.org/@scope%2Fthing']);
  assert.deepEqual(
    [
      latest.description,
      latest.readme,
      latest.publishedAt,
      latest.commands,
      latest.installScripts,
      latest.demo,
    ],
    ['A thing', '# Thing', Date.UTC(2026, 0, 2, 3, 4, 5), ['thing', 'other'], [], false],
  );
  assert.equal(latest.firstPublishedAt, Date.UTC(2012, 11, 5));
  const old = await find('@scope/thing', '1.0.0');
  assert.deepEqual([old.installScripts, old.commands, old.publishedAt], [['node x.js'], ['thing'], null]);
  assert.deepEqual((await find('thing', '2.9.0')).installScripts, ['node-gyp rebuild']);
});

test('says clearly when something does not exist or npm is down', async () => {
  const fails = async (body: unknown, status: number, wanted: string, code: string) =>
    assert.rejects(
      registry(body, status).find('thing', wanted),
      (e) => e instanceof RegistryError && e.code === code,
    );
  await fails({}, 404, 'latest', 'not_found');
  await fails(document, 200, '9.9.9', 'not_found');
  await fails(document, 200, 'constructor', 'not_found');
  await fails({}, 500, 'latest', 'unavailable');
  await fails('not json', 200, 'latest', 'unavailable');
});

test('serves the demo package from this repository, never from npm', async () => {
  const { find, asked } = registry();
  const demo = await find(DEMO_NAME, 'latest');
  assert.deepEqual([demo.demo, demo.version, demo.installScripts, asked], [true, '1.0.0', [], []]);
});

test('remembers an answer for a moment, but not a failure', async () => {
  const good = registry();
  const once = cached({ ...good, find: ({ name, wanted }) => good.find(name, wanted) });
  await Promise.all([
    once.find({ name: 'thing', wanted: 'latest' }),
    once.find({ name: 'thing', wanted: 'latest' }),
  ]);
  await once.find({ name: 'thing', wanted: 'next' });
  assert.equal(good.asked.length, 2);

  const bad = registry({}, 500);
  const failing = cached({ ...bad, find: ({ name, wanted }) => bad.find(name, wanted) });
  for (let i = 0; i < 2; i++) await assert.rejects(failing.find({ name: 'thing', wanted: 'latest' }));
  assert.equal(bad.asked.length, 2);
});

test('reads the downloads of a week, and refuses an odd answer', async () => {
  const good = registry({ downloads: 7_750_000 });
  assert.equal(await good.downloads('@scope/thing'), 7_750_000);
  assert.deepEqual(good.asked, ['https://api.npmjs.org/downloads/point/last-week/@scope%2Fthing']);
  for (const odd of [{}, { downloads: 'many' }, { downloads: -1 }, { downloads: 1.5 }])
    await assert.rejects(registry(odd).downloads('thing'), RegistryError);
});

test('compares with a version that was already out for a week', async () => {
  const day = (n: number) => new Date(Date.UTC(2021, 9, 22) + n * 86_400_000).toISOString();
  const out: Record<string, string> = {
    '0.7.27': day(-300),
    '0.7.28': day(-195),
    '0.7.29': day(0),
    '0.8.0': day(0),
    '1.0.0': day(0),
    '1.1.0-beta.1': day(20),
    '1.0.1': day(1),
    '1.0.2': day(30),
  };
  const versions = Object.fromEntries(Object.keys(out).map((version) => [version, { version }]));
  const { find } = registry({ versions, 'dist-tags': { latest: '1.0.2' }, time: out });
  const before = async (version: string) => (await find('thing', version)).olderVersion;
  assert.equal(await before('0.7.29'), '0.7.28');
  assert.equal(await before('1.0.0'), '0.7.28', 'the ones from the same day could all be from a thief');
  assert.equal(await before('1.0.2'), '1.0.1', 'test versions are left out');
  assert.equal(await before('0.7.27'), null, 'the first version has nothing to compare with');
  assert.equal((await registry().find('thing', '1.0.0')).olderVersion, null, 'the date is not known');
});
