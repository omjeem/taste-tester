import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import process from 'node:process';
import { createInterface } from 'node:readline/promises';
import { run } from './run.ts';

declare const TASTE_VERSION: string | undefined;

// Someone has to be there to read the question and to type the answer.
const interactive = process.stdin.isTTY === true && process.stderr.isTTY === true && !process.env.CI;
const windows = process.platform === 'win32';
let statusShown = false;

process.exitCode = await run({
  argv: process.argv.slice(2),
  home: homedir(),
  version: typeof TASTE_VERSION === 'string' ? TASTE_VERSION : 'dev',
  style: { color: process.stdout.isTTY === true && !process.env.NO_COLOR },
  fetch,
  now: Date.now,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  out: (line) => void process.stdout.write(`${line}\n`),
  err: (line) => void process.stderr.write(`${line}\n`),
  status(line) {
    if (!process.stderr.isTTY || (!line && !statusShown)) return;
    process.stderr.write(line ? `\r\u001b[K${line} ...` : '\r\u001b[K');
    statusShown = line !== null;
  },
  confirm: interactive
    ? async (question) => {
        const ask = createInterface({ input: process.stdin, output: process.stderr });
        try {
          return /^y(es)?$/i.test((await ask.question(`${question} [y/N] `)).trim());
        } catch {
          return false; // Ctrl+C or Ctrl+D is a no.
        } finally {
          ask.close();
        }
      }
    : null,
  npm: (args, json) =>
    new Promise((resolve) => {
      // With --json only our own line goes to the output, so npm's text goes where errors go.
      const child = spawn(windows ? 'npm.cmd' : 'npm', args, {
        stdio: ['inherit', json ? 2 : 'inherit', 'inherit'],
        shell: windows,
      });
      child.on('error', () => resolve(127));
      child.on('close', (code) => resolve(code ?? 1));
    }),
  openPage(url) {
    if (!interactive) return;
    const [command, ...args] =
      process.platform === 'darwin' ? ['open', url] : windows ? ['explorer', url] : ['xdg-open', url];
    spawn(command ?? 'open', args, { stdio: 'ignore', detached: true })
      .on('error', () => {})
      .unref();
  },
});
