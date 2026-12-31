// npm run sandbox:lend -- taste-test-2      lets another computer use a test Sprite, as soon as no test runs on it
// npm run sandbox:return -- taste-test-2    takes it back
// The app may keep running meanwhile. Another computer with BORROW_FROM in its settings does both by itself.
import { ConfigError, loadConfig } from '@taste/config';
import { Store } from '@taste/db';
import { RULES_VERSION } from '@taste/shared';
import { lend } from './loans.ts';

try {
  const [action, name = ''] = process.argv.slice(2);
  const config = loadConfig();
  if (!config.sprites.testSprites.includes(name)) {
    console.error(`Name one Sprite from TEST_SPRITES: ${config.sprites.testSprites.join(', ')}`);
    process.exit(2);
  }
  const store = new Store(config.databasePath, RULES_VERSION);
  if (action === 'lend') {
    // When the other computer goes away before it has the Sprite, writing fails. Then nobody would ever return it.
    process.stdout.on('error', () => {
      store.takeBack(name);
      process.exit(1);
    });
    const checkpoint = await lend(store, name, () => process.stdout.write('waiting\n'));
    // The other computer reads the last line.
    process.stdout.write(`${checkpoint}\n`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  } else {
    console.error(store.takeBack(name) ? `${name} is back.` : `${name} was not lent.`);
  }
  store.close();
} catch (error) {
  console.error(error instanceof ConfigError ? error.message : (error as Error).message);
  process.exit(1);
}
