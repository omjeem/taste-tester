import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DEFAULT_SERVER = 'https://taste-main-caqfb.sprites.app';
const COOKIE = 'taste_visitor';

/** A problem that is explained to the person at the terminal, without a stack trace. */
export class Problem extends Error {
  /** When it is worth trying again, if the server said so. */
  readonly retryAt: number | null;

  constructor(message: string, retryAt: number | null = null) {
    super(message);
    this.retryAt = retryAt;
  }
}

/**
 * ~/.taste/config.json. It remembers the cookie of each server: a random number that only serves to count new
 * tests. Without it, every run would look like a new visitor.
 */
export class Settings {
  readonly server: string;
  readonly #folder: string;
  readonly #file: string;
  readonly #visitors: Record<string, string>;

  constructor(home: string, server: string | undefined) {
    this.server = server ? checkServer(server) : DEFAULT_SERVER;
    this.#folder = join(home, '.taste');
    this.#file = join(this.#folder, 'config.json');
    this.#visitors = this.#read();
  }

  /** What to send along, or null before the first answer from this server. */
  get cookie(): string | null {
    const visitor = this.#visitors[this.server];
    return visitor ? `${COOKIE}=${visitor}` : null;
  }

  /** Keeps the cookie that the server sent, if it sent one. */
  keep(answer: Response): void {
    const sent = answer.headers.getSetCookie().join('\n');
    const visitor = new RegExp(`^${COOKIE}=([\\w-]{22})(;|$)`, 'm').exec(sent)?.[1];
    if (!visitor || visitor === this.#visitors[this.server]) return;
    this.#visitors[this.server] = visitor;
    try {
      mkdirSync(this.#folder, { recursive: true, mode: 0o700 });
      // Written next to the real file and then moved, so it is never half-written or readable by others.
      const next = `${this.#file}.${process.pid}.tmp`;
      writeFileSync(next, `${JSON.stringify({ visitors: this.#visitors }, null, 2)}\n`, { mode: 0o600 });
      chmodSync(next, 0o600);
      renameSync(next, this.#file);
    } catch {
      // A home folder that cannot be written to is no reason to stop.
    }
  }

  #read(): Record<string, string> {
    try {
      const { visitors } = JSON.parse(readFileSync(this.#file, 'utf8')) as { visitors?: unknown };
      const known = Object.entries(typeof visitors === 'object' && visitors ? visitors : {});
      return Object.fromEntries(
        known.filter((pair): pair is [string, string] => /^[\w-]{22}$/.test(String(pair[1]))),
      );
    } catch {
      return {};
    }
  }
}

export function checkServer(text: string): string {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Problem('That is not a server address. Example: https://example.com');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Problem('The server address must start with https://');
  }
  return url.origin;
}
