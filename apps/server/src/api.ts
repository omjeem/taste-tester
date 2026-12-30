import type { Config } from '@taste/config';
import type { ScanRequest, Store, User } from '@taste/db';
import { parsePackageSpec, verdict } from '@taste/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Auth } from './auth.ts';
import { type LiveUpdates, streamReport } from './live.ts';
import { PRESET_RUN_EVERY_MS, PRESETS } from './presets.ts';
import type { PackageInfo, Registry } from './registry.ts';
import { RegistryError } from './registry.ts';
import type { Worker } from './worker.ts';

export type ApiParts = {
  config: Config;
  store: Store;
  registry: Registry;
  worker: Pick<Worker, 'wake' | 'repair'>;
  live: LiveUpdates;
  auth: Auth;
};

/** A problem that the person who asked can understand. */
class Refused extends Error {
  readonly status: number;
  readonly extra: Record<string, unknown>;

  constructor(status: number, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

const PAGE_SIZE = 20;
const newScan = z.object({ package: z.string().max(400), fresh: z.boolean().default(false) });
const presetRun = z.object({ package: z.string().max(214) });
const scanId = z.object({ id: z.string().regex(/^[a-z0-9]{10,20}$/) });
const spriteName = z.object({ name: z.string().max(100) });
const lookup = z.object({ package: z.string().max(400) });
const oneReport = z.object({ package: z.string().max(214), version: z.string().max(100) });
const packageList = z.object({
  query: z.string().max(214).optional(),
  verdict: verdict.optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

export function addApi(app: FastifyInstance, parts: ApiParts): void {
  const { config, store, registry, worker, live, auth } = parts;

  app.setErrorHandler((error: Error & { statusCode?: number }, request, reply) => {
    if (error instanceof Refused)
      return reply.code(error.status).send({ error: error.message, ...error.extra });
    if (error instanceof RegistryError) {
      return reply
        .code(error.code === 'not_found' ? 404 : 502)
        .send({ error: error.message, code: error.code });
    }
    if (error instanceof z.ZodError)
      return reply.code(400).send({ error: 'That request was not understood.' });
    const status = error.statusCode ?? 500;
    if (status < 500) return reply.code(status).send({ error: error.message });
    request.log.error(error);
    return reply.code(500).send({ error: 'Something went wrong on our side.' });
  });

  const signedIn = async (request: FastifyRequest, reply: FastifyReply): Promise<User> => {
    const user = await auth.user(request, reply);
    if (!user) throw new Refused(401, 'Sign in first.', { code: 'sign_in' });
    return user;
  };
  const admin = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    // A visitor gets the same answer as for a page that does not exist.
    if (!auth.isAdmin(await auth.user(request, reply))) throw new Refused(404, 'Not found.');
  };
  const find = async (text: string): Promise<PackageInfo> => {
    const spec = parsePackageSpec(text);
    if (!spec.ok) throw new Refused(400, spec.error, { code: 'bad_name' });
    return registry.find(spec.value);
  };
  const ask = (info: PackageInfo, how: Pick<ScanRequest, 'trigger' | 'userId' | 'fresh' | 'dailyLimit'>) => {
    const result = store.requestScan({
      package: info.name,
      version: info.version,
      description: info.description,
      publishedAt: info.publishedAt,
      installScripts: info.installScripts,
      demo: info.demo,
      ...how,
    });
    if (result.kind === 'created') worker.wake();
    return result;
  };
  const strict = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };

  // --- Anyone -------------------------------------------------------------

  app.get('/api/me', async (request, reply) => {
    const user = await auth.user(request, reply);
    return {
      user: user && { email: user.email, name: user.name, admin: auth.isAdmin(user) },
      login: config.login !== null,
      dailyLimit: config.dailyScanLimit,
      usedToday: user ? store.startedToday(user.id) : 0,
    };
  });

  /** What the command needs to sign someone in. The client ID is public. */
  app.get('/api/cli', async () => ({ clientId: config.login?.clientId ?? null }));

  /** Finds the exact version and a saved result, without starting anything. */
  app.get('/api/lookup', strict, async (request) => {
    const info = await find(lookup.parse(request.query).package);
    return {
      package: info.name,
      version: info.version,
      description: info.description,
      publishedAt: info.publishedAt,
      installScripts: info.installScripts,
      saved: store.findReusable(info.name, info.version),
    };
  });

  app.get('/api/packages', async (request) => {
    const { query, verdict: only, page } = packageList.parse(request.query);
    return store.packages({
      page,
      pageSize: PAGE_SIZE,
      ...(query && { query }),
      ...(only && { verdict: only }),
    });
  });

  app.get('/api/report', async (request) => {
    const wanted = oneReport.parse(request.query);
    const latest = store.latest(wanted.package, wanted.version);
    const report = latest && store.report(latest.id);
    if (!report) throw new Refused(404, 'That version has not been tested yet.', { code: 'not_tested' });
    return report;
  });

  app.get('/api/scans/:id', async (request) => {
    const report = store.report(scanId.parse(request.params).id);
    if (!report) throw new Refused(404, 'There is no such test.');
    return report;
  });

  app.get('/api/scans/:id/live', strict, async (request, reply) => {
    const report = store.report(scanId.parse(request.params).id);
    if (!report) throw new Refused(404, 'There is no such test.');
    reply.hijack();
    streamReport({ raw: reply.raw, store, live, report });
  });

  app.get('/api/presets', async () => {
    const last = store.lastPresetRun();
    const nextRunAt = last === null ? 0 : last + PRESET_RUN_EVERY_MS;
    return {
      nextRunAt: nextRunAt > Date.now() ? nextRunAt : null,
      presets: PRESETS.map((preset) => ({ ...preset, latest: store.latestOf(preset.package) })),
    };
  });

  app.post('/api/presets/run', strict, async (request) => {
    const wanted = presetRun.parse(request.body).package;
    if (!PRESETS.some((preset) => preset.package === wanted))
      throw new Refused(404, 'That is not one of our examples.');
    const last = store.lastPresetRun();
    if (last !== null && Date.now() < last + PRESET_RUN_EVERY_MS) {
      throw new Refused(
        429,
        'An example was tested a moment ago. Look at its saved result, or try again later.',
        {
          retryAt: last + PRESET_RUN_EVERY_MS,
        },
      );
    }
    return ask(await find(wanted), { trigger: 'preset', userId: null, fresh: true, dailyLimit: null });
  });

  // --- Signed in ----------------------------------------------------------

  app.post('/api/scans', strict, async (request, reply) => {
    const user = await signedIn(request, reply);
    const wanted = newScan.parse(request.body);
    const dailyLimit = auth.isAdmin(user) ? null : config.dailyScanLimit;
    const result = ask(await find(wanted.package), {
      trigger: 'user',
      userId: user.id,
      fresh: wanted.fresh,
      dailyLimit,
    });
    if (result.kind === 'limit') {
      throw new Refused(429, `You can start ${result.limit} new tests a day. Saved results do not count.`, {
        code: 'daily_limit',
        retryAt: result.retryAt,
      });
    }
    return result;
  });

  app.get('/api/dashboard', async (request, reply) => {
    const user = await signedIn(request, reply);
    return {
      scans: store.scansFor(user.id),
      usedToday: store.startedToday(user.id),
      dailyLimit: auth.isAdmin(user) ? null : config.dailyScanLimit,
    };
  });

  // --- Admin --------------------------------------------------------------

  app.get('/api/admin', async (request, reply) => {
    await admin(request, reply);
    return { scans: store.adminScans(), sprites: store.sprites() };
  });

  app.post('/api/admin/scans/:id/retry', async (request, reply) => {
    await admin(request, reply);
    if (!store.requeue(scanId.parse(request.params).id))
      throw new Refused(409, 'Only a failed test can be tried again.');
    worker.wake();
    return { ok: true };
  });

  app.post('/api/admin/sprites/:name/reset', async (request, reply) => {
    await admin(request, reply);
    const { name } = spriteName.parse(request.params);
    const sprite = store.sprite(name);
    if (!sprite) throw new Refused(404, 'There is no such test machine.');
    if (sprite.status === 'busy') throw new Refused(409, 'It is testing something right now.');
    if (sprite.status === 'unprepared')
      throw new Refused(409, sprite.lastError ?? 'It has not been prepared.');
    await worker.repair(name);
    return { sprite: store.sprite(name) };
  });
}
