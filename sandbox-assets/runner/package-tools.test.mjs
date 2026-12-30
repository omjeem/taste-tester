import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ITSELF, listFunctions, watchCalls } from './package-tools.mjs';

function watched(value) {
  const called = new Set();
  return { pkg: watchCalls(value, listFunctions(value), called), called };
}

test('lists functions but not constants or private members', () => {
  const main = Object.assign((a) => a * 2, { extra: () => 1, _hidden: () => 1, N: 5 });
  assert.deepEqual(listFunctions(main), [ITSELF, 'extra']);
  assert.deepEqual(listFunctions({ a() {}, b: 1 }), ['a']);
  for (const nothing of [null, undefined, 5, 'text', {}]) assert.deepEqual(listFunctions(nothing), []);
});

test('a getter that throws does not stop the list', () => {
  const value = { ok() {} };
  Object.defineProperty(value, 'removed', { enumerable: true, get: () => assert.fail('removed') });
  assert.deepEqual(listFunctions(value), ['ok']);
});

test('calling the package behaves the same and is counted', () => {
  const { pkg, called } = watched(Object.assign((a) => a * 2, { extra: (x) => x, N: 5 }));
  assert.equal(pkg(4), 8);
  assert.equal(pkg.N, 5);
  assert.deepEqual([...called], [ITSELF]);
  assert.equal(pkg.extra('x'), 'x');
  assert.deepEqual([...called], [ITSELF, 'extra']);
});

test('classes, "this" and object keys keep working', () => {
  class Person {
    #name;
    constructor(name) {
      this.#name = name;
    }
    hi() {
      return `hi ${this.#name}`;
    }
  }
  const value = {
    Person,
    self() {
      return this === value;
    },
  };
  const { pkg, called } = watched(value);
  const person = new pkg.Person('x');
  assert.equal(person.hi(), 'hi x');
  assert.ok(person instanceof pkg.Person);
  assert.ok(person instanceof Person);
  assert.equal(pkg.self(), true);
  assert.deepEqual(Object.keys(pkg), ['Person', 'self']);
  assert.deepEqual([...called].sort(), ['Person', 'self']);
  class Child extends pkg.Person {}
  assert.equal(new Child('y').hi(), 'hi y');
});

test('using a member of a function counts as using it, looking at it does not', () => {
  const log = Object.assign(() => 'plain', { info: () => 'info', level: 1 });
  const { pkg, called } = watched({ log, other() {} });
  assert.equal(pkg.log.level, 1);
  assert.equal('info' in pkg.log, true);
  assert.equal(String(pkg.log).length > 0, true);
  assert.deepEqual([...called], []);
  assert.equal(pkg.log.info(), 'info');
  assert.deepEqual([...called], ['log']);
});

test('frozen packages work, and unknown functions fail as usual', () => {
  const { pkg, called } = watched(Object.freeze({ f: () => 'ok' }));
  assert.equal(pkg.f(), 'ok');
  assert.throws(() => pkg.nope(), TypeError);
  assert.deepEqual([...called], ['f']);
});
