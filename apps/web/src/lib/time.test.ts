import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ago, seconds, until } from './time.ts';

const NOW = Date.UTC(2027, 0, 5, 12);

test('says how long ago something was', () => {
  const at = (ms: number) => ago(NOW - ms, NOW);
  assert.deepEqual(
    [at(5_000), at(60_000), at(59 * 60_000), at(3_600_000), at(86_400_000 * 3)],
    ['just now', '1 minute ago', '59 minutes ago', '1 hour ago', '3 days ago'],
  );
  assert.match(at(86_400_000 * 40), /^on 26 November 2026$/);
});

test('says when something can be tried again', () => {
  assert.equal(until(NOW + 30_000, NOW), 'in less than a minute');
  assert.equal(until(NOW + 9.2 * 60_000, NOW), 'in 10 minutes');
  assert.equal(until(NOW + 23.5 * 3_600_000, NOW), 'in 24 hours');
});

test('shows short times with one decimal', () => {
  assert.deepEqual([seconds(300), seconds(1900), seconds(25_400)], ['under 1 s', '1.9 s', '25 s']);
});
