import { createReadStream, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import type { Config } from '@taste/config';
import type { Store } from '@taste/db';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { addApi } from './api.ts';
import { addAuth } from './auth.ts';
import type { LiveUpdates } from './live.ts';
import type { Registry } from './registry.ts';
import type { Worker } from './worker.ts';
import type { Workos } from './workos.ts';

export type AppParts = {
  config: Config;
  store: Store;
  registry: Registry;
  worker: Pick<Worker, 'wake' | 'repair'>;
  live: LiveUpdates;
  workos: Workos | null;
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
  const { config, store } = parts;
  const app = Fastify({
    logger: {
      level: config.production ? 'info' : 'warn',
      // Only the path of a request. The rest can hold a login code, a token or a visitor's address.
      serializers: {
        req: ({ method, url }: FastifyRequest) => ({ method, path: url.split('?')[0] }),
      },
      ...(parts.logTo && { stream: parts.logTo }),
    },
    // Believe only the address that the proxy in front of us added. Visitors can write the rest themselves.
    trustProxy: config.production ? (_address: string, hop: number) => hop === 0 : false,
    bodyLimit: 64 * 1024,
  });
  app.addHook('onSend', async (_request, reply) => {
    for (const [name, value] of Object.entries(HEADERS))
      if (!reply.hasHeader(name)) reply.header(name, value);
  });
  await app.register(rateLimit, {
    max: 300,
    timeWindow: '1 minute',
    errorResponseBuilder: (_request, { after }) => {
      return Object.assign(new Error(`Too many requests. Try again in ${after}.`), { statusCode: 429 });
    },
  });

  app.get('/api/health', async (_request, reply) => {
    const database = store.healthy();
    return reply.code(database ? 200 : 503).send({ ok: database, database });
  });
  const auth = await addAuth(app, parts);
  addApi(app, { ...parts, auth });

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
    const isPage = request.method === 'GET' && !/^\/(api|auth|assets)(\/|$)/.test(request.url);
    // The web app decides what to show for a path, including its own "not found" page.
    if (isPage && hasWeb) return reply.header('cache-control', 'no-cache').sendFile('index.html');
    return reply.code(404).send({ error: 'Not found.' });
  });
  return app;
}
