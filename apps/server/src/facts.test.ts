import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Store } from '@taste/db';
import { createFacts } from './facts.ts';
import { DEMO_NAME, type PackageInfo, type Registry, RegistryError } from './registry.ts';

const DAY = 24 * 60 * 60 * 1000;
const FIRST = Date.UTC(2012, 11, 5);

function setup() {
  const store = new Store(':memory:', 1);
  const npm = { down: false, gone: false, week: 100, asked: 0 };
  const answer = async <T>(value: T): Promise<T> => {
    npm.asked++;
    if (npm.gone) throw new RegistryError('not_found', 'x');
    if (npm.down) throw new RegistryError('unavailable', 'x');
    return value;
  };
  const registry: Registry = {
    find: () => answer({ firstPublishedAt: FIRST } as PackageInfo),
    downloads: () => answer(npm.week),
  };
  let now = 100 * DAY;
  const about = createFacts(store, registry, () => now);
  const later = (ms: number) => {
    now += ms;
  };
  return { npm, about, later };
}

test('asks npm once a day at most', async () => {
  const { npm, about, later } = setup();
  assert.deepEqual(await about('x'), { weeklyDownloads: 100, firstPublishedAt: FIRST });
  npm.week = 200;
  later(DAY - 1);
  assert.equal((await about('x')).weeklyDownloads, 100);
  assert.equal(npm.asked, 2, 'the downloads, and the date of the first version');
  later(1);
  assert.equal((await about('x')).weeklyDownloads, 200);
  assert.equal(npm.asked, 3, 'the date never changes, so it is not asked again');
});

test('keeps the last answer while npm is down, and tries again', async () => {
  const { npm, about, later } = setup();
  npm.down = true;
  assert.deepEqual(await about('x'), { weeklyDownloads: null, firstPublishedAt: null });
  npm.down = false;
  assert.equal((await about('x')).weeklyDownloads, 100, 'a failure is not remembered');
  later(DAY);
  npm.down = true;
  assert.deepEqual(await about('x'), { weeklyDownloads: 100, firstPublishedAt: FIRST });
});

test('a package that npm removed is not asked about again and again', async () => {
  const { npm, about } = setup();
  npm.gone = true;
  assert.deepEqual(await about('x'), { weeklyDownloads: null, firstPublishedAt: null });
  await about('x');
  assert.equal(npm.asked, 2);
});

test('the demo package is ours, so npm knows nothing about it', async () => {
  const { npm, about } = setup();
  assert.deepEqual(await about(DEMO_NAME), { weeklyDownloads: null, firstPublishedAt: null });
  assert.equal(npm.asked, 0);
});
