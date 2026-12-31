// Usage: node collect.mjs <name>
// Runs as root after a command. Prints everything that was recorded as one line of JSON.
import { execFileSync } from 'node:child_process';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { brotliCompressSync, gzipSync, constants as zlib } from 'node:zlib';
import { withoutNpmFiles } from './shorten.mjs';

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

/** The answer has to fit through the Sprites API, and the main Sprite needs enough memory to read it. */
function packedTrace(data) {
  if (!Buffer.isBuffer(data) || data.length > 100 * MB) return null;
  const params = { [zlib.BROTLI_PARAM_QUALITY]: 5, [zlib.BROTLI_PARAM_LGWIN]: 24 };
  const small = brotliCompressSync(data, { params }).toString('base64');
  return small.length < 8 * MB ? small : null;
}

// taste-run stops a program that writes more than 512 MB, and that includes the recorder.
const recorded = read(`/var/log/taste-trace/${name}.strace`, 512 * MB);
// While a package is used, npm is a program like any other. Only an install is npm's own work.
const shorten = Buffer.isBuffer(recorded) && name.startsWith('install-');
console.log(
  JSON.stringify({
    marker: JSON.parse(read('/etc/taste/bait.json', MB)).marker,
    ended: read(`/var/log/taste-trace/${name}.result`, 1024)?.toString().trim() ?? null,
    trace: packedTrace(shorten ? withoutNpmFiles(recorded) : recorded),
    env: packed(read(`/var/log/taste-hook/${name}.env.jsonl`, 5 * MB)),
    output: read(`/var/log/taste-hook/${name}.output.json`, 256 * 1024)?.toString() ?? null,
    baitCopies: execFileSync('/usr/local/sbin/taste-find-bait').toString().split('\n').filter(Boolean),
  }),
);
