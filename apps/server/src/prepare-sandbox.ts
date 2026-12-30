// npm run sandbox:prepare -- taste-test-1
import { ConfigError, loadConfig } from '@taste/config';
import { Store } from '@taste/db';
import { createSandbox, SandboxError } from '@taste/sandbox';
import { RULES_VERSION } from '@taste/shared';

try {
  const config = loadConfig();
  const wanted = process.argv.slice(2);
  const unknown = wanted.filter((name) => !config.sprites.testSprites.includes(name));
  if (wanted.length === 0 || unknown.length > 0) {
    console.error(`Name one or more Sprites from TEST_SPRITES: ${config.sprites.testSprites.join(', ')}`);
    process.exit(2);
  }

  const sandbox = createSandbox(config.sprites);
  const store = new Store(config.databasePath, RULES_VERSION);
  for (const name of wanted) {
    const started = Date.now();
    console.log(`Preparing ${name}`);
    const checkpoint = await sandbox.prepare(name, (line) => console.log(line));
    store.setCleanCheckpoint(name, checkpoint);
    console.log(
      `${name} is ready. Clean checkpoint: ${checkpoint} (${Math.round((Date.now() - started) / 1000)}s)`,
    );
  }
  store.close();
} catch (error) {
  console.error(error instanceof ConfigError || error instanceof SandboxError ? error.message : error);
  process.exit(1);
}
