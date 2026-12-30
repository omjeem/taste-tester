import { createHash, createHmac, randomBytes } from 'node:crypto';
import cookie from '@fastify/cookie';
import type { Config } from '@taste/config';
import type { FastifyInstance } from 'fastify';

const COOKIE = 'taste_visitor';
const YEAR = 365 * 24 * 60 * 60;

/**
 * There are no accounts. Everyone who opens the site gets a cookie with a random number. It only serves to count
 * new tests and to list them under "My tests".
 */
export async function addVisitors(app: FastifyInstance, config: Config): Promise<void> {
  await app.register(cookie);
  const { origin } = new URL(config.publicBaseUrl);

  // A page on another site can make a visitor's browser send our cookie along, but a browser always says where
  // such a request comes from. The taste command is not a browser and says nothing.
  app.addHook('onRequest', async (request, reply) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return;
    if (request.headers.origin !== undefined && request.headers.origin !== origin)
      return reply.code(403).send({ error: 'This request did not come from our own site.' });
  });

  app.decorateRequest('visitor', '');
  app.addHook('onRequest', async (request, reply) => {
    // Files that never change may be kept by caches in between, so no cookie travels with them.
    if (request.url.startsWith('/assets/')) return;
    const known = request.cookies[COOKIE] ?? '';
    const id = /^[\w-]{22}$/.test(known) ? known : randomBytes(16).toString('base64url');
    if (id !== known) {
      const secure = origin.startsWith('https://');
      reply.setCookie(COOKIE, id, { httpOnly: true, secure, sameSite: 'lax', path: '/', maxAge: YEAR });
    }
    // Only the hash is ever saved, so nobody can take over a cookie by reading the database.
    request.visitor = createHash('sha256').update(id).digest('base64url');
  });
}

const salt = randomBytes(32);

/**
 * What is saved in place of a network address, to count its new tests for a day. The salt only exists while the
 * server runs, so it cannot be turned back into the address. After a restart the counting starts again.
 */
export function scrambled(address: string): string {
  return createHmac('sha256', salt).update(address).digest('base64url');
}
