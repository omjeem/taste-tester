import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const hook = fileURLToPath(new URL('env-hook.cjs', import.meta.url));

/** Runs a small program with the hook loaded and returns what it printed and what was recorded. */
function run(code, file = 'pkg/index.cjs') {
  const dir = mkdtempSync(join(tmpdir(), 'taste-hook-'));
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), code);
  writeFileSync(join(dir, 'log.env.jsonl'), '');
  const printed = execFileSync(process.execPath, [join(dir, file)], {
    env: { SAMPLE: 'hidden-value', TASTE_LOG: join(dir, 'log'), NODE_OPTIONS: `--require ${hook}` },
  }).toString();
  const log = readFileSync(join(dir, 'log.env.jsonl'), 'utf8');
  return {
    printed,
    log,
    names: log
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line)),
  };
}

test('records names, even unset ones, with the file and line, but never a value', () => {
  const { log, names } = run(`process.env.NOT_SET;\n'CI' in process.env; process.env.SAMPLE`);
  assert.deepEqual(
    names.map((n) => n.name),
    ['NOT_SET', 'CI', 'SAMPLE'],
  );
  assert.match(names[0].by, /pkg\/index\.cjs:1:\d+$/);
  assert.equal(log.includes('hidden-value'), false);
});

test('marks a program that copies every variable at once', () => {
  assert.ok(run('({ ...process.env })').names.some((n) => n.op === 'list' && n.name === '*'));
  assert.ok(run('JSON.stringify(process.env)').names.some((n) => n.op === 'list'));
});

test('ignores reads by npm and by Node.js itself', () => {
  assert.deepEqual(run('process.env.X', 'lib/node_modules/npm/lib/npm.cjs').names, []);
  assert.deepEqual(run(`require('child_process').execFileSync('/usr/bin/true')`).names, []);
});

test('process.env still behaves as usual', () => {
  const { printed } = run(`
    process.env.SAMPLE = 'changed'; process.env.NEW = 1; const seen = [process.env.SAMPLE, process.env.NEW];
    delete process.env.SAMPLE; Object.assign(process.env, { NEW: 'again' });
    console.log(JSON.stringify([...seen, 'SAMPLE' in process.env, process.env.NEW, Object.keys(process.env).includes('NEW'),
      require('child_process').execFileSync('/usr/bin/env').toString().includes('NEW=again')]));`);
  assert.deepEqual(JSON.parse(printed), ['changed', '1', false, 'again', true, true]);
});

test('works for ES modules', () => {
  const { names } = run(`import { env } from 'node:process'; env.FROM_ESM;`, 'index.mjs');
  assert.deepEqual(
    names.map((n) => n.name),
    ['FROM_ESM'],
  );
});
