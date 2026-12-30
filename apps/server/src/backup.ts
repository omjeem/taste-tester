// npm run backup               saves a copy of the database that this computer uses
// npm run backup -- fly-main   saves a copy of the one on a Sprite, reached with "ssh fly-main"
import { spawn } from 'node:child_process';
import {
  chmodSync,
  createReadStream,
  createWriteStream,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import { loadConfig } from '@taste/config';

/** How the other side is asked for its copy. The code lives in ~/taste there. */
const REMOTE_COMMAND = 'cd ~/taste && npm run -s backup -- --send';

const { databasePath } = loadConfig();
const wanted = process.argv[2];
if (wanted === '--send') await send();
else await save(wanted);

/** Writes a complete copy, also while the app is running and writing. */
function copyTo(file: string): void {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  database.prepare('VACUUM INTO ?').run(file);
  database.close();
}

async function send(): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'taste-backup-'));
  try {
    copyTo(join(folder, 'copy.db'));
    await pipeline(createReadStream(join(folder, 'copy.db')), process.stdout);
  } finally {
    rmSync(folder, { recursive: true });
  }
}

async function save(host: string | undefined): Promise<void> {
  const folder = join(dirname(databasePath), 'backups');
  const when = new Date().toISOString().slice(0, 19).replaceAll(':', '-');
  const file = join(folder, `taste-${host ?? 'here'}-${when}.db`);
  const unchecked = `${file}.unchecked`;
  mkdirSync(folder, { recursive: true });
  try {
    if (host === undefined) copyTo(unchecked);
    else await receive(host, unchecked);
    chmodSync(unchecked, 0o600);
    const scans = check(unchecked);
    renameSync(unchecked, file);
    console.log(`Saved ${file} with ${scans} tests.`);
  } catch (error) {
    rmSync(unchecked, { force: true });
    console.error(`Nothing was saved. ${(error as Error).message}`);
    process.exitCode = 1;
  }
}

async function receive(host: string, file: string): Promise<void> {
  if (!/^[\w.@-]+$/.test(host) || host.startsWith('-'))
    throw new Error('That is not the name of a computer.');
  const ssh = spawn('ssh', ['-T', host, REMOTE_COMMAND], { stdio: ['ignore', 'pipe', 'inherit'] });
  const ended = new Promise<number | null>((resolve, reject) => ssh.on('error', reject).on('close', resolve));
  await pipeline(ssh.stdout, createWriteStream(file));
  const code = await ended;
  if (code !== 0) throw new Error(`ssh ended with error ${code}.`);
}

/** A copy that cannot be read is worse than none, so look before believing it. */
function check(file: string): number {
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    const { integrity_check: result } = database.prepare('PRAGMA integrity_check').get() ?? {};
    if (result !== 'ok') throw new Error('The copy is damaged.');
    return Number(database.prepare('SELECT count(*) AS n FROM scans').get()?.n);
  } finally {
    database.close();
  }
}
