import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FLOOD, Guard, networkOf } from './guard.ts';

const NOW = 1_800_000_000_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Sends many requests at the same moment and returns what the last one got. */
const send = (guard: Guard, address: string, times: number, now = NOW) => {
  let last = null;
  for (let i = 0; i < times; i++) last = guard.refuse(address, 1, now);
  return last;
};

test('a busy visitor is told to slow down, and can go on a minute later', () => {
  const guard = new Guard();
  assert.equal(send(guard, 'a', FLOOD.perMinute), null);
  assert.deepEqual(guard.refuse('a', 1, NOW + 1000), { blocked: false, until: NOW + MINUTE });
  assert.equal(guard.refuse('b', 1, NOW), null, 'someone else is not affected');
  assert.equal(guard.refuse('a', 1, NOW + MINUTE), null);
});

test('an address that keeps hammering is blocked, longer the second time', () => {
  const blocks: number[] = [];
  const guard = new Guard((minutes) => blocks.push(minutes));
  assert.deepEqual(send(guard, 'a', FLOOD.blockFrom), { blocked: true, until: NOW + HOUR });
  assert.equal(guard.refuse('a', 1, NOW + HOUR - 1)?.blocked, true, 'also when it is quiet for a while');
  assert.equal(guard.refuse('b', 1, NOW), null);
  assert.equal(guard.refuse('a', 1, NOW + HOUR), null, 'an hour later it gets another chance');

  const later = NOW + 2 * HOUR;
  assert.deepEqual(send(guard, 'a', FLOOD.blockFrom, later), { blocked: true, until: later + 24 * HOUR });
  assert.deepEqual(blocks, [60, 1440], 'reported once for each block');
});

test('requests that make us work count for more', () => {
  const guard = new Guard();
  for (let i = 0; i < FLOOD.perMinute / 10; i++) assert.equal(guard.refuse('a', 10, NOW), null);
  assert.equal(guard.refuse('a', 1, NOW)?.blocked, false);
});

test('one address can only keep a few live views open', () => {
  const guard = new Guard();
  const open = Array.from({ length: FLOOD.liveViews }, () => guard.openLiveView('a', NOW));
  assert.ok(open.every(Boolean));
  assert.equal(guard.openLiveView('a', NOW), null);
  assert.ok(guard.openLiveView('b', NOW));
  open[0]?.();
  assert.ok(guard.openLiveView('a', NOW), 'there is room again after one was closed');
});

test('a flood from very many addresses cannot fill the memory or make us slow', () => {
  const guard = new Guard();
  send(guard, 'attacker', FLOOD.blockFrom);
  const started = performance.now();
  for (let i = 0; i < FLOOD.mostAddresses * 3; i++) guard.refuse(`x${i}`, 1, NOW + 2 * MINUTE + i);
  assert.ok(guard.size <= FLOOD.mostAddresses + 1);
  assert.ok(performance.now() - started < 3000);
  assert.equal(guard.refuse('attacker', 1, NOW + 3 * MINUTE)?.blocked, true, 'a block is not forgotten');
});

test('tells networks apart, and never blocks a proxy that hides everybody', () => {
  assert.equal(networkOf('203.0.113.7'), '203.0.113.7');
  assert.equal(networkOf('::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(networkOf('2001:DB8:1:2:aaaa::1'), '2001:db8:1:2::/64');
  assert.equal(networkOf('2001:db8:0001:2:bbbb:cccc:dddd:eeee'), '2001:db8:1:2::/64');
  assert.equal(networkOf('2001:db8::1'), '2001:db8:0:0::/64');
  for (const hidden of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '::1', 'fdaa::3', 'fe80::1'])
    assert.equal(networkOf(hidden), null, hidden);
  for (const odd of [undefined, '', 'x', '1.2.3', '1.2.3.4, 5.6.7.8', ['1.2.3.4']])
    assert.equal(networkOf(odd), null, String(odd));
});
