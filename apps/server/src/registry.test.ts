import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cached, createRegistry, DEMO_NAME, RegistryError } from './registry.ts';

const document = {
  'dist-tags': { latest: '2.1.0', next: '3.0.0-rc.1' },
  time: { '2.1.0': '2026-01-02T03:04:05.000Z' },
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
  return { find: (name: string, wanted: string) => createRegistry(fetcher).find({ name, wanted }), asked };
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
  const once = cached({ find: ({ name, wanted }) => good.find(name, wanted) });
  await Promise.all([
    once.find({ name: 'thing', wanted: 'latest' }),
    once.find({ name: 'thing', wanted: 'latest' }),
  ]);
  await once.find({ name: 'thing', wanted: 'next' });
  assert.equal(good.asked.length, 2);

  const bad = registry({}, 500);
  const failing = cached({ find: ({ name, wanted }) => bad.find(name, wanted) });
  for (let i = 0; i < 2; i++) await assert.rejects(failing.find({ name: 'thing', wanted: 'latest' }));
  assert.equal(bad.asked.length, 2);
});
