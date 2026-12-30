// Loads a package, lists the functions it offers, and notes which of them get called.
// This runs next to the package, so its answers are only used to describe coverage, never for the result.
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const MOST_FUNCTIONS = 400;
export const ITSELF = '(the package itself)';
/** Belongs to root, so a package cannot replace it. It finds packages through the project's node_modules. */
const loader = pathToFileURL('/opt/taste-loader/index.mjs');

export async function loadPackage(name) {
  const { load } = await import(loader.href);
  let loaded;
  try {
    loaded = await load(name);
  } catch (error) {
    if (error?.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw error;
    return { value: createRequire(loader)(name), form: 'require' };
  }
  if ('module.exports' in loaded) return { value: loaded['module.exports'], form: 'require' };
  const named = Object.keys(loaded).filter((key) => key !== 'default');
  if (named.length === 0 && 'default' in loaded) return { value: loaded.default, form: 'default import' };
  return { value: loaded, form: 'namespace import' };
}

const NOT_AN_API = new Set([
  'length',
  'name',
  'prototype',
  'arguments',
  'caller',
  'constructor',
  '__esModule',
]);

export function listFunctions(value) {
  const names = [];
  if (typeof value === 'function') names.push(ITSELF);
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return names;
  for (const key of Object.getOwnPropertyNames(value)) {
    if (names.length >= MOST_FUNCTIONS) break;
    if (NOT_AN_API.has(key) || key.startsWith('_')) continue;
    try {
      if (typeof value[key] === 'function') names.push(key);
    } catch {
      // Some packages throw from getters for features that were removed.
    }
  }
  return names;
}

/** Returns a stand-in for the package that behaves the same but notes every listed function that is called. */
export function watchCalls(value, names, called) {
  const wrapped = new Map();
  const wrap = (fn, name, owner) => {
    const known = wrapped.get(name);
    if (known?.fn === fn) return known.proxy;
    const proxy = standIn(fn, {
      // Some packages export a ready-made object that is also a function, as in pkg.logger.info().
      get: (_target, key) => {
        const member = fn[key];
        if (typeof key === 'string' && typeof member === 'function' && !(key in Function.prototype))
          called.add(name);
        return member;
      },
      apply: (_target, self, args) => {
        called.add(name);
        return Reflect.apply(fn, self === owner() ? value : self, args);
      },
      construct: (_target, args, newTarget) => {
        called.add(name);
        return Reflect.construct(fn, args, newTarget === proxy ? fn : newTarget);
      },
    });
    wrapped.set(name, { fn, proxy });
    return proxy;
  };

  const listed = new Set(names);
  let root;
  const owner = () => root;
  const get = (_target, key) => {
    const member = value[key];
    return typeof key === 'string' && listed.has(key) && typeof member === 'function'
      ? wrap(member, key, owner)
      : member;
  };
  root = standIn(value, {
    get,
    apply: (_target, self, args) => {
      called.add(ITSELF);
      return Reflect.apply(value, self === root ? value : self, args);
    },
    construct: (_target, args, newTarget) => {
      called.add(ITSELF);
      return Reflect.construct(value, args, newTarget === root ? value : newTarget);
    },
  });
  return root;
}

/** A proxy over an empty target, so frozen packages do not break the rules that proxies must follow. */
function standIn(value, traps) {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return value;
  // biome-ignore lint/complexity/useArrowFunction: an arrow function could not be called with `new`.
  const target = typeof value === 'function' ? function () {}.bind(null) : {};
  return new Proxy(target, {
    get: (_target, key) => value[key],
    set: (_target, key, next) => Reflect.set(value, key, next),
    has: (_target, key) => key in value,
    ownKeys: () => Reflect.ownKeys(value).filter((key) => key !== 'prototype'),
    getPrototypeOf: () => Reflect.getPrototypeOf(value),
    getOwnPropertyDescriptor: (_target, key) => {
      const found = Reflect.getOwnPropertyDescriptor(value, key);
      return found && { ...found, configurable: true };
    },
    ...traps,
  });
}

export function report(result) {
  writeFileSync(`${process.env.TASTE_LOG}.output.json`, JSON.stringify(result));
}

/** Gives timers and background work a moment, so that delayed behaviour is recorded too. */
export const settle = () => new Promise((resolve) => setTimeout(resolve, 1500));
