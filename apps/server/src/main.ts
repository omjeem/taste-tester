import { ConfigError, loadConfig } from '@taste/config';
import { Store } from '@taste/db';
import { createLlm, LlmError } from '@taste/llm';
import { createSandbox } from '@taste/sandbox';
import { RULES_VERSION } from '@taste/shared';
import { buildApp } from './app.ts';
import { Comparer } from './comparer.ts';
import { createKeepAwake } from './keep-awake.ts';
import { LiveUpdates } from './live.ts';
import { borrow, type Loan } from './loans.ts';
import { cached, createRegistry } from './registry.ts';
import { Scanner } from './scanner.ts';
import { Worker } from './worker.ts';

try {
  const config = loadConfig();
  const { testSprites, borrowFrom } = config.sprites;
  const llm = createLlm(config.llm);
  await llm.check().catch((error: LlmError) => {
    // A wrong model name has to be fixed. Anything else may pass, and scans also work without the model.
    if (error.code === 'no_such_model') throw error;
    console.error(`${error.message} Scans will use the rules only until it answers.`);
  });

  const store = new Store(config.databasePath, RULES_VERSION);
  const sandbox = createSandbox(config.sprites);
  const registry = cached(createRegistry());
  const live = new LiveUpdates();
  const onChange = (scanId: string) => live.publish(scanId);
  const scanner = new Scanner({ sandbox, store, registry, llm, onChange });
  const worker = new Worker({
    store,
    sandbox,
    scanner,
    comparer: new Comparer({ store, registry, onChange }),
    onChange,
    keepDirty: config.keepDirty,
    keepAwake: createKeepAwake(),
  });
  const app = await buildApp({ config, store, registry, worker, live });

  let borrowing: Promise<Loan | null> = Promise.resolve(null);
  const leaving = new AbortController();
  const stop = async () => {
    // Ctrl+C arrives twice, because npm passes it on as well. The second one must not cut the first one short.
    if (leaving.signal.aborted) return;
    // A scan that is cut off here is tried again after the next start.
    worker.stop();
    leaving.abort();
    setTimeout(() => process.exit(borrowFrom ? 1 : 0), borrowFrom ? 30_000 : 3000).unref();
    await app.close();
    const loan = await borrowing;
    if (loan) {
      const names = [...loan.checkpoints.keys()].join(', ');
      await loan.giveBack().then(
        () => console.log(`${names} went back to ${borrowFrom}.`),
        () =>
          console.error(
            `${names} could not be given back. On ${borrowFrom}: npm run sandbox:return -- ${names}`,
          ),
      );
    }
    process.exit(0);
  };
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, () => void stop());
  // When somebody closes the terminal window, nothing can be printed any more. That is no reason to crash.
  for (const output of [process.stdout, process.stderr]) output.on('error', () => {});

  // Until they are borrowed again, these Sprites belong to somebody else, whatever was saved here the last time.
  if (borrowFrom)
    for (const { name } of store.sprites()) store.setSprite(name, 'unprepared', 'It is not borrowed yet.');

  await app.listen({ port: config.port, host: '0.0.0.0' });
  console.log(`TasteTester is running at ${config.publicBaseUrl}`);
  if (borrowFrom) {
    console.log(
      `Borrowing ${testSprites.join(', ')} from ${borrowFrom}. This waits until no test runs there.`,
    );
    borrowing = borrow(borrowFrom, testSprites, leaving.signal).catch((error: Error) => {
      if (!leaving.signal.aborted)
        console.error(`${error.message} New tests cannot start here, but saved results work.`);
      return null;
    });
  }
  const loan = await borrowing;
  for (const [name, checkpoint] of loan?.checkpoints ?? []) store.setCleanCheckpoint(name, checkpoint);
  // Without the loan these Sprites belong to somebody else, so none is used.
  await worker.start(borrowFrom && !loan ? [] : testSprites);
  if (loan) console.log('New tests can start.');
} catch (error) {
  const busyPort = (error as NodeJS.ErrnoException).code === 'EADDRINUSE';
  if (busyPort)
    console.error('Another program already uses this port. Stop it, or set PORT to another number.');
  else console.error(error instanceof ConfigError || error instanceof LlmError ? error.message : error);
  process.exit(1);
}
