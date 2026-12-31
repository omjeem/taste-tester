import type { Config } from '@taste/config';
import type { LimitName, ScanLimits, SpriteStatus, Store } from '@taste/db';
import { parsePackageSpec, verdict } from '@taste/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createFacts } from './facts.ts';
import type { Guard } from './guard.ts';
import { type LiveUpdates, streamReport } from './live.ts';
import { PRESETS } from './presets.ts';
import type { PackageInfo, Registry } from './registry.ts';
import { RegistryError } from './registry.ts';
import { scrambled } from './visitors.ts';
import type { Worker } from './worker.ts';

export type ApiParts = {
  config: Config;
  store: Store;
  registry: Registry;
  worker: Pick<Worker, 'wake'>;
  live: LiveUpdates;
  guard: Guard;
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

/** The limits that are not in the settings. A deleted cookie makes a new visitor, but not a new address. */
const PER_ADDRESS_A_DAY = 30;
const UNFINISHED_AT_ONCE = 3;
const WAITING_IN_TOTAL = 20;
/** Requests that make us ask the npm registry count as ten, so one address can make 30 of them in a minute. */
const EXPENSIVE = { config: { cost: 10 } };

const PAGE_SIZE = 20;
const newScan = z.object({ package: z.string().max(400), fresh: z.boolean().default(false) });
const scanId = z.object({ id: z.string().regex(/^[a-z0-9]{10,20}$/) });
const lookup = z.object({ package: z.string().max(400) });
const onePackage = z.object({ package: z.string().max(214) });
const oneReport = z.object({ package: z.string().max(214), version: z.string().max(100) });
const packageList = z.object({
  query: z.string().max(214).optional(),
  verdict: verdict.optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

/** Everything here is open to anyone. */
export function addApi(app: FastifyInstance, parts: ApiParts): void {
  const { config, store, registry, worker, live, guard } = parts;
  const factsAbout = createFacts(store, registry);
  const limits: ScanLimits = {
    ...config.dailyScans,
    perAddress: Math.max(PER_ADDRESS_A_DAY, config.dailyScans.perVisitor),
    atOnce: UNFINISHED_AT_ONCE,
    waiting: WAITING_IN_TOTAL,
  };
  const whyNot: Record<LimitName, string> = {
    visitor: `You can start ${limits.perVisitor} new tests a day. Saved results do not count.`,
    address: 'Too many new tests were started from your network today. Saved results still work.',
    everyone: 'All visitors together have used up the new tests for today. Saved results still work.',
    at_once: `${limits.atOnce} of your tests are not finished yet. Wait for one of them first.`,
    waiting: 'Too many tests are waiting right now. Try again in a few minutes.',
    no_machine: 'No test machine is set up here, so new tests cannot start. Saved results still work.',
  };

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
    request.log.error({ err: error, method: request.method, path: request.url.split('?')[0] });
    return reply.code(500).send({ error: 'Something went wrong on our side.' });
  });

  const find = async (text: string): Promise<PackageInfo> => {
    const spec = parsePackageSpec(text);
    if (!spec.ok) throw new Refused(400, spec.error, { code: 'bad_name' });
    return registry.find(spec.value);
  };

  /** For whoever runs this server: is the database there, and can the test machines be used? */
  app.get('/api/health', async (_request, reply) => {
    const database = store.healthy();
    const testMachines: Partial<Record<SpriteStatus | 'lent', number>> = {};
    for (const { name, status } of store.sprites()) {
      const state = store.isLent(name) ? 'lent' : status;
      testMachines[state] = (testMachines[state] ?? 0) + 1;
    }
    const body = { ok: database, database, testMachines, unfinishedTests: store.runningOrQueued() };
    return reply.code(database ? 200 : 503).send(body);
  });

  // --- Reading results ----------------------------------------------------

  /** Finds the exact version and a saved result, without starting anything. */
  app.get('/api/lookup', EXPENSIVE, async (request) => {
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

  /** What npm knows about a package. Only for packages that were tested here, so nobody can keep us busy with it. */
  app.get('/api/about', async (request) => {
    const { package: name } = onePackage.parse(request.query);
    if (!store.knows(name))
      throw new Refused(404, 'That package has not been tested yet.', { code: 'not_tested' });
    return factsAbout(name);
  });

  app.get('/api/scans/:id', async (request) => {
    const report = store.report(scanId.parse(request.params).id);
    if (!report) throw new Refused(404, 'There is no such test.');
    return report;
  });

  app.get('/api/scans/:id/live', async (request, reply) => {
    const report = store.report(scanId.parse(request.params).id);
    if (!report) throw new Refused(404, 'There is no such test.');
    const close = request.address === null ? () => {} : guard.openLiveView(request.address);
    if (!close) throw new Refused(429, 'Too many live views are open from your address.');
    reply.raw.on('close', close);
    reply.hijack();
    streamReport({ raw: reply.raw, store, live, report });
  });

  app.get('/api/presets', async () => ({
    presets: PRESETS.map((preset) => {
      const { package: name, version } = preset;
      return { ...preset, latest: version ? store.latest(name, version) : store.latestOf(name) };
    }),
  }));

  // --- This visitor -------------------------------------------------------

  app.get('/api/my-tests', async ({ visitor }) => ({
    scans: store.scansFor(visitor),
    usedToday: store.startedToday(visitor),
    dailyLimit: limits.perVisitor,
  }));

  app.post('/api/scans', EXPENSIVE, async ({ body, visitor, address }) => {
    const wanted = newScan.parse(body);
    const info = await find(wanted.package);
    const result = store.requestScan({
      package: info.name,
      version: info.version,
      description: info.description,
      publishedAt: info.publishedAt,
      installScripts: info.installScripts,
      demo: info.demo,
      fresh: wanted.fresh,
      by: { visitor, address: address && scrambled(address), limits },
    });
    if (result.kind === 'limit') {
      const { which, retryAt } = result;
      const status = which === 'no_machine' ? 503 : 429;
      throw new Refused(status, whyNot[which], { code: which, ...(retryAt && { retryAt }) });
    }
    store.saveFacts(info.name, { weeklyDownloads: null, firstPublishedAt: info.firstPublishedAt });
    if (result.kind === 'created') worker.wake();
    return result;
  });
}
