'use strict';
// Loaded into every Node.js process with NODE_OPTIONS=--require.
//
// Records the NAME of each environment variable that code asks for, even one that is not set, and which
// file asked. It never records a value. The process being tested writes this log itself and could tamper
// with it, so it counts as weaker evidence than the system call trace.
(() => {
  const base = process.env.TASTE_LOG;
  if (!base) return;
  const { appendFileSync } = require('node:fs');
  const real = process.env;
  const log = `${base}.env.jsonl`;
  const npm = /\/lib\/node_modules\/npm\//;
  const seen = new Set();
  const prepare = (_error, frames) => frames;

  /** The first real file on the stack outside this one. Null for reads by Node.js itself or by npm. */
  function whoAsked() {
    const { stackTraceLimit, prepareStackTrace } = Error;
    let frames;
    try {
      Error.stackTraceLimit = 15;
      Error.prepareStackTrace = prepare;
      frames = new Error().stack;
    } finally {
      Error.stackTraceLimit = stackTraceLimit;
      Error.prepareStackTrace = prepareStackTrace;
    }
    if (!Array.isArray(frames)) return null;
    for (const frame of frames) {
      const file = frame.getFileName();
      if (!file || file === __filename) continue; // built-in functions such as JSON.stringify have no file
      if (file.startsWith('node:') || npm.test(file)) return null;
      return `${file.replace(/^file:\/\//, '')}:${frame.getLineNumber()}:${frame.getColumnNumber()}`;
    }
    return null;
  }

  function note(op, name) {
    try {
      if (seen.size > 5000) return;
      const by = whoAsked();
      if (!by) return;
      const key = `${op} ${name} ${by}`;
      if (seen.has(key)) return;
      seen.add(key);
      appendFileSync(log, `${JSON.stringify({ op, name, by })}\n`);
    } catch {
      // Recording must never break the program being tested.
    }
  }

  const watched = new Proxy(real, {
    get(target, name) {
      if (typeof name === 'string') note('read', name);
      return target[name];
    },
    has(target, name) {
      if (typeof name === 'string') note('read', name);
      return name in target;
    },
    // Without this, changing a variable that already exists fails, because Node.js guards process.env.
    set(target, name, value) {
      target[name] = value;
      return true;
    },
    ownKeys(target) {
      note('list', '*');
      return Reflect.ownKeys(target);
    },
  });
  Object.defineProperty(process, 'env', {
    value: watched,
    enumerable: true,
    configurable: true,
    writable: true,
  });
  require('node:module').syncBuiltinESMExports();
})();
