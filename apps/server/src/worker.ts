import type { SpriteRow, Store } from '@taste/db';
import { type Sandbox, SandboxError } from '@taste/sandbox';
import type { ScanReport } from '@taste/shared';
import type { Comparer } from './comparer.ts';
import { RegistryError } from './registry.ts';
import { type Scanner, ScanProblem } from './scanner.ts';

export type WorkerParts = {
  store: Store;
  sandbox: Sandbox;
  scanner: Scanner;
  /** Without it no version is compared with an older one. */
  comparer?: Comparer;
  onChange: (scanId: string) => void;
  /** Debug only: leave the Sprite as it is after a scan. */
  keepDirty: boolean;
  keepAwake: KeepAwake;
  log?: (message: string) => void;
};
/** Keeps the machine we run on awake while there is work, because an idle Sprite goes to sleep. */
export type KeepAwake = { hold(): void; release(): void };

const MOST_ATTEMPTS = 2;
/** Most problems of a test machine pass by themselves within a few minutes. */
const REPAIR_AFTER_MS = 3 * 60 * 1000;

/** Takes scans from the queue, one for each free test Sprite, and always cleans up after them. */
export class Worker {
  readonly #parts: WorkerParts;
  readonly #running = new Set<Promise<void>>();
  #stopped = false;
  #timer: NodeJS.Timeout | null = null;

  constructor(parts: WorkerParts) {
    this.#parts = parts;
  }

  /** Repairs what an earlier stop left behind, then starts working. `sprites` are the ones we may use. */
  async start(sprites?: string[]): Promise<void> {
    const { store, sandbox } = this.#parts;
    if (sprites) store.addSprites(sprites);
    for (const sprite of store.sprites()) {
      if (sprites && !sprites.includes(sprite.name)) {
        store.setSprite(sprite.name, 'unprepared', 'It is not listed in TEST_SPRITES.');
      } else if (store.isLent(sprite.name)) {
        this.#log(`${sprite.name} is lent. To get it back: npm run sandbox:return -- ${sprite.name}`);
      } else if (sprite.cleanCheckpointId && !sandbox.isCurrent(sprite.cleanCheckpointId)) {
        const why = `It was set up by older scripts. Run: npm run sandbox:prepare -- ${sprite.name}`;
        store.setSprite(sprite.name, 'unprepared', why);
        this.#log(`${sprite.name} is not used. ${why}`);
      } else if (sprite.cleanCheckpointId && sprite.status === 'unprepared') {
        // It was left out of the settings for a while, so it is cleaned below before anything runs on it.
        store.setSprite(sprite.name, 'broken', 'It was not used for a while.');
      }
    }
    store.adoptWaiting();
    for (const { id, attempts } of store.interrupted()) {
      if (attempts >= MOST_ATTEMPTS || !store.requeue(id)) {
        store.failScan(id, 'The server stopped while this was being tested.');
      }
    }
    const dirty = store.sprites().filter((sprite) => sprite.status === 'busy' || sprite.status === 'broken');
    await Promise.all(dirty.map((sprite) => this.#clean(sprite)));
    this.wake();
    void this.#parts.comparer?.resume().then(() => this.wake());
    this.#timer = setInterval(() => void this.repairBroken(), REPAIR_AFTER_MS);
    this.#timer.unref();
  }

  /** Tries broken Sprites again while scans are waiting. One is only used after it is proven clean. */
  async repairBroken(now = Date.now()): Promise<void> {
    const { store } = this.#parts;
    if (this.#stopped || store.runningOrQueued() === 0) return;
    const broken = store
      .sprites()
      .filter((s) => s.status === 'broken' && now - s.updatedAt >= REPAIR_AFTER_MS);
    await Promise.all(broken.map((sprite) => this.#clean(sprite)));
    if (broken.length > 0) this.wake();
  }

  /** Looks for work. Call it whenever a scan was added or a Sprite became free. */
  wake(): void {
    if (this.#stopped) return;
    for (let next = this.#parts.store.claimNext(); next; next = this.#parts.store.claimNext()) {
      const job = this.#work(next.scan, next.sprite).finally(() => {
        this.#running.delete(job);
        if (this.#running.size === 0) this.#parts.keepAwake.release();
        this.wake();
      });
      this.#running.add(job);
    }
  }

  /** Resolves when nothing is running any more. */
  async idle(): Promise<void> {
    while (this.#running.size > 0) await Promise.all(this.#running);
  }

  stop(): void {
    this.#stopped = true;
    if (this.#timer) clearInterval(this.#timer);
  }

  async #work(scan: ScanReport, sprite: SpriteRow): Promise<void> {
    const { store, scanner, onChange, keepAwake } = this.#parts;
    keepAwake.hold();
    onChange(scan.id);
    try {
      await scanner.scan(scan, sprite);
    } catch (error) {
      this.#log(`Scan ${scan.id} did not finish: ${(error as Error).message}`);
      store.failScan(scan.id, publicMessage(error));
      onChange(scan.id);
    }
    // The result is saved by now. Whatever happened, the Sprite is cleaned before anything else runs on it.
    await Promise.all([this.#clean(sprite), this.#parts.comparer?.after(scan.id)]);
  }

  async #clean(sprite: SpriteRow): Promise<void> {
    const { store, sandbox, keepDirty } = this.#parts;
    if (!sprite.cleanCheckpointId) {
      store.setSprite(sprite.name, 'unprepared', 'Run: npm run sandbox:prepare');
      return;
    }
    try {
      if (!keepDirty) await sandbox.reset(sprite.name, sprite.cleanCheckpointId);
      store.setSprite(sprite.name, 'free');
      await sandbox.sleep(sprite.name).catch(() => {}); // It falls asleep by itself a little later.
    } catch (error) {
      this.#log(`${sprite.name} could not be reset: ${(error as Error).message}`);
      store.setSprite(sprite.name, 'broken', (error as Error).message.slice(0, 300));
    }
  }

  #log(message: string): void {
    (this.#parts.log ?? console.error)(message);
  }
}

/** Our own problems are explained to users in general words. The details are in the server's log. */
function publicMessage(error: unknown): string {
  if (error instanceof ScanProblem || error instanceof RegistryError) return error.message;
  if (error instanceof SandboxError)
    return 'The test machine had a problem. This says nothing about the package.';
  return 'Something went wrong on our side. This says nothing about the package.';
}
