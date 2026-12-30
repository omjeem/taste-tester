import { ConfigError, loadConfig } from '@taste/config';
import { Store } from '@taste/db';
import { createLlm, LlmError } from '@taste/llm';
import { createSandbox } from '@taste/sandbox';
import { RULES_VERSION } from '@taste/shared';
import { buildApp } from './app.ts';
import { createKeepAwake } from './keep-awake.ts';
import { LiveUpdates } from './live.ts';
import { cached, createRegistry } from './registry.ts';
import { Scanner } from './scanner.ts';
import { Worker } from './worker.ts';
import { createWorkos } from './workos.ts';

try {
  const config = loadConfig();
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
    onChange,
    keepDirty: config.keepDirty,
    keepAwake: createKeepAwake(),
  });
  const workos = config.login && createWorkos({ login: config.login, store });
  if (!workos) console.log('Login is off: WORKOS_API_KEY and WORKOS_COOKIE_PASSWORD are not set.');
  const app = await buildApp({ config, store, registry, worker, live, workos });

  const stop = async () => {
    // A scan that is cut off here is tried again after the next start.
    worker.stop();
    setTimeout(() => process.exit(0), 3000).unref();
    await app.close();
    process.exit(0);
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);

  await app.listen({ port: config.port, host: '0.0.0.0' });
  console.log(`TasteTester is running at ${config.publicBaseUrl}`);
  await worker.start(config.sprites.testSprites);
} catch (error) {
  const busyPort = (error as NodeJS.ErrnoException).code === 'EADDRINUSE';
  if (busyPort)
    console.error('Another program already uses this port. Stop it, or set PORT to another number.');
  else console.error(error instanceof ConfigError || error instanceof LlmError ? error.message : error);
  process.exit(1);
}
