import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { KeepAwake } from './worker.ts';

const COMMAND = '/.sprite/bin/sprite-env';
const RENEW_EVERY_MS = 8 * 60 * 1000;

/**
 * On a Sprite, background work does not count as activity, so the machine would fall asleep during a scan.
 * On any other computer this does nothing.
 */
export function createKeepAwake(): KeepAwake {
  if (!existsSync(COMMAND)) return { hold() {}, release() {} };
  let timer: NodeJS.Timeout | null = null;
  const run = (...args: string[]) => {
    execFile(COMMAND, ['keep-awake', ...args], { timeout: 10_000 }, (error) => {
      if (error) console.error('sprite-env keep-awake failed. A long scan may be interrupted.');
    });
  };
  const hold = () => run('--for', '10m');
  return {
    hold() {
      if (timer) return;
      hold();
      timer = setInterval(hold, RENEW_EVERY_MS);
    },
    release() {
      if (!timer) return;
      clearInterval(timer);
      timer = null;
      run('--release');
    },
  };
}
