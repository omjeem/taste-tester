import type { Store } from '@taste/db';
import { NO_FACTS, type PackageFacts } from '@taste/shared';
import { DEMO_NAME, type Registry, RegistryError } from './registry.ts';

const FRESH_FOR_MS = 24 * 60 * 60 * 1000;

/**
 * How much a package is used, and since when it exists. Answers are saved, so npm is asked about each package once a day
 * at most, however many people look at it.
 */
export function createFacts(
  store: Store,
  registry: Registry,
  now: () => number = Date.now,
): (name: string) => Promise<PackageFacts> {
  const asking = new Map<string, Promise<PackageFacts>>();

  const ask = async (name: string): Promise<PackageFacts> => {
    const known = store.facts(name);
    let complete = true;
    const failed = (error: unknown) => {
      // npm removes some packages for good. Any other failure may pass, so the next reader tries again.
      if (!(error instanceof RegistryError && error.code === 'not_found')) complete = false;
      return null;
    };
    const [weeklyDownloads, info] = await Promise.all([
      registry.downloads(name).catch(failed),
      known?.firstPublishedAt ? null : registry.find({ name, wanted: 'latest' }).catch(failed),
    ]);
    const found = { weeklyDownloads, firstPublishedAt: info?.firstPublishedAt ?? null };
    store.saveFacts(name, found, complete ? now() : 0);
    return only(store.facts(name) ?? NO_FACTS);
  };

  return async (name) => {
    if (name === DEMO_NAME) return NO_FACTS;
    const known = store.facts(name);
    if (known && now() - known.checkedAt < FRESH_FOR_MS) return only(known);
    const answer = asking.get(name) ?? ask(name).finally(() => asking.delete(name));
    asking.set(name, answer);
    return answer;
  };
}

const only = ({ weeklyDownloads, firstPublishedAt }: PackageFacts): PackageFacts => ({
  weeklyDownloads,
  firstPublishedAt,
});
