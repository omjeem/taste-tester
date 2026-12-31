import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Store } from '@taste/db';
import type { Command, Recording, Sandbox } from '@taste/sandbox';
import type { ScanReport } from '@taste/shared';
import { fakeSandbox, recording } from './fake-sandbox.ts';
import type { PackageInfo } from './registry.ts';
import { Scanner } from './scanner.ts';
import { Worker } from './worker.ts';

const info = (over: Partial<PackageInfo> = {}): PackageInfo => ({
  name: 'thing',
  version: '1.0.0',
  description: null,
  readme: null,
  publishedAt: null,
  firstPublishedAt: null,
  olderVersion: null,
  installScripts: [],
  commands: [],
  demo: false,
  ...over,
});

type Options = {
  play: (command: Command) => Recording;
  package?: Partial<PackageInfo>;
  failResetAt?: number;
  version?: string;
};

/** Runs one scan through the real queue, scanner, rules and database. Only the Sprite is pretend. */
async function scan(
  options: Options,
): Promise<{ report: ScanReport; log: string[]; store: Store; changes: number }> {
  const store = new Store(':memory:', 1);
  store.setCleanCheckpoint('taste-test-1', 'clean-1');
  const pkg = info(options.package);
  const { sandbox, log } = fakeSandbox(options);
  let changes = 0;
  const onChange = () => void changes++;
  const scanner = new Scanner({ sandbox, store, registry: { find: async () => pkg }, llm: null, onChange });
  const keepAwake = { hold: () => log.push('awake'), release: () => log.push('may sleep') };
  const worker = new Worker({
    store,
    sandbox,
    scanner,
    onChange,
    keepDirty: false,
    keepAwake,
    log: () => {},
  });
  const asked = store.requestScan({
    package: pkg.name,
    version: pkg.version,
    description: pkg.description,
    publishedAt: pkg.publishedAt,
    installScripts: pkg.installScripts,
    demo: pkg.demo,
    fresh: false,
    by: null,
  });
  assert.equal(asked.kind, 'created');
  await worker.start();
  await worker.idle();
  const report = asked.kind === 'created' ? store.report(asked.scan.id) : null;
  assert.ok(report);
  return { report, log, store, changes };
}

test('scans an ordinary package from the queue to a saved result', async () => {
  const { report, log, store, changes } = await scan({
    play: (command) => recording(command.name.startsWith('install') ? 'install-ms' : 'import-ms'),
  });
  assert.deepEqual(
    [report.status, report.verdict, report.installVerdict, report.usageVerdict],
    ['done', 'green', 'green', 'green'],
  );
  assert.deepEqual(
    report.steps.map((step) => [step.phase, step.tool, step.exitCode]),
    [
      ['install', 'install', 0],
      ['usage', 'run_import', 0],
      ['usage', 'run_usage_script', 0],
    ],
  );
  assert.deepEqual([report.coverage?.total, report.coverage?.tested], [1, []]);
  assert.deepEqual(log, [
    'awake',
    'reset taste-test-1 clean-1',
    'network registry',
    'run install-1',
    'kill',
    'network none',
    'run usage-1',
    'kill',
    'write /opt/taste-loader/usage-1.mjs',
    'run usage-2',
    'kill',
    'reset taste-test-1 clean-1',
    'sleep',
    'may sleep',
  ]);
  assert.equal(store.sprite('taste-test-1')?.status, 'free');
  assert.ok(changes > 4, 'the live view hears about every step');
});

test('evidence is linked to the step where it was seen', async () => {
  const { report } = await scan({
    package: { name: 'esbuild', installScripts: ['node install.js'] },
    play: (command) => recording(command.name.startsWith('install') ? 'install-esbuild' : 'usage-demo'),
  });
  assert.deepEqual([report.installVerdict, report.usageVerdict, report.verdict], ['green', 'red', 'red']);
  assert.deepEqual(report.tags, [
    'Opens SSH keys',
    'Contacts collector.taste-demo.invalid',
    'Runs a script on install',
  ]);
  const usage = report.steps.find((step) => step.phase === 'usage');
  assert.deepEqual(
    report.evidence.map((e) => [e.phase, e.target, e.tag, e.stepId === usage?.id]).sort(),
    [
      ['install', 'node install.js', 'Runs a script on install', false],
      ['usage', 'collector.taste-demo.invalid', 'Contacts collector.taste-demo.invalid', true],
      ['usage', '~/.ssh/id_rsa', 'Opens SSH keys', true],
    ],
    'every tag leads to what was recorded',
  );
  assert.match(report.summary ?? '', /^It opened ~\/\.ssh\/id_rsa and tried to contact/);
});

test('a scan that could not finish has no verdict, keeps its evidence and is cleaned up', async () => {
  const cases: [string, Options, RegExp][] = [
    [
      'npm failed',
      {
        play: () =>
          recording('install-esbuild', {
            exitCode: 1,
            stderr: 'npm error code EBADPLATFORM\nnpm error Unsupported platform',
          }),
      },
      /could not install it here\. Unsupported platform/,
    ],
    [
      'install too slow',
      { play: () => recording('install-ms', { exitCode: null, timedOut: true }) },
      /took too long/,
    ],
    ['recording too large', { play: () => recording('install-ms', { trace: null }) }, /too large/],
    ['wrong version', { play: () => recording('install-ms'), version: '6.6.6' }, /another version/],
    [
      'sandbox trouble',
      {
        play: () => {
          throw new Error('secret details');
        },
      },
      /on our side/,
    ],
  ];
  for (const [name, options, error] of cases) {
    const { report, log, store } = await scan(options);
    assert.deepEqual(
      [report.status, report.verdict, report.installVerdict, report.tags],
      ['failed', null, null, []],
      name,
    );
    assert.match(report.error ?? '', error, name);
    assert.doesNotMatch(report.error ?? '', /secret details/);
    assert.equal(
      log.filter((line) => line.startsWith('reset')).length,
      2,
      `${name}: cleaned before and after`,
    );
    assert.equal(store.sprite('taste-test-1')?.status, 'free', name);
  }
  const { report } = await scan(cases[0]?.[1] as Options);
  assert.equal(report.evidence[0]?.target, 'node install.js', 'evidence from before the problem is kept');
});

test('install scripts that were skipped make the install "not tested", never green', async () => {
  const { report } = await scan({
    package: { installScripts: ['node setup.js'] },
    play: (command) => recording(command.name.startsWith('install') ? 'install-ms' : 'import-ms'),
  });
  assert.deepEqual(
    [report.status, report.installVerdict, report.verdict],
    ['done', 'not_tested', 'not_tested'],
  );
  assert.match(report.notTested.join(), /install script did not run/);
});

test('a package that cannot be loaded makes its use "not tested", never green', async () => {
  const broken = recording('import-ms', { exitCode: 1, output: '{"error":"ERR_MODULE_NOT_FOUND"}' });
  const play = (command: Command) => (command.name.startsWith('install') ? recording('install-ms') : broken);
  const { report } = await scan({ play });
  assert.deepEqual(
    [report.usageVerdict, report.verdict, report.coverage],
    ['not_tested', 'not_tested', null],
  );

  const withCommand = await scan({
    package: { commands: ['thing'] },
    play: (command) => (command.argv.includes('--help') ? recording('cli-esbuild') : play(command)),
  });
  assert.deepEqual(
    withCommand.report.steps.map((step) => step.tool),
    ['install', 'run_import', 'run_cli'],
  );
  assert.equal(withCommand.report.usageVerdict, 'green', 'its command could be tested instead');
  assert.doesNotMatch(withCommand.report.summary ?? '', /loading/, 'loading it is exactly what did not work');
  assert.match(withCommand.report.notTested.join(), /only its command was tried/);
});

test('a Sprite that cannot be reset is not used again', async () => {
  const before = await scan({ play: () => recording('install-ms'), failResetAt: 1 });
  assert.equal(before.report.status, 'failed');
  assert.equal(
    before.log.some((line) => line.startsWith('run')),
    false,
    'nothing ran on a Sprite that was not clean',
  );

  const after = await scan({
    play: (c) => recording(c.name.startsWith('install') ? 'install-ms' : 'import-ms'),
    failResetAt: 2,
  });
  assert.equal(after.report.status, 'done', 'the result was already complete');
  assert.equal(after.store.sprite('taste-test-1')?.status, 'broken');
  assert.equal(after.store.claimNext(), null);
});

test('every prepared Sprite tests its own package at the same time', async () => {
  /** Tests four packages and returns how many of them were tested at the same moment. */
  const testFour = async (prepared: string[]) => {
    const store = new Store(':memory:', 1);
    for (const name of prepared) store.setCleanCheckpoint(name, 'clean-1');
    const { sandbox } = fakeSandbox({
      play: (command) => recording(command.name.startsWith('install') ? 'install-ms' : 'import-ms'),
    });
    const inUse = new Set<string>();
    let most = 0;
    const slow: Sandbox = {
      ...sandbox,
      run: async (sprite, command) => {
        assert.ok(!inUse.has(sprite), 'one Sprite never runs two packages');
        inUse.add(sprite);
        most = Math.max(most, inUse.size);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inUse.delete(sprite);
        return sandbox.run(sprite, command);
      },
    };
    const registry = { find: async ({ name }: { name: string }) => info({ name }) };
    const onChange = () => {};
    const scanner = new Scanner({ sandbox: slow, store, registry, llm: null, onChange });
    const keepAwake = { hold() {}, release() {} };
    const worker = new Worker({
      store,
      sandbox: slow,
      scanner,
      onChange,
      keepDirty: false,
      keepAwake,
      log: () => {},
    });
    for (const name of ['a', 'b', 'c', 'd']) {
      const { version, description, publishedAt, installScripts, demo } = info();
      const details = { package: name, version, description, publishedAt, installScripts, demo };
      store.requestScan({ ...details, fresh: false, by: null });
    }
    await worker.start(['taste-test-1', 'taste-test-2']);
    await worker.idle();
    assert.equal(store.packages({ page: 1, pageSize: 9 }).total, 4, 'all of them are finished');
    return most;
  };
  assert.equal(await testFour(['taste-test-1']), 1, 'a Sprite that was not prepared is left alone');
  assert.equal(await testFour(['taste-test-1', 'taste-test-2']), 2);
});

test('after a restart, interrupted scans are tried once more and Sprites are cleaned', async () => {
  const { sandbox, log } = fakeSandbox({
    play: (c) => recording(c.name.startsWith('install') ? 'install-ms' : 'import-ms'),
  });
  const store = new Store(':memory:', 1);
  store.setCleanCheckpoint('taste-test-1', 'clean-1');
  const base = { version: '1.0.0', description: null, publishedAt: null, installScripts: [], demo: false };
  const asked = store.requestScan({
    ...base,
    package: 'thing',
    fresh: false,
    by: null,
  });
  store.claimNext(); // The server stops here, in the middle of the scan.

  const onChange = () => {};
  const scanner = new Scanner({
    sandbox,
    store,
    registry: { find: async () => info() },
    llm: null,
    onChange,
  });
  const keepAwake = { hold() {}, release() {} };
  const start = () =>
    new Worker({ store, sandbox, scanner, onChange, keepDirty: false, keepAwake, log() {} });
  const first = start();
  await first.start();
  assert.equal(log[0], 'reset taste-test-1 clean-1');
  await first.idle();
  const id = asked.kind === 'created' ? asked.scan.id : '';
  assert.equal(store.report(id)?.status, 'done');

  store.requestScan({
    ...base,
    package: 'crasher',
    fresh: false,
    by: null,
  });
  store.claimNext();
  for (const { id: stuck } of store.interrupted()) store.requeue(stuck);
  store.setSprite('taste-test-1', 'free');
  const crasher = store.claimNext()?.scan.id ?? '';
  await start().start();
  assert.equal(store.report(crasher)?.status, 'failed', 'it is not tried a third time');
});

test('a broken Sprite is tried again later, but only while a scan is waiting', async () => {
  const { sandbox, log } = fakeSandbox({
    play: (c) => recording(c.name.startsWith('install') ? 'install-ms' : 'import-ms'),
  });
  const store = new Store(':memory:', 1);
  store.setCleanCheckpoint('taste-test-1', 'clean-1');
  store.setSprite('taste-test-1', 'broken', 'the API was busy');
  const onChange = () => {};
  const scanner = new Scanner({
    sandbox,
    store,
    registry: { find: async () => info() },
    llm: null,
    onChange,
  });
  const worker = new Worker({
    store,
    sandbox,
    scanner,
    onChange,
    keepDirty: false,
    keepAwake: { hold() {}, release() {} },
    log() {},
  });
  const later = Date.now() + 10 * 60_000;
  await worker.repairBroken(later);
  assert.deepEqual(log, [], 'nothing is waiting, so it may sleep');

  const base = { version: '1.0.0', description: null, publishedAt: null, installScripts: [], demo: false };
  const asked = store.requestScan({
    ...base,
    package: 'thing',
    fresh: false,
    by: null,
  });
  await worker.repairBroken();
  assert.deepEqual(log, [], 'it broke only a moment ago');
  await worker.repairBroken(later);
  await worker.idle();
  assert.equal(store.report(asked.kind === 'created' ? asked.scan.id : '')?.status, 'done');
});

test('a Sprite that was left out for a while is cleaned before it is used again, a lent one is left alone', async () => {
  const { sandbox, log } = fakeSandbox({ play: () => recording('install-ms') });
  const store = new Store(':memory:', 1);
  for (const name of ['taste-test-1', 'taste-test-2']) store.setCleanCheckpoint(name, 'clean-1');
  const onChange = () => {};
  const scanner = new Scanner({
    sandbox,
    store,
    registry: { find: async () => info() },
    llm: null,
    onChange,
  });
  const keepAwake = { hold() {}, release() {} };
  const start = (sprites: string[]) =>
    new Worker({ store, sandbox, scanner, onChange, keepDirty: false, keepAwake, log() {} }).start(sprites);
  const states = () => store.sprites().map((sprite) => sprite.status);

  await start(['taste-test-1']);
  assert.deepEqual(states(), ['free', 'unprepared']);
  assert.deepEqual(log, []);
  await start(['taste-test-1', 'taste-test-2']);
  assert.deepEqual(states(), ['free', 'free']);
  assert.deepEqual(log, ['reset taste-test-2 clean-1', 'sleep']);

  log.length = 0;
  assert.equal(store.lend('taste-test-2'), 'clean-1');
  await start(['taste-test-1', 'taste-test-2']);
  assert.deepEqual([states(), log], [['free', 'unprepared'], []], 'also after a restart');
});
