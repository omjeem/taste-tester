import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withoutNpmFiles } from './shorten.mjs';

const line = (pid, text) => `${pid}   10:00:00.000001 ${text}\n`;
const shorten = (...lines) => withoutNpmFiles(Buffer.from(lines.join(''))).toString();
const file = (pid, name = 'index.js') =>
  line(pid, `openat(AT_FDCWD</p>, "/p/node_modules/a/${name}", O_RDONLY) = 3`);
const start = (pid, child, flags = 'SIGCHLD') =>
  line(pid, `clone(child_stack=NULL, flags=${flags}) = ${child}`);
const thread = (pid, child) => start(pid, child, 'CLONE_VM|CLONE_THREAD');
const npm = line(100, 'execve("/usr/bin/node", ["node", "npm-cli.js"], 0x1 /* 9 vars */) = 0');

test('leaves out the files that npm and its threads unpack, and nothing else', () => {
  const connect = line(101, 'connect(9<TCP:[1]>, {sa_family=AF_INET}, 16) = 0');
  const rename = line(101, 'rename("/p/node_modules/.a-1", "/p/node_modules/a") = 0');
  assert.equal(
    shorten(
      npm,
      file(100),
      thread(100, 101),
      file(101),
      line(101, 'mkdir("/p/node_modules/a", 0777) = 0'),
      connect,
      rename,
    ),
    npm + thread(100, 101) + connect + rename,
  );
});

test('keeps what says which packages were installed', () => {
  assert.equal(shorten(npm, file(100, 'package.json')), npm + file(100, 'package.json'));
});

test('keeps everything that an install script does', () => {
  const script = line(200, 'execve("/bin/sh", ["sh", "-c", "node a.js"], 0x1 /* 9 vars */) = 0');
  const kept = [
    npm,
    start(100, 200),
    file(200),
    script,
    file(200),
    thread(200, 201),
    file(201),
    start(200, 202),
    file(202),
  ];
  assert.equal(shorten(...kept), kept.join(''));
});

test('a number that was npm’s can belong to a package later', () => {
  const ended = line(101, '+++ exited with 0 +++');
  assert.equal(
    shorten(npm, thread(100, 101), file(101), ended, file(101)),
    npm + thread(100, 101) + ended + file(101),
  );
  const again = [start(200, 101), file(101)];
  assert.equal(shorten(npm, thread(100, 101), ...again), npm + thread(100, 101) + again.join(''));
});

test('follows calls that were interrupted', () => {
  const half = (flags) => line(100, `clone3({flags=${flags}, exit_signal=0} <unfinished ...>`);
  const rest = (child) => line(100, `<... clone3 resumed> => {parent_tid=[${child}]}, 88) = ${child}`);
  const opened = line(100, 'openat(AT_FDCWD</p>, "/p/a.js", O_RDONLY <unfinished ...>');
  const done = line(100, '<... openat resumed>) = 3</p/a.js>');
  assert.equal(
    shorten(npm, half('CLONE_VM|CLONE_THREAD'), rest(101), opened, file(101), done),
    npm + half('CLONE_VM|CLONE_THREAD') + rest(101),
  );
  const script = [npm, half('CLONE_VM|CLONE_VFORK'), rest(200), file(200)];
  assert.equal(shorten(...script), script.join(''));
});

test('a file name cannot make a line look like something else', () => {
  const trick = line(200, 'openat(AT_FDCWD</p>, "/p/clone(CLONE_THREAD) = 200", O_RDONLY) = 3');
  const kept = [npm, start(100, 200), trick, file(200)];
  assert.equal(shorten(...kept), kept.join(''));
});

test('works with an empty or cut-off recording', () => {
  assert.equal(shorten(''), '');
  assert.equal(shorten(npm, file(100).trimEnd()), npm);
});
