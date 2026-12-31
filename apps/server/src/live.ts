import type { ServerResponse } from 'node:http';
import type { Store } from '@taste/db';
import type { ScanReport } from '@taste/shared';

/** Tells open pages when a scan changed. */
export class LiveUpdates {
  readonly #listeners = new Map<string, Set<() => void>>();

  publish(scanId: string): void {
    for (const listener of this.#listeners.get(scanId) ?? []) listener();
  }

  subscribe(scanId: string, listener: () => void): () => void {
    const all = this.#listeners.get(scanId) ?? new Set();
    this.#listeners.set(scanId, all.add(listener));
    return () => {
      all.delete(listener);
      if (all.size === 0) this.#listeners.delete(scanId);
    };
  }

  get open(): number {
    return this.#listeners.size;
  }
}

const isOver = ({ status, comparison }: ScanReport) =>
  status === 'failed' || (status === 'done' && comparison?.state !== 'running');

/**
 * Sends the whole saved state first and again after every change, so a page that reloads misses nothing.
 * Closes as soon as the scan is over: an open connection keeps our machine awake, and that costs money.
 */
export function streamReport(options: {
  raw: ServerResponse;
  store: Store;
  live: LiveUpdates;
  report: ScanReport;
  /** While a scan waits, its place in the queue changes without an update of its own. */
  checkEveryMs?: number;
}): void {
  const { raw, store, live } = options;
  let last = '';
  let pending: NodeJS.Timeout | null = null;

  const send = (report: ScanReport) => {
    const data = JSON.stringify(report);
    if (data !== last) raw.write(`event: report\ndata: ${data}\n\n`);
    last = data;
    if (isOver(report)) {
      raw.write('event: end\ndata: {}\n\n');
      close();
      raw.end();
    }
  };
  const refresh = () => {
    pending = null;
    const report = store.report(options.report.id);
    if (report && !raw.writableEnded) send(report);
  };
  // Several changes in a row become one message.
  const unsubscribe = live.subscribe(options.report.id, () => {
    pending ??= setTimeout(refresh, 150);
  });
  const timer = setInterval(() => {
    refresh();
    if (!raw.writableEnded) raw.write(': still here\n\n');
  }, options.checkEveryMs ?? 10_000);
  const close = () => {
    unsubscribe();
    clearInterval(timer);
    if (pending) clearTimeout(pending);
  };

  raw.on('close', close);
  raw.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
    'x-accel-buffering': 'no',
    'x-content-type-options': 'nosniff',
  });
  send(options.report);
}
