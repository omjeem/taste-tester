import { SandboxError } from './errors.ts';

const API_VERSION = '2026-12-01';

export type ApiSettings = {
  baseUrl: string;
  token: string;
  /** The only Sprites this client will ever be able to touch. */
  sprites: string[];
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
};

export type ExecResult = { exitCode: number; stdout: string; stderr: string };
type Json = Record<string, unknown>;

/** What the app needs, and nothing more: no creating, copying or deleting Sprites. */
const ACTIONS = [
  'read',
  'exec',
  'fs',
  'start',
  'stop',
  'checkpoint',
  'restore',
  'update',
  // A restore replaces these as well, and is refused without them.
  'services',
  'automations',
];

/** A thin client for the parts of the Sprites 2 API that we use. */
export class SpritesApi {
  readonly #baseUrl: string;
  readonly #sprites: string[];
  readonly #fetch: typeof fetch;
  readonly #sleep: (ms: number) => Promise<void>;
  #fullToken: string;
  #weakToken: Promise<string> | null = null;

  constructor(settings: ApiSettings) {
    this.#baseUrl = settings.baseUrl;
    this.#fullToken = settings.token;
    this.#sprites = settings.sprites;
    this.#fetch = settings.fetch ?? fetch;
    this.#sleep = settings.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async status(sprite: string): Promise<string> {
    const answer = await this.#json('GET', this.#path(sprite));
    return String(answer.status);
  }

  async start(sprite: string): Promise<void> {
    await this.#stream('POST', `${this.#path(sprite)}/start`, {});
  }

  async suspend(sprite: string): Promise<void> {
    await this.#stream('POST', `${this.#path(sprite)}/suspend`, {});
  }

  async checkpoints(sprite: string): Promise<string[]> {
    const response = await this.#send('GET', `${this.#path(sprite)}/checkpoints`);
    return (JSON.parse(await response.text()) as { id: string }[]).map((checkpoint) => checkpoint.id);
  }

  async createCheckpoint(sprite: string, id: string): Promise<void> {
    await this.#stream('POST', `${this.#path(sprite)}/checkpoint`, { id });
  }

  async restore(sprite: string, checkpointId: string): Promise<void> {
    await this.#stream(
      'POST',
      `${this.#path(sprite)}/checkpoints/${encodeURIComponent(checkpointId)}/restore`,
    );
  }

  async policy(sprite: string): Promise<unknown> {
    return (await this.#json('GET', `${this.#path(sprite)}/policy/network`)).rules;
  }

  async setPolicy(sprite: string, rules: Json[]): Promise<void> {
    await this.#send('POST', `${this.#path(sprite)}/policy/network`, { json: { rules }, timeoutMs: 90_000 });
  }

  async write(sprite: string, path: string, content: Buffer, mode: string): Promise<void> {
    const query = new URLSearchParams({ path, mode });
    await this.#send('PUT', `${this.#path(sprite)}/fs/write?${query}`, { bytes: content });
  }

  /** Runs a program as root. `argv` goes to the API as a list, so nothing is ever read by a shell. */
  async exec(sprite: string, argv: string[], timeoutMs: number): Promise<ExecResult> {
    const last = await this.#stream(
      'POST',
      `${this.#path(sprite)}/exec`,
      { argv, user: 'root', timeout_ms: timeoutMs, stream: false, max_output_bytes: 10 * 1024 * 1024 },
      timeoutMs + 30_000,
    );
    if (last.type !== 'exec')
      throw new SandboxError('unavailable', 'The Sprite did not say how a command ended.');
    return {
      exitCode: Number(last.exit_status),
      stdout: String(last.stdout ?? ''),
      stderr: String(last.stderr ?? ''),
    };
  }

  async audit(sprite: string, from: number, to: number): Promise<Json[]> {
    const query = new URLSearchParams({ since_ms: String(from), until_ms: String(to) });
    const response = await this.#send('GET', `${this.#path(sprite)}/policy/network/audit?${query}`);
    return parseLines(await response.text()).filter((line) => line.type === 'egress');
  }

  // --- Requests -----------------------------------------------------------

  #path(sprite: string): string {
    if (!this.#sprites.includes(sprite))
      throw new SandboxError('refused', `${sprite} is not one of the test Sprites.`);
    return `/sprites/${encodeURIComponent(sprite)}`;
  }

  /**
   * Swaps the token from the settings for a copy that only works on the test Sprites, before anything else.
   * A mistake in our code can then not reach any other Sprite. Fly.io does not store the copy.
   */
  #token(): Promise<string> {
    this.#weakToken ??= this.#makeWeakToken().catch((error) => {
      this.#weakToken = null;
      throw error;
    });
    return this.#weakToken;
  }

  async #makeWeakToken(): Promise<string> {
    const response = await this.#attempt('POST', '/tokens/attenuate', this.#fullToken, {
      json: { sprites: Object.fromEntries(this.#sprites.map((name) => [name, ACTIONS])) },
    });
    const token = response.ok ? ((await response.json()) as { token?: string }).token : undefined;
    if (!token) {
      throw new SandboxError(
        'api',
        `The Sprites token could not be limited to the test Sprites (HTTP ${response.status}). Check SPRITES_TOKEN and TEST_SPRITES.`,
      );
    }
    this.#fullToken = '';
    return token;
  }

  async #json(method: string, path: string): Promise<Json> {
    const response = await this.#send(method, path);
    return (await response.json()) as Json;
  }

  /**
   * Operations answer with one JSON object per line, and with HTTP 200 even when they fail.
   * The last line says how it really went.
   */
  async #stream(method: string, path: string, json?: Json, timeoutMs?: number): Promise<Json> {
    const response = await this.#send(method, path, {
      ...(json && { json }),
      ...(timeoutMs && { timeoutMs }),
    });
    const last = parseLines(await response.text()).at(-1);
    if (!last) throw new SandboxError('unavailable', 'The Sprites API sent an empty answer.');
    if (last.type === 'error') throw apiError(last, response.status);
    return last;
  }

  async #send(method: string, path: string, body: Body = {}): Promise<Response> {
    const token = await this.#token();
    for (let attempt = 1; ; attempt++) {
      let response: Response;
      try {
        response = await this.#attempt(method, path, token, body);
      } catch (error) {
        // Reading is harmless to repeat. A change may already have happened, so its caller has to check.
        if (method === 'GET' && attempt < 4) {
          await this.#sleep(1000 * attempt);
          continue;
        }
        throw new SandboxError('unavailable', `The Sprites API did not answer (${(error as Error).name}).`);
      }
      if (response.ok) return response;
      if (response.status === 429 && attempt < 5) {
        await this.#sleep(Math.min(Number(response.headers.get('retry-after')) || attempt * 2, 30) * 1000);
        continue;
      }
      throw apiError(safeJson(await response.text()), response.status);
    }
  }

  #attempt(method: string, path: string, token: string, body: Body): Promise<Response> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      'sprites-api-version': API_VERSION,
    };
    if (body.json) headers['content-type'] = 'application/json';
    if (body.bytes) headers['content-type'] = 'application/octet-stream';
    return this.#fetch(this.#baseUrl + path, {
      method,
      headers,
      ...(body.json && { body: JSON.stringify(body.json) }),
      ...(body.bytes && { body: new Uint8Array(body.bytes) }),
      signal: AbortSignal.timeout(body.timeoutMs ?? 60_000),
    });
  }
}

type Body = { json?: Json; bytes?: Buffer; timeoutMs?: number };

/** An error from the provider. `reason` holds its machine-readable code. */
export class SpritesApiError extends SandboxError {
  readonly reason: string;

  constructor(reason: string, message: string) {
    super('api', message);
    this.reason = reason;
  }
}

/** The API uses two shapes: { error: { code, message } } and { code, error: "message" }. */
function apiError(answer: Json, status: number): SpritesApiError {
  const nested = typeof answer.error === 'object' && answer.error !== null ? (answer.error as Json) : null;
  const reason = String(nested?.code ?? answer.code ?? `http_${status}`);
  const message = String(nested?.message ?? answer.error ?? 'no details');
  return new SpritesApiError(reason, `The Sprites API answered "${reason}": ${message.slice(0, 300)}`);
}

function parseLines(text: string): Json[] {
  return text
    .split('\n')
    .filter((line) => line.trim())
    .map(safeJson);
}

function safeJson(text: string): Json {
  try {
    const value = JSON.parse(text) as unknown;
    return typeof value === 'object' && value !== null ? (value as Json) : {};
  } catch {
    return {};
  }
}
