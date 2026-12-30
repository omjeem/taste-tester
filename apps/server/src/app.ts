import type { Config } from '@taste/config';
import type { Store } from '@taste/db';
import Fastify, { type FastifyInstance } from 'fastify';

export type AppParts = { config: Config; store: Store };

export function buildApp({ config, store }: AppParts): FastifyInstance {
  const app = Fastify({
    // Requests are logged without headers, so tokens and cookies never reach the log.
    logger: config.production ? { level: 'info' } : { level: 'warn' },
    trustProxy: config.production,
    bodyLimit: 64 * 1024,
  });

  app.get('/api/health', async (_request, reply) => {
    const database = store.healthy();
    return reply.code(database ? 200 : 503).send({ ok: database, database });
  });

  return app;
}
