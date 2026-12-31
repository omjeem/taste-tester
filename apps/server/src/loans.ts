import { spawn } from 'node:child_process';
import type { Store } from '@taste/db';

/** Longer than any test takes. */
const LONGEST_WAIT_MS = 7 * 60 * 1000;
const ASK_EVERY_MS = 2000;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * On the server that owns the Sprite: waits until no test runs on it, and then leaves it alone. "stillThere" is called
 * while it waits and throws when the other computer has gone away.
 */
export async function lend(
  store: Store,
  name: string,
  stillThere: () => void = () => {},
  sleep = pause,
): Promise<string> {
  if (!store.sprite(name)?.cleanCheckpointId) throw new Error(`${name} was never prepared here.`);
  for (let waited = 0; waited < LONGEST_WAIT_MS; waited += ASK_EVERY_MS) {
    stillThere();
    const checkpoint = store.lend(name);
    // After a test, a Sprite is sent to sleep. That must be over before somebody else wakes it.
    await sleep(ASK_EVERY_MS);
    if (checkpoint) return checkpoint;
  }
  throw new Error(`${name} did not become free.`);
}

/** Runs a command on another computer and gives back what it printed. */
export type Remote = (host: string, command: string, signal?: AbortSignal) => Promise<string>;

export type Loan = {
  /** The clean checkpoint of each Sprite, which only its owner knows. */
  checkpoints: Map<string, string>;
  giveBack(): Promise<void>;
};

/** On the other computer: gets Sprites for as long as the app runs there. */
export async function borrow(
  host: string,
  names: string[],
  signal?: AbortSignal,
  remote: Remote = overSsh,
): Promise<Loan> {
  const checkpoints = new Map<string, string>();
  const giveBack = async () => {
    for (const name of checkpoints.keys()) await remote(host, ownersCommand('return', name));
    checkpoints.clear();
  };
  try {
    for (const name of names) {
      const answer = await remote(host, ownersCommand('lend', name), signal);
      const checkpoint = answer.trim().split('\n').at(-1) ?? '';
      if (!/^[\w.:-]{1,128}$/.test(checkpoint))
        throw new Error(`${host} gave an answer that makes no sense.`);
      checkpoints.set(name, checkpoint);
    }
  } catch (error) {
    // All or nothing. A Sprite that is not used here should not be missing there.
    await giveBack().catch(() => {});
    throw error;
  }
  return { checkpoints, giveBack };
}

/** The code lives in ~/taste there. The names were checked when the settings were read. */
const ownersCommand = (action: 'lend' | 'return', name: string): string =>
  `cd ~/taste && npm run -s sandbox:${action} -- ${name}`;

const overSsh: Remote = (host, command, signal) =>
  new Promise((resolve, reject) => {
    const options = ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', '-o', 'ServerAliveInterval=10'];
    // In a group of its own, so Ctrl+C stops the app but not the message that gives the Sprite back.
    const ssh = spawn('ssh', [...options, host, command], {
      stdio: ['ignore', 'pipe', 'inherit'],
      detached: true,
      ...(signal && { signal }),
    });
    let printed = '';
    ssh.stdout.on('data', (part) => {
      printed += part;
    });
    ssh.on('error', reject);
    ssh.on('close', (code) => {
      if (code === 0) resolve(printed);
      else reject(new Error(`ssh ${host} ended with error ${code}.`));
    });
  });
