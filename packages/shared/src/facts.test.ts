import assert from 'node:assert/strict';
import { test } from 'node:test';
import { factsText } from './facts.ts';

const NOW = Date.UTC(2026, 11, 31, 12);
const DAY = 24 * 60 * 60 * 1000;
const say = (weeklyDownloads: number | null, firstPublishedAt: number | null) =>
  factsText({ weeklyDownloads, firstPublishedAt }, NOW).map(({ text, rare }) =>
    rare ? `${text} (!)` : text,
  );

test('tells a well-known package from a new copy with a familiar name', () => {
  assert.deepEqual(say(7_750_000, Date.UTC(2012, 11, 5)), [
    '7.8 million downloads a week',
    'on npm since December 2012',
  ]);
  assert.deepEqual(say(12, NOW - 3 * DAY), ['only 12 downloads a week (!)', 'only 3 days on npm (!)']);
});

test('rounds without pretending to be exact', () => {
  assert.deepEqual(
    [140_060_000, 1_000_000, 999_600, 640_123, 9_876, 1_000, 999, 1, 0].map((n) => say(n, null)[0]),
    [
      '140.1 million downloads a week',
      '1 million downloads a week',
      '1 million downloads a week',
      '640,000 downloads a week',
      '9,876 downloads a week',
      '1,000 downloads a week',
      'only 999 downloads a week (!)',
      'only 1 download a week (!)',
      'only 0 downloads a week (!)',
    ],
  );
});

test('says nothing about what is not known', () => {
  assert.deepEqual(say(null, null), []);
  assert.deepEqual(say(null, NOW - DAY / 2), ['new on npm today (!)']);
  assert.deepEqual(say(null, NOW - DAY), ['only 1 day on npm (!)']);
  assert.deepEqual(say(null, NOW - 90 * DAY), ['on npm since October 2026']);
});
