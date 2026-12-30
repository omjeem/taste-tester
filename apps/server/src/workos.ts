import type { LoginConfig } from '@taste/config';
import type { Store, User } from '@taste/db';
import { createRemoteJWKSet, type JWTVerifyGetKey, errors as joseErrors, jwtVerify } from 'jose';

const API = 'https://api.workos.com';

export type Tokens = { accessToken: string; refreshToken: string };
export type SignIn = Tokens & { user: User };

type WorkosUser = {
  id: string;
  email: string;
  email_verified?: boolean;
  first_name?: string | null;
  last_name?: string | null;
};

/** Everything we ask of WorkOS. The browser and the CLI both end up here, so both get the same user. */
export interface Workos {
  signInUrl(options: { redirectUri: string; state: string; challenge: string }): string;
  finishSignIn(code: string, verifier: string): Promise<SignIn>;
  refresh(refreshToken: string): Promise<SignIn>;
  /** Checks a token's signature, issuer, application and age. Null when it is not valid. */
  check(accessToken: string): Promise<{ workosUserId: string; sessionId: string | null } | 'expired' | null>;
  loadUser(workosUserId: string): Promise<User>;
  signOutUrl(sessionId: string, returnTo: string): string;
}

export type WorkosParts = { login: LoginConfig; store: Store; fetch?: typeof fetch; keys?: JWTVerifyGetKey };

export function createWorkos({ login, store, ...tools }: WorkosParts): Workos {
  const send = tools.fetch ?? fetch;
  const issuer = `${API}/user_management/${login.clientId}`;
  const keys = tools.keys ?? createRemoteJWKSet(new URL(`${API}/sso/jwks/${login.clientId}`));

  const call = async (path: string, init: RequestInit = {}): Promise<Record<string, unknown>> => {
    const response = await send(`${API}${path}`, { ...init, signal: AbortSignal.timeout(15_000) });
    // The body can repeat what we sent, so only the status goes into the message.
    if (!response.ok) throw new Error(`WorkOS answered with HTTP ${response.status}.`);
    return (await response.json()) as Record<string, unknown>;
  };
  const save = (user: WorkosUser): User =>
    store.saveUser({
      workosUserId: user.id,
      email: user.email,
      emailVerified: user.email_verified === true,
      name: [user.first_name, user.last_name].filter(Boolean).join(' ') || null,
    });
  const authenticate = async (grant: Record<string, string>): Promise<SignIn> => {
    const answer = await call('/user_management/authenticate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_id: login.clientId, client_secret: login.apiKey, ...grant }),
    });
    return {
      accessToken: String(answer.access_token),
      refreshToken: String(answer.refresh_token),
      user: save(answer.user as WorkosUser),
    };
  };

  return {
    signInUrl({ redirectUri, state, challenge }) {
      const query = new URLSearchParams({
        client_id: login.clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        provider: 'authkit',
        state,
        code_challenge: challenge,
        code_challenge_method: 'S256',
      });
      return `${API}/user_management/authorize?${query}`;
    },
    finishSignIn: (code, verifier) =>
      authenticate({ grant_type: 'authorization_code', code, code_verifier: verifier }),
    refresh: (refreshToken) => authenticate({ grant_type: 'refresh_token', refresh_token: refreshToken }),
    async check(accessToken) {
      try {
        const { payload } = await jwtVerify(accessToken, keys, { issuer, algorithms: ['RS256'] });
        // These tokens name no audience, so make sure this one was made for our application.
        if (!payload.sub || (payload.client_id !== undefined && payload.client_id !== login.clientId))
          return null;
        return { workosUserId: payload.sub, sessionId: typeof payload.sid === 'string' ? payload.sid : null };
      } catch (error) {
        return error instanceof joseErrors.JWTExpired ? 'expired' : null;
      }
    },
    async loadUser(workosUserId) {
      const headers = { authorization: `Bearer ${login.apiKey}` };
      const answer = await call(`/user_management/users/${encodeURIComponent(workosUserId)}`, { headers });
      return save(answer as unknown as WorkosUser);
    },
    signOutUrl: (sessionId, returnTo) =>
      `${API}/user_management/sessions/logout?${new URLSearchParams({ session_id: sessionId, return_to: returnTo })}`,
  };
}
