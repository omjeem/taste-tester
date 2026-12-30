import { createReadStream, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import type { Config } from '@taste/config';
import type { Store } from '@taste/db';
import Fastify, { type FastifyInstance, LogController } from 'fastify';
import { addApi } from './api.ts';
import { Guard, networkOf } from './guard.ts';
import type { LiveUpdates } from './live.ts';
import type { Registry } from './registry.ts';
import { addVisitors } from './visitors.ts';
import type { Worker } from './worker.ts';

declare module 'fastify' {
  interface FastifyRequest {
    /** Where the request came from. Null when that is not known. */
    address: string | null;
    /** Stands for the cookie of whoever is asking. */
    visitor: string;
  }
  interface FastifyContextConfig {
    /** How much a request counts for the flood guard. Usually 1. */
    cost?: number;
  }
}

export type AppParts = {
  config: Config;
  store: Store;
  registry: Registry;
  worker: Pick<Worker, 'wake'>;
  live: LiveUpdates;
  /** Folder with the built web app. */
  web?: string;
  /** Where the log goes instead of the terminal. For tests. */
  logTo?: { write(line: string): void };
};

const PACKED_COMMAND = fileURLToPath(new URL('../../cli/dist/cli.tgz', import.meta.url));
const BUILT_WEB_APP = fileURLToPath(new URL('../../web/dist', import.meta.url));

const HEADERS = {
  'content-security-policy':
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-frame-options': 'DENY',
};

export async function buildApp(parts: AppParts): Promise<FastifyInstance> {
  const { config } = parts;
  const app = Fastify({
    // Only problems are logged, never ordinary requests. Otherwise a flood would fill the disk with log lines, and
    // the log would say who looked at what.
    logger: { level: 'warn', ...(parts.logTo && { stream: parts.logTo }) },
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 64 * 1024,
    requestTimeout: 30_000,
  });
  app.addHook('onSend', async (_request, reply) => {
    for (const [name, value] of Object.entries(HEADERS))
      if (!reply.hasHeader(name)) reply.header(name, value);
  });
  const guard = new Guard((minutes) =>
    app.log.warn(`An address sent far too many requests. It is blocked for ${minutes} minutes.`),
  );
  app.decorateRequest('address', null);
  // This comes before anything else, also for pages and files.
  app.addHook('onRequest', async (request, reply) => {
    // Fly's proxy sets this header itself, so a visitor cannot fake it. Anyone can fake x-forwarded-for.
    request.address = networkOf(config.production ? request.headers['fly-client-ip'] : request.ip);
    const refusal = request.address && guard.refuse(request.address, request.routeOptions.config?.cost);
    if (!refusal) return;
    const seconds = Math.max(1, Math.ceil((refusal.until - Date.now()) / 1000));
    const error = refusal.blocked
      ? `Far too many requests came from your address, so it is blocked for ${Math.ceil(seconds / 60)} minutes.`
      : `Too many requests. Try again in ${seconds} seconds.`;
    reply.code(refusal.blocked ? 403 : 429).header('retry-after', seconds);
    if (!request.url.startsWith('/api/')) return reply.type('text/plain').send(error);
    return reply.send({ error, code: 'too_many_requests', retryAt: refusal.until });
  });

  await addVisitors(app, config);
  addApi(app, { ...parts, guard });

  // Lets people install the command straight from here: npm install -g https://<our address>/cli.tgz
  app.get('/cli.tgz', (_request, reply) => {
    if (!existsSync(PACKED_COMMAND)) return reply.code(404).send({ error: 'Not found.' });
    reply.header('content-type', 'application/octet-stream').header('cache-control', 'no-cache');
    return reply.send(createReadStream(PACKED_COMMAND));
  });

  const web = parts.web ?? BUILT_WEB_APP;
  const hasWeb = existsSync(`${web}/index.html`);
  if (hasWeb) {
    await app.register(fastifyStatic, {
      root: web,
      index: false,
      setHeaders: (response, path) => {
        // Built files have a hash in their name, so they never change.
        const cache = path.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
        response.header('cache-control', cache);
      },
    });
  }
  // The file plugin would answer "/" itself, with an error, because it is a folder.
  if (hasWeb)
    app.get('/', (_request, reply) => reply.header('cache-control', 'no-cache').sendFile('index.html'));
  app.setNotFoundHandler((request, reply) => {
    const isPage = request.method === 'GET' && !/^\/(api|assets)(\/|$)/.test(request.url);
    // The web app decides what to show for a path, including its own "not found" page.
    if (isPage && hasWeb) return reply.header('cache-control', 'no-cache').sendFile('index.html');
    return reply.code(404).send({ error: 'Not found.' });
  });
  return app;
}
