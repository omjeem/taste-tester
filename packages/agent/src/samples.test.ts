import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { sampleScript } from './samples.ts';

/** Runs the generated script against a package written here. */
async function sample(pkg: unknown, names: string[]): Promise<void> {
  const file = join(mkdtempSync(join(tmpdir(), 'taste-samples-')), 'usage.mjs');
  writeFileSync(file, sampleScript(names));
  const { default: use } = (await import(pathToFileURL(file).href)) as {
    default: (pkg: unknown) => Promise<void>;
  };
  await use(pkg);
}

test('reaches every function, also when some throw, hang, are classes or try to exit', async () => {
  const seen: string[] = [];
  const pkg = {
    throws: () => {
      seen.push('throws');
      throw new Error('no');
    },
    rejects: async () => {
      seen.push('rejects');
      throw new Error('no');
    },
    hangs: () => new Promise(() => void seen.push('hangs')),
    exits: () => {
      seen.push('exits');
      process.exit(1);
    },
    Thing: class {
      constructor() {
        seen.push('Thing');
      }
    },
    usesThis() {
      if (this === pkg) seen.push('usesThis');
    },
    last: () => void seen.push('last'),
  };
  await sample(pkg, Object.keys(pkg));
  assert.deepEqual([...new Set(seen)], Object.keys(pkg));
});

test('calls a package that is itself a function, and names cannot break out of the script', async () => {
  const seen: unknown[][] = [];
  await sample(
    (...values: unknown[]) => void seen.push(values),
    ['(the package itself)', `'];throw 1;//`, '__proto__'],
  );
  assert.ok(seen.length >= 5);
  assert.deepEqual(seen[1], ['taste-sample']);
});
