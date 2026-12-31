import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Store } from '@taste/db';
import { borrow, lend, type Remote } from './loans.ts';

const NAME = 'taste-test-2';
const now = async () => {};

function owner() {
  const store = new Store(':memory:', 1);
  store.setCleanCheckpoint(NAME, 'clean-1');
  return store;
}

test('a Sprite is lent as soon as no test runs on it, and nobody uses it until it is back', async () => {
  const store = owner();
  const details = { version: '1.0.0', description: null, publishedAt: null, installScripts: [], demo: false };
  const ask = (name: string) => store.requestScan({ ...details, package: name, fresh: false, by: null });
  ask('a');
  assert.ok(store.claimNext());

  let waited = 0;
  const sleep = async () => {
    if (++waited === 3) store.setSprite(NAME, 'free'); // The test is over.
  };
  assert.equal(await lend(store, NAME, undefined, sleep), 'clean-1');
  assert.ok(waited >= 3, 'it waited for the test');
  ask('b');
  assert.equal(store.claimNext(), null, 'it belongs to somebody else now');
  assert.equal(await lend(store, NAME, undefined, now), 'clean-1', 'asking twice is fine');

  assert.equal(store.takeBack(NAME), true);
  assert.equal(store.takeBack(NAME), false);
  assert.equal(store.claimNext()?.scan.package, 'b');
});

test('gives up when the other computer goes away, or when there is nothing to lend', async () => {
  const store = owner();
  store.setSprite(NAME, 'busy');
  let asked = 0;
  const gone = () => {
    if (++asked === 3) throw new Error('nobody is there');
  };
  await assert.rejects(lend(store, NAME, gone, now), /nobody is there/);
  assert.equal(store.isLent(NAME), false);
  await assert.rejects(lend(store, NAME, undefined, now), /did not become free/);
  await assert.rejects(lend(store, 'taste-test-9', undefined, now), /never prepared/);
});

test('borrows through ssh, and gives back what it got', async () => {
  const sent: string[] = [];
  const remote: Remote = async (host, command) => {
    sent.push(`${host}: ${command}`);
    return command.includes(':lend') ? 'waiting\nwaiting\nclean-abc-1\n' : '';
  };
  const loan = await borrow('fly-main', [NAME], undefined, remote);
  assert.deepEqual([...loan.checkpoints], [[NAME, 'clean-abc-1']]);
  await loan.giveBack();
  await loan.giveBack();
  assert.deepEqual(sent, [
    `fly-main: cd ~/taste && npm run -s sandbox:lend -- ${NAME}`,
    `fly-main: cd ~/taste && npm run -s sandbox:return -- ${NAME}`,
  ]);
});

test('borrows all of them or none', async () => {
  const sent: string[] = [];
  const remote: Remote = async (_host, command) => {
    sent.push(command.split('sandbox:')[1] ?? '');
    if (command.endsWith('taste-test-3')) return 'Something went wrong; rm -rf /';
    return 'clean-1\n';
  };
  await assert.rejects(borrow('x', [NAME, 'taste-test-3'], undefined, remote), /makes no sense/);
  assert.deepEqual(sent, [`lend -- ${NAME}`, 'lend -- taste-test-3', `return -- ${NAME}`]);
});

test('stopping in the middle of borrowing leaves nothing behind', async () => {
  const leaving = new AbortController();
  const sent: string[] = [];
  const remote: Remote = async (_host, command, signal) => {
    sent.push(command.split('sandbox:')[1] ?? '');
    if (!command.includes(':lend')) return '';
    leaving.abort(); // Ctrl+C, just when the other side has said yes.
    assert.equal(signal?.aborted, true);
    throw new Error('aborted');
  };
  await assert.rejects(borrow('x', [NAME], leaving.signal, remote), /aborted/);
  assert.deepEqual(sent, [`lend -- ${NAME}`, `return -- ${NAME}`]);
});
