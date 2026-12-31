import type { Store } from '@taste/db';
import { type News, whatIsNew, withNews } from '@taste/rules';
import type { Registry } from './registry.ts';

export type ComparerParts = {
  store: Store;
  registry: Pick<Registry, 'find'>;
  onChange: (scanId: string) => void;
  log?: (message: string) => void;
};

/**
 * Finds out what a version does that an older one did not do. When the older version was not tested yet, it is, behind all
 * tests that visitors asked for.
 */
export class Comparer {
  readonly #parts: ComparerParts;

  constructor(parts: ComparerParts) {
    this.#parts = parts;
  }

  /** Call it after every scan, also one that failed: others may have waited for that version. */
  async after(scanId: string): Promise<void> {
    const { store } = this.#parts;
    const scan = store.report(scanId);
    if (!scan) return;
    const waiting = store.waitingToCompare({ package: scan.package, version: scan.version });
    await this.#each([scanId, ...waiting]);
  }

  /** Goes on with what was still open when the server stopped. */
  async resume(): Promise<void> {
    await this.#each(this.#parts.store.waitingToCompare());
  }

  async #each(ids: string[]): Promise<void> {
    for (const id of new Set(ids)) {
      try {
        await this.#compare(id);
      } catch (error) {
        (this.#parts.log ?? console.error)(`Scan ${id} could not be compared: ${(error as Error).message}`);
        this.#save(id, null);
      }
    }
  }

  async #compare(id: string): Promise<void> {
    const { store, registry } = this.#parts;
    const scan = store.report(id);
    if (scan?.comparison?.state !== 'running') return;
    const { version } = scan.comparison;

    const own = store.comparisonScan(id);
    if (own?.status === 'queued' || own?.status === 'running') return;
    if (own?.status === 'failed') return this.#save(id, null);

    const older = own ? store.report(own.id) : store.resultOf(scan.package, version);
    const news = older && whatIsNew(scan, older);
    if (own) return this.#save(id, news);
    // A saved result came from other scripts, so what looks new in the use of a package may only have been tried in
    // another way. Then the older version is tested again with the same scripts. An install does not depend on scripts.
    const isUse = (line: number) =>
      scan.evidence.some(({ id: same, phase }) => same === line && phase === 'usage');
    if (news && !news.only && !news.lines.some(isUse)) return this.#save(id, news);

    const info = await registry.find({ name: scan.package, wanted: version });
    store.requestComparison({ ...info, package: info.name }, id);
  }

  #save(id: string, news: News | null): void {
    const { store, onChange } = this.#parts;
    const scan = store.report(id);
    if (!scan?.comparison) return;
    const { version } = scan.comparison;
    if (news) {
      const raised = withNews(scan, news, scan.evidence);
      store.saveComparison(id, { version, state: 'done', ...news }, raised);
    } else {
      store.saveComparison(id, { version, state: 'failed', news: [], lines: [], only: null }, scan);
    }
    onChange(id);
  }
}
