import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DEFAULT_SERVER = 'https://taste-main-caqfb.sprites.app';
const WORKOS = 'https://api.workos.com/user_management';

export type Tokens = { accessToken: string; refreshToken: string };
type Saved = { server?: string; clientId?: string; tokens?: Tokens };
export type Io = { fetch: typeof fetch; sleep: (ms: number) => Promise<void>; now: () => number };

/** A problem that is explained to the person at the terminal, without a stack trace. */
export class Problem extends Error {}

/** ~/.taste/config.json. It holds tokens, so only its owner may read it. */
export class Settings {
  readonly #folder: string;
  readonly #file: string;
  #saved: Saved;

  constructor(home: string) {
    this.#folder = join(home, '.taste');
    this.#file = join(this.#folder, 'config.json');
    this.#saved = this.#read();
  }

  get server(): string {
    return this.#saved.server ?? DEFAULT_SERVER;
  }
  get tokens(): Tokens | null {
    return this.#saved.tokens ?? null;
  }
  get clientId(): string | null {
    return this.#saved.clientId ?? null;
  }

  update(change: { [K in keyof Saved]?: Saved[K] | undefined }): void {
    this.#saved = Object.fromEntries(
      Object.entries({ ...this.#saved, ...change }).filter(([, value]) => value !== undefined),
    );
    mkdirSync(this.#folder, { recursive: true, mode: 0o700 });
    // Written next to the real file and then moved, so it is never half-written or readable by others.
    const next = `${this.#file}.${process.pid}.tmp`;
    writeFileSync(next, `${JSON.stringify(this.#saved, null, 2)}\n`, { mode: 0o600 });
    chmodSync(next, 0o600);
    renameSync(next, this.#file);
  }

  #read(): Saved {
    try {
      const value = JSON.parse(readFileSync(this.#file, 'utf8')) as unknown;
      return typeof value === 'object' && value !== null ? (value as Saved) : {};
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

type DeviceCode = {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete?: string;
  expires_in: number;
  interval: number;
};

/** Signs in through the browser. This program never sees a password, and it holds no secret of its own. */
export async function signIn(options: {
  io: Io;
  clientId: string;
  /** Shows the code and the page to open. */
  show: (code: string, page: string, direct: string) => void;
}): Promise<Tokens> {
  const { io, clientId } = options;
  const start = await workos(io, '/authorize/device', { client_id: clientId });
  if (!start.ok) throw new Problem('Signing in could not be started. Try again in a moment.');
  const device = start.body as unknown as DeviceCode;
  options.show(
    device.user_code,
    device.verification_uri,
    device.verification_uri_complete ?? device.verification_uri,
  );

  let interval = Math.max(device.interval || 5, 1) * 1000;
  const stopAt = io.now() + device.expires_in * 1000;
  while (io.now() < stopAt) {
    await io.sleep(interval);
    const answer = await workos(io, '/authenticate', {
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      device_code: device.device_code,
      client_id: clientId,
    });
    if (answer.ok) return readTokens(answer.body);
    const error = answer.body.error;
    if (error === 'slow_down') interval += 5000;
    else if (error === 'access_denied') throw new Problem('Signing in was refused in the browser.');
    else if (error === 'expired_token') break;
    else if (error !== 'authorization_pending' && answer.status < 500)
      throw new Problem('Signing in did not work. Try again.');
  }
  throw new Problem('The code has expired. Run taste login again.');
}

/** Null when the session is over and the person has to sign in again. */
export async function refresh(io: Io, clientId: string, refreshToken: string): Promise<Tokens | null> {
  const answer = await workos(io, '/authenticate', {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: clientId,
  });
  if (answer.ok) return readTokens(answer.body);
  if (answer.status >= 500) throw new Problem('The sign-in service did not answer. Try again in a moment.');
  return null;
}

/** Only to decide when to ask for a new token. The server is the one that checks it. */
export function isExpired(accessToken: string, now: number): boolean {
  try {
    const { exp } = JSON.parse(Buffer.from(accessToken.split('.')[1] ?? '', 'base64url').toString()) as {
      exp?: number;
    };
    return typeof exp === 'number' && exp * 1000 < now + 20_000;
  } catch {
    return false;
  }
}

async function workos(io: Io, path: string, form: Record<string, string>) {
  let response: Response;
  try {
    response = await io.fetch(WORKOS + path, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Problem('The sign-in service could not be reached. Check your connection.');
  }
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: response.ok, status: response.status, body };
}

function readTokens(body: Record<string, unknown>): Tokens {
  if (typeof body.access_token !== 'string' || typeof body.refresh_token !== 'string') {
    throw new Problem('The sign-in service sent an unexpected answer.');
  }
  return { accessToken: body.access_token, refreshToken: body.refresh_token };
}
