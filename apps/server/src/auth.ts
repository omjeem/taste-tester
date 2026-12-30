import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import cookie from '@fastify/cookie';
import type { Config } from '@taste/config';
import type { Store, User } from '@taste/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createSealer, type Sealer } from './seal.ts';
import type { SignIn, Tokens, Workos } from './workos.ts';

const SESSION = 'taste_session';
const LOGIN = 'taste_login';
const MONTH = 30 * 24 * 60 * 60;
const TEN_MINUTES = 10 * 60;

export type AuthParts = { config: Config; store: Store; workos: Workos | null };
type LoginAttempt = { state: string; verifier: string; returnTo: string };

export interface Auth {
  /** The signed-in user, taken only from a checked session or token. Null for a visitor. */
  user(request: FastifyRequest, reply: FastifyReply): Promise<User | null>;
  isAdmin(user: User | null): boolean;
}

/** Adds the login pages and returns the one way to find out who is asking. */
export async function addAuth(app: FastifyInstance, parts: AuthParts): Promise<Auth> {
  const { config, workos } = parts;
  await app.register(cookie);
  // In development there may be no password yet. Sessions then end when the server stops.
  const sealer = createSealer(config.login?.cookiePassword ?? randomBytes(32).toString('hex'));
  const sessions = new Sessions(parts, sealer);
  const secure = config.publicBaseUrl.startsWith('https://');
  const cookieBase = { httpOnly: true, secure, sameSite: 'lax' } as const;
  const setSession = async (reply: FastifyReply, tokens: Tokens) => {
    const value = await sealer.seal({ a: tokens.accessToken, r: tokens.refreshToken }, 'session', MONTH);
    reply.setCookie(SESSION, value, { ...cookieBase, path: '/', maxAge: MONTH });
  };
  const redirectUri = `${config.publicBaseUrl}/auth/callback`;

  // A page on another site can make a visitor's browser send our cookie along. It cannot fake this header.
  app.addHook('onRequest', async (request, reply) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(request.method) || request.headers.authorization) return;
    if (request.headers.origin !== new URL(config.publicBaseUrl).origin) {
      return reply.code(403).send({ error: 'This request did not come from our own site.' });
    }
  });

  app.get('/auth/login', async (request, reply) => {
    const query = request.query as Record<string, unknown>;
    const returnTo = localPath(query.return);
    if (!workos) {
      if (sessions.isDevToken(query.token)) {
        await setSession(reply, { accessToken: String(query.token), refreshToken: '' });
        return reply.redirect(returnTo);
      }
      return reply.code(503).send({ error: 'Login is not set up on this server yet.' });
    }
    const attempt: LoginAttempt = { state: random(), verifier: random(), returnTo };
    const sealed = await sealer.seal(attempt, 'login', TEN_MINUTES);
    reply.setCookie(LOGIN, sealed, { ...cookieBase, path: '/auth', maxAge: TEN_MINUTES });
    const challenge = createHash('sha256').update(attempt.verifier).digest('base64url');
    return reply.redirect(workos.signInUrl({ redirectUri, state: attempt.state, challenge }));
  });

  app.get('/auth/callback', async (request, reply) => {
    const query = request.query as Record<string, unknown>;
    const attempt = await sealer.open<LoginAttempt>(request.cookies[LOGIN], 'login');
    reply.clearCookie(LOGIN, { ...cookieBase, path: '/auth' });
    // Without this check someone could sign a visitor in to an account that is not theirs.
    if (!workos || !attempt || typeof query.code !== 'string' || !same(query.state, attempt.state)) {
      return reply.redirect('/?login=failed');
    }
    try {
      await setSession(reply, await workos.finishSignIn(query.code, attempt.verifier));
      return reply.redirect(attempt.returnTo);
    } catch (error) {
      request.log.warn({ message: (error as Error).message }, 'Sign-in failed');
      return reply.redirect('/?login=failed');
    }
  });

  app.post('/auth/logout', async (request, reply) => {
    const tokens = await sessions.tokens(request);
    reply.clearCookie(SESSION, { ...cookieBase, path: '/' });
    const checked = tokens && workos ? await workos.check(tokens.a) : null;
    const session = checked && checked !== 'expired' ? checked.sessionId : null;
    return { next: session && workos ? workos.signOutUrl(session, config.publicBaseUrl) : '/' };
  });

  return {
    user: (request, reply) =>
      sessions.user(
        request,
        (tokens) => setSession(reply, tokens),
        () => reply.clearCookie(SESSION, { ...cookieBase, path: '/' }),
      ),
    isAdmin: (user) => user?.emailVerified === true && user.email.toLowerCase() === config.adminEmail,
  };
}

class Sessions {
  readonly #parts: AuthParts;
  readonly #sealer: Sealer;
  /** Pages load several things at once. Together they need only one refresh. */
  readonly #refreshing = new Map<string, Promise<SignIn>>();

  constructor(parts: AuthParts, sealer: Sealer) {
    this.#parts = parts;
    this.#sealer = sealer;
  }

  tokens(request: FastifyRequest): Promise<{ a: string; r: string } | null> {
    return this.#sealer.open(request.cookies[SESSION], 'session');
  }

  async user(
    request: FastifyRequest,
    renew: (tokens: Tokens) => Promise<void>,
    end: () => void,
  ): Promise<User | null> {
    const header = /^Bearer (\S+)$/.exec(request.headers.authorization ?? '')?.[1];
    if (header) {
      const found = await this.#fromToken(header);
      return found === 'expired' ? null : found;
    }
    const tokens = await this.tokens(request);
    if (!tokens) return null;
    const found = await this.#fromToken(tokens.a);
    if (found !== 'expired') return found;
    try {
      const fresh = await this.#refresh(tokens.r);
      await renew(fresh);
      return fresh.user;
    } catch {
      end();
      return null;
    }
  }

  async #fromToken(token: string): Promise<User | 'expired' | null> {
    const { workos, store } = this.#parts;
    if (this.isDevToken(token)) return this.#developer();
    if (!workos) return null;
    const checked = await workos.check(token);
    if (!checked || checked === 'expired') return checked;
    return store.findUser(checked.workosUserId) ?? (await workos.loadUser(checked.workosUserId));
  }

  #refresh(refreshToken: string): Promise<SignIn> {
    const { workos } = this.#parts;
    if (!workos) return Promise.reject(new Error('Login is not set up.'));
    const running = this.#refreshing.get(refreshToken);
    if (running) return running;
    const started = workos.refresh(refreshToken).finally(() => {
      setTimeout(() => this.#refreshing.delete(refreshToken), 10_000).unref();
    });
    this.#refreshing.set(refreshToken, started);
    return started;
  }

  isDevToken(token: unknown): boolean {
    const wanted = this.#parts.config.devAccessToken;
    return wanted !== null && same(token, wanted);
  }

  /** Development only: stands in for the admin until login is set up. */
  #developer(): User {
    const { store, config } = this.#parts;
    return store.saveUser({
      workosUserId: 'development',
      email: config.adminEmail,
      emailVerified: true,
      name: 'Developer',
    });
  }
}

const random = () => randomBytes(32).toString('base64url');

/** Compares without giving away, through timing, how much of a guess was right. */
function same(given: unknown, wanted: string): boolean {
  if (typeof given !== 'string') return false;
  const digest = (text: string) => createHash('sha256').update(text).digest();
  return timingSafeEqual(digest(given), digest(wanted));
}

/** Only paths on our own site, so a link cannot send someone elsewhere after they sign in. */
export function localPath(value: unknown): string {
  return typeof value === 'string' && /^\/(?![/\\])[^\s\\]*$/.test(value) && !value.startsWith('/auth/')
    ? value
    : '/dashboard';
}
