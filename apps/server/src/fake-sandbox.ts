import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { Command, Recording, Sandbox } from '@taste/sandbox';

/** For tests: a sandbox that replays recordings from a real test Sprite and remembers what it was asked. */
export function fakeSandbox(options: {
  /** Picks a recording for a command, or changes one. */
  play: (command: Command) => Recording;
  version?: string;
  failResetAt?: number;
}): { sandbox: Sandbox; log: string[] } {
  const log: string[] = [];
  let resets = 0;
  let installed = '1.0.0';
  const sandbox: Sandbox = {
    prepare: async () => 'clean',
    isCurrent: (checkpoint) => !checkpoint.startsWith('old'),
    reset: async (sprite, checkpoint) => {
      log.push(`reset ${sprite} ${checkpoint}`);
      if (++resets === options.failResetAt) throw new Error('reset failed');
    },
    setNetworkPolicy: async (_sprite, policy) => void log.push(`network ${policy}`),
    run: async (_sprite, command) => {
      log.push(`run ${command.name}`);
      installed = /^[^/].*@(\d[\w.-]*)$/.exec(command.argv.at(-1) ?? '')?.[1] ?? installed;
      return options.play(command);
    },
    readFile: async () => Buffer.from(JSON.stringify({ version: options.version ?? installed })),
    writeFile: async (_sprite, path) => void log.push(`write ${path}`),
    killAll: async () => void log.push('kill'),
    sleep: async () => void log.push('sleep'),
    blockedTraffic: async () => [],
  };
  return { sandbox, log };
}

export function recording(name: string, change: Partial<Recording> = {}): Recording {
  const data = readFileSync(new URL(`../../../fixtures/traces/${name}.json.gz`, import.meta.url));
  const saved = JSON.parse(gunzipSync(data).toString()) as Recording;
  const marker = /AKIA(TB[A-Z2-7]{8})/.exec(saved.trace ?? '')?.[1] ?? 'none';
  return { ...saved, baitMarker: marker, baitSearchComplete: true, ...change };
}
