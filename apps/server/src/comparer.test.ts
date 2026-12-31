import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Store } from '@taste/db';
import type { Command, Recording } from '@taste/sandbox';
import { Comparer } from './comparer.ts';
import { fakeSandbox, recording } from './fake-sandbox.ts';
import { type PackageInfo, RegistryError } from './registry.ts';
import { Scanner } from './scanner.ts';
import { Worker } from './worker.ts';

type World = {
  /** What a version does while it is installed and used. */
  play?: (version: string, command: Command) => Recording;
  gone?: boolean;
};
const OLD = '1.0.0';
const NEW = '2.0.0';
const installs = (command: Command) => command.name.startsWith('install');
/** The new version runs an install script. The old one did not. */
const addsScript = (version: string, command: Command) =>
  recording(installs(command) ? (version === NEW ? 'install-esbuild' : 'install-ms') : 'import-ms');

/** The real queue, scanner, rules, comparer and database. Only npm and the Sprite are pretend. */
function setup({ play = addsScript, gone = false }: World = {}) {
  const store = new Store(':memory:', 1);
  store.setCleanCheckpoint('taste-test-1', 'clean-1');
  let version = '';
  const { sandbox, log } = fakeSandbox({
    play: (command) => {
      if (installs(command)) version = /@(\d\S*)$/.exec(command.argv.at(-1) ?? '')?.[1] ?? '';
      log.push(`${version} ${installs(command) ? 'install' : 'use'}`);
      return play(version, command);
    },
  });
  const find = async ({ name, wanted }: { name: string; wanted: string }): Promise<PackageInfo> => {
    if (gone && wanted === OLD) throw new RegistryError('not_found', 'x');
    return {
      name,
      version: wanted,
      description: null,
      readme: null,
      publishedAt: null,
      firstPublishedAt: null,
      olderVersion: wanted === NEW ? OLD : null,
      installScripts: [],
      commands: [],
      demo: false,
    };
  };
  const changed: string[] = [];
  const onChange = (id: string) => void changed.push(id);
  const parts = { store, registry: { find }, onChange, log: () => {} };
  const scanner = new Scanner({ ...parts, sandbox, llm: null });
  const keepAwake = { hold() {}, release() {} };
  const start = () =>
    new Worker({ ...parts, sandbox, scanner, comparer: new Comparer(parts), keepDirty: false, keepAwake });
  const worker = start();
  const test = async (wanted: string) => {
    const info = await find({ name: 'thing', wanted });
    const asked = store.requestScan({ ...info, package: info.name, fresh: true, by: null });
    assert.ok(asked.kind === 'created');
    worker.wake();
    await worker.idle();
    return store.report(asked.scan.id);
  };
  return { store, worker, test, start, log, changed };
}
const versions = (log: string[]) => log.filter((line) => /^\d/.test(line)).map((line) => line.split(' ')[0]);

test('tests the older version as well, and says what is new', async () => {
  const { store, test: run, log, changed } = setup();
  const report = await run(NEW);
  assert.deepEqual(report?.comparison, {
    version: OLD,
    state: 'done',
    news: ['Runs a script on install'],
    lines: report?.evidence.filter((line) => line.tag).map((line) => line.id),
    only: null,
  });
  assert.deepEqual(
    [report?.verdict, report?.installVerdict, report?.usageVerdict],
    ['yellow', 'yellow', 'green'],
    'an install script alone is nothing special, but a new one is a reason to ask',
  );
  assert.match(report?.summary ?? '', /^Does this fit/);
  assert.equal(changed.at(-1), report?.id, 'an open page hears about it');

  const older = store.latest('thing', OLD);
  assert.deepEqual(store.report(older?.id ?? '')?.comparedFor, { id: report?.id, version: NEW });
  assert.equal(store.packages({ page: 1, pageSize: 9 }).total, 1, 'only the version that somebody asked for');
  assert.deepEqual([...new Set(versions(log))], [NEW, OLD]);
});

test('says so when an older version always did the same', async () => {
  const { test: run, log } = setup({
    play: (_version, command) => recording(installs(command) ? 'install-esbuild' : 'import-ms'),
  });
  const first = await run(NEW);
  assert.deepEqual([first?.comparison?.state, first?.comparison?.news], ['done', []]);
  assert.equal(first?.verdict, 'green', 'it stays what it was');

  log.length = 0;
  const second = await run(NEW);
  assert.deepEqual([second?.comparison?.state, second?.comparison?.news], ['done', []]);
  assert.deepEqual([...new Set(versions(log))], [NEW], 'the saved result of the older version is enough');
});

test('a saved result is enough for the install, but not for what looks new in the use', async () => {
  const install = setup();
  await install.test(OLD);
  install.log.length = 0;
  assert.deepEqual((await install.test(NEW))?.comparison?.news, ['Runs a script on install']);
  assert.deepEqual([...new Set(versions(install.log))], [NEW], 'an install does not depend on scripts');

  // The first test of the older version did not try the part that steals. The same scripts do.
  let testsOfOld = 0;
  const use = setup({
    play: (version, command) => {
      if (installs(command)) {
        if (version === OLD) testsOfOld++;
        return recording('install-ms');
      }
      return recording(version === OLD && testsOfOld === 1 ? 'import-ms' : 'usage-demo');
    },
  });
  await use.test(OLD);
  use.log.length = 0;
  const report = await use.test(NEW);
  assert.deepEqual(report?.comparison?.news, [], 'it only looked new');
  assert.deepEqual([...new Set(versions(use.log))], [NEW, OLD]);
});

test('nothing is compared without tags, or when there is no older version', async () => {
  const { test: run, log } = setup({
    play: (_version, command) => recording(installs(command) ? 'install-ms' : 'import-ms'),
  });
  assert.equal((await run(NEW))?.comparison, null);
  assert.deepEqual([...new Set(versions(log))], [NEW]);
  const alone = setup({
    play: (_version, command) => recording(installs(command) ? 'install-esbuild' : 'import-ms'),
  });
  assert.equal((await alone.test(OLD))?.comparison, null);
});

test('an older version that cannot be tested leaves the result as it was', async () => {
  const broken = setup({
    play: (version, command) =>
      version === OLD ? recording('install-ms', { exitCode: 1, stderr: '' }) : addsScript(version, command),
  });
  const gone = setup({ gone: true });
  for (const { test: run, store } of [broken, gone]) {
    const report = await run(NEW);
    assert.deepEqual([report?.comparison?.state, report?.comparison?.news], ['failed', []]);
    assert.equal(report?.verdict, 'green');
    assert.equal(store.runningOrQueued(), 0, 'it is not tried forever');
  }
});

test('goes on after a restart', async () => {
  const { store, test: run, start } = setup();
  const report = await run(NEW);
  const id = report?.id ?? '';
  // As if the server had stopped right after the newer version was saved.
  const raised = {
    ...report,
    verdict: 'green',
    installVerdict: 'green',
    usageVerdict: 'green',
    summary: 'x',
  } as const;
  store.saveComparison(id, { version: OLD, state: 'running', news: [], lines: [], only: null }, raised);
  assert.deepEqual(store.waitingToCompare(), [id]);
  const again = start();
  await again.start();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await again.idle();
  assert.deepEqual(store.report(id)?.comparison?.news, ['Runs a script on install']);
});
