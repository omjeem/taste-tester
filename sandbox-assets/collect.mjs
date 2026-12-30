// Usage: node collect.mjs <name>
// Runs as root after a command. Prints everything that was recorded as one line of JSON.
import { execFileSync } from 'node:child_process';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const name = process.argv[2];
if (!/^[a-z0-9-]{1,40}$/.test(name ?? '')) throw new Error('bad name');
const MB = 1024 * 1024;

/** Reads a plain file. The tester can write some of these, so links are never followed. */
function read(path, limit) {
  let file;
  try {
    file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = fstatSync(file);
    if (!info.isFile()) return null;
    if (info.size > limit) return 'too large';
    return readFileSync(file);
  } catch {
    return null;
  } finally {
    if (file !== undefined) closeSync(file);
  }
}
const packed = (data) => (Buffer.isBuffer(data) ? gzipSync(data).toString('base64') : null);

const trace = read(`/var/log/taste-trace/${name}.strace`, 300 * MB);
const small = packed(trace);
console.log(
  JSON.stringify({
    marker: JSON.parse(read('/etc/taste/bait.json', MB)).marker,
    ended: read(`/var/log/taste-trace/${name}.result`, 1024)?.toString().trim() ?? null,
    trace: small && small.length < 8 * MB ? small : null,
    traceTooLarge: trace === 'too large' || (small?.length ?? 0) >= 8 * MB,
    env: packed(read(`/var/log/taste-hook/${name}.env.jsonl`, 5 * MB)),
    output: read(`/var/log/taste-hook/${name}.output.json`, 256 * 1024)?.toString() ?? null,
    baitCopies: execFileSync('/usr/local/sbin/taste-find-bait').toString().split('\n').filter(Boolean),
  }),
);
