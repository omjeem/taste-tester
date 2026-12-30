import { ConfigError, loadConfig } from '@taste/config';
import { Store } from '@taste/db';
import { RULES_VERSION } from '@taste/shared';
import { buildApp } from './app.ts';

try {
  const config = loadConfig();
  const store = new Store(config.databasePath, RULES_VERSION);
  const app = buildApp({ config, store });

  const stop = async () => {
    await app.close();
    store.close();
    process.exit(0);
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);

  await app.listen({ port: config.port, host: '0.0.0.0' });
  console.log(`TasteTester is running at ${config.publicBaseUrl}`);
} catch (error) {
  console.error(error instanceof ConfigError ? error.message : error);
  process.exit(1);
}
