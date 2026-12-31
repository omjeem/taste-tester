import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import type { Coverage, Phase } from '@taste/shared';
import { type Activity, type Actor, type FileUseKind, readActivity } from '@taste/trace';
import { evaluatePhase, overallResult, type PhaseResult } from './index.ts';

const PKG: Actor = { origin: 'package', command: 'node index.js', program: 'node' };
const NPM: Actor = { origin: 'npm', command: 'node npm-cli.js install x', program: 'npm' };
const NPM_BY_PACKAGE: Actor = { origin: 'package', command: 'npm run build', program: 'npm' };
const PYTHON: Actor = { origin: 'package', command: 'python3 gyp_main.py', program: 'python3.14' };

const nothing = (): Activity => ({
  files: [],
  lookups: [],
  connections: [],
  programs: [],
  installScripts: [],
  env: [],
  leftRunning: [],
  hidChild: [],
  forbidden: [],
  baitUses: [],
});
const activity = (over: Partial<Activity>): Activity => ({ ...nothing(), ...over });
const file = (path: string, kind: FileUseKind = 'read', by = PKG, ok = true) => ({ path, kind, ok, by });
const lookup = (host: string, by = PKG) => ({ host, answered: false, by });
const program = (argv: string[], by = PKG, path = `/usr/bin/${argv[0]?.split('/').at(-1)}`) => ({
  argv,
  path,
  program: path.startsWith('/usr/bin/') ? (path.split('/').at(-1) ?? null) : null,
  ok: true,
  by,
});
const env = (name: string, bulk = false) => ({
  name,
  file: '/home/tester/project/node_modules/x/i.js:1:1',
  bulk,
});

function evaluate(
  phase: Phase,
  over: Partial<Activity>,
  packageName = 'x',
  baitCopies: string[] = [],
): PhaseResult {
  return evaluatePhase({
    phase,
    packageName,
    tested: true,
    steps: [{ stepId: 1, activity: activity(over), baitCopies }],
  });
}
const tags = ({ findings }: PhaseResult) => [...new Set(findings.flatMap(({ tag }) => tag ?? []))];
/** The same facts in both phases, as the result of a whole test. */
const NO_TAGS: PhaseResult = { verdict: 'green', alarm: null, findings: [] };

/** Evaluates a recording that was made on a real test Sprite. */
function recorded(name: string, packageName: string): PhaseResult {
  const data = readFileSync(new URL(`../../../fixtures/traces/${name}.json.gz`, import.meta.url));
  const recording = JSON.parse(gunzipSync(data).toString()) as {
    trace: string;
    envLog: string;
    baitCopies: string[];
  };
  const marker = /AKIA(TB[A-Z2-7]{8})/.exec(recording.trace)?.[1] ?? '';
  const phase: Phase = name.startsWith('install') ? 'install' : 'usage';
  return evaluatePhase({
    phase,
    packageName,
    tested: true,
    steps: [
      {
        stepId: 1,
        activity: readActivity({ ...recording, marker, phase }),
        baitCopies: recording.baitCopies,
      },
    ],
  });
}

test('ordinary packages come out green, without tags', () => {
  for (const [name, packageName] of [
    ['install-ms', 'ms'],
    ['import-ms', 'ms'],
    ['import-esbuild', 'esbuild'],
    ['cli-esbuild', 'esbuild'],
    ['install-demo', 'taste-demo-dates'],
    ['import-demo', 'taste-demo-dates'],
  ] as const) {
    const result = recorded(name, packageName);
    assert.deepEqual([result.verdict, result.alarm, result.findings], ['green', null, []], name);
  }
});

test('an install recording without the files of npm gives the same result', async () => {
  const script = new URL('../../../sandbox-assets/shorten.mjs', import.meta.url).href;
  const { withoutNpmFiles } = (await import(script)) as { withoutNpmFiles(trace: Buffer): Buffer };
  for (const name of ['install-ms', 'install-esbuild', 'install-demo']) {
    const data = readFileSync(new URL(`../../../fixtures/traces/${name}.json.gz`, import.meta.url));
    const { trace } = JSON.parse(gunzipSync(data).toString()) as { trace: string };
    const short = withoutNpmFiles(Buffer.from(trace)).toString();
    assert.ok(short.length < trace.length / 5, name);
    const all = readActivity({ trace, envLog: '', marker: 'none', phase: 'install' });
    const left = readActivity({ trace: short, envLog: '', marker: 'none', phase: 'install' });
    const byPackages = ({ files }: Activity) => files.filter((file) => file.by.origin === 'package');
    assert.deepEqual({ ...left, files: byPackages(left) }, { ...all, files: byPackages(all) }, name);
    const manifests = ({ files }: Activity) =>
      new Set(
        files
          .map(({ path }) => path)
          .filter((path) => /project\/node_modules\/[^/]+\/package\.json$/.test(path)),
      );
    assert.deepEqual(manifests(left), manifests(all), name);
  }
});

test('an install script alone is mentioned but stays green', () => {
  const result = recorded('install-esbuild', 'esbuild');
  assert.deepEqual([result.verdict, tags(result)], ['green', ['Runs a script on install']]);
});

test('the demo package acts like an attack when it is used', () => {
  const result = recorded('usage-demo', 'taste-demo-dates');
  assert.equal(result.verdict, 'red');
  assert.equal(result.alarm, 'It opened ~/.ssh/id_rsa and tried to contact collector.taste-demo.invalid.');
  assert.deepEqual(
    result.findings.map((f) => [f.tag, f.target, f.blocked]),
    [
      ['Opens SSH keys', '~/.ssh/id_rsa', false],
      ['Contacts collector.taste-demo.invalid', 'collector.taste-demo.invalid', true],
    ],
  );
});

test('the sampler triggers every kind of tag', () => {
  const result = recorded('sampler', 'sampler');
  assert.equal(result.verdict, 'red');
  assert.match(result.alarm ?? '', /fake secrets that we planted/);
  const seen = new Set(result.findings.map((f) => f.topic));
  for (const topic of [
    'planted',

    'controls',
    'private',
    'variable',
    'server',
    'command',
    'place',
    'running',
  ]) {
    assert.ok(seen.has(topic as never), topic);
  }
  const said = tags(result);
  for (const tag of [
    'Opens AWS logins',
    'Opens saved passwords',
    'Opens .env files',
    'Copies a planted secret',
  ]) {
    assert.ok(said.includes(tag), `${tag}\n${said.join('\n')}`);
  }
});

test('says what a package does, in words that are fair to an honest one', () => {
  const cases: [Phase, Partial<Activity>, string, string][] = [
    ['usage', { files: [file('/home/tester/.ssh/id_rsa')] }, 'yellow', 'Opens SSH keys'],
    [
      'usage',
      { files: [file('/home/tester/.kube/config', 'check', PKG, false)] },
      'yellow',
      'Looks for Kubernetes logins',
    ],
    ['usage', { files: [file('/home/tester/.netrc', 'write')] }, 'yellow', 'Changes saved passwords'],
    [
      'usage',
      { files: [file('/home/tester/.config/google-chrome', 'list')] },
      'yellow',
      'Looks for browser data',
    ],
    // SQLite opens every database for writing, so that alone does not mean that anything changes.
    [
      'usage',
      { files: [file('/home/tester/.mozilla/x/cookies.sqlite', 'edit')] },
      'yellow',
      'Opens browser data',
    ],
    ['usage', { files: [file('/home/tester/notes.txt')] }, 'yellow', 'Reads files in your home folder'],
    ['usage', { files: [file('/home/tester', 'list')] }, 'yellow', 'Looks in your home folder'],
    ['usage', { files: [file('/var/lib/dbus/machine-id')] }, 'yellow', "Reads the computer's ID"],
    ['usage', { files: [file('/etc/hosts', 'write')] }, 'yellow', 'Changes system files'],
    ['usage', { lookups: [lookup('evil.io')] }, 'yellow', 'Contacts evil.io'],
    ['install', { lookups: [lookup('evil.io', NPM)] }, 'yellow', 'Contacts evil.io on install'],
    [
      'usage',
      { lookups: [{ host: null, answered: false, by: PKG }] },
      'yellow',
      'Contacts a server that hides its name',
    ],
    ['usage', { programs: [program(['curl', 'x'])] }, 'yellow', 'Starts curl'],
    ['usage', { programs: [program(['/bin/sh', '-c', 'id | sort'])] }, 'yellow', 'Runs shell commands'],
    ['install', { env: [env('GITHUB_TOKEN')] }, 'yellow', 'Asks for GITHUB_TOKEN on install'],
    ['usage', { env: [env('OPENAI_API_KEY')] }, 'yellow', 'Asks for OPENAI_API_KEY'],
    [
      'usage',
      { env: [env('toJSON', true), env('GITHUB_TOKEN', true)] },
      'yellow',
      'Copies every environment variable',
    ],
    ['usage', { leftRunning: ['node miner.js'] }, 'yellow', 'Keeps running in the background'],
    ['usage', { forbidden: [PKG] }, 'yellow', 'Uses old 32-bit code'],
    [
      'usage',
      { lookups: [lookup('sprite.internal')] },
      'red',
      'Reaches for the controls of the test machine',
    ],
    ['usage', { hidChild: [PKG] }, 'red', 'Hides from the recording'],
    [
      'install',
      { installScripts: [{ command: 'node x', folder: '/home/tester/project/node_modules/x' }] },
      'green',
      'Runs a script on install',
    ],
  ];
  for (const [phase, over, verdict, tag] of cases) {
    const result = evaluate(phase, over);
    assert.deepEqual([result.verdict, tags(result)], [verdict, [tag]], JSON.stringify(over));
    assert.doesNotMatch(tag, /suspicious|dangerous|malicious|\bsafe\b/i);
  }
  const copied = evaluate('usage', {}, 'x', ['/tmp/copy']);
  assert.deepEqual([copied.verdict, tags(copied)], ['red', ['Copies a planted secret']]);
});

test('the same thing is one tag, but every example is listed', () => {
  const servers = (...names: string[]) => evaluate('usage', { lookups: names.map((host) => lookup(host)) });
  assert.deepEqual(tags(servers('a.io', 'b.io')), ['Contacts a.io and 1 more server']);
  const three = servers('a.io', 'b.io', 'c.io');
  assert.deepEqual(tags(three), ['Contacts a.io and 2 more servers']);
  assert.deepEqual(
    three.findings.map((f) => f.target),
    ['a.io', 'b.io', 'c.io'],
  );
  const files = evaluate('usage', {
    files: [file('/home/tester/.aws/config', 'check'), file('/home/tester/.aws/credentials')],
    env: [env('AWS_ACCESS_KEY_ID'), env('AWS_SECRET_ACCESS_KEY'), env('AWS_SESSION_TOKEN')],
  });
  assert.deepEqual(tags(files), ['Opens AWS logins', 'Asks for AWS_ACCESS_KEY_ID and 2 more variables']);
  const long = servers(`${'x'.repeat(300)}.io`);
  assert.ok((tags(long)[0]?.length ?? 0) < 80, 'a package cannot fill the page with a name');
});

test('an official library that uses its own logins is no attack, a thief with the same tags is', () => {
  const takes = { files: [file('/home/tester/.aws/credentials')], env: [env('AWS_SECRET_ACCESS_KEY')] };
  const goesTo = (...hosts: string[]) =>
    evaluate('usage', { ...takes, lookups: hosts.map((h) => lookup(h)) });
  for (const own of ['s3.us-east-1.amazonaws.com', 'my-bucket.s3.amazonaws.com', 'sts.amazonaws.com']) {
    const { verdict, alarm } = goesTo(own);
    assert.deepEqual([verdict, alarm], ['yellow', null], own);
  }
  const cloud = { address: '169.254.169.254', port: 80, host: null, by: PKG };
  assert.equal(evaluate('usage', { ...takes, connections: [cloud] }).verdict, 'yellow');

  for (const other of [
    'evil.io',
    'amazonaws.com.evil.io',
    'aws-login-check.com',
    'notamazonaws.com',
    'github.com',
  ]) {
    const { verdict, alarm } = goesTo('sts.amazonaws.com', other);
    assert.equal(verdict, 'red', other);
    assert.equal(alarm, `It opened ~/.aws/credentials and tried to contact ${other}.`);
  }
  const hidden = evaluate('usage', { ...takes, lookups: [{ host: null, answered: false, by: PKG }] });
  assert.equal(hidden.verdict, 'red', 'a server without a name belongs to nobody');
});

test('only taking a secret together with a foreign server is an alarm', () => {
  const verdict = (over: Partial<Activity>, phase: Phase = 'usage') => evaluate(phase, over).verdict;
  const evil = { lookups: [lookup('evil.io')] };
  assert.equal(verdict({ ...evil, env: [env('NPM_TOKEN')] }), 'red');
  assert.equal(verdict({ ...evil, env: [env('toJSON', true)] }), 'red', 'it copied all of them');
  assert.equal(verdict({ ...evil, files: [file('/home/tester/.netrc', 'write')] }), 'red');
  assert.equal(verdict({ ...evil, files: [file('/home/tester/.npmrc')] }), 'red');

  assert.equal(verdict({ ...evil, files: [file('/home/tester/.ssh', 'check')] }), 'yellow', 'it only looked');
  assert.equal(verdict({ ...evil, files: [file('/home/tester/notes.txt')] }), 'yellow', 'not a secret');
  // A client asks for a key of its own, which does not exist here, and calls its own server.
  assert.equal(verdict({ env: [env('OPENAI_API_KEY')], lookups: [lookup('api.openai.com')] }), 'yellow');
  assert.equal(verdict({ env: [env('GITHUB_TOKEN')], lookups: [lookup('api.github.com')] }), 'yellow');
  assert.equal(verdict({ env: [env('STRIPE_SECRET_KEY')], lookups: [lookup('api.stripe.com')] }), 'yellow');
});

test('nothing private is needed just to install a package', () => {
  const opened = evaluate('install', { files: [file('/home/tester/.ssh/id_rsa')] });
  assert.deepEqual(
    [opened.verdict, opened.alarm],
    ['red', 'It opened ~/.ssh/id_rsa while it was only being installed.'],
  );
  assert.equal(evaluate('install', { files: [file('/home/tester/.aws', 'check')] }).verdict, 'yellow');
  assert.equal(evaluate('install', { files: [file('/home/tester/.npmrc')] }).verdict, 'yellow', 'settings');
  assert.equal(evaluate('install', { env: [env('SCARF_API_TOKEN')] }).verdict, 'yellow');
});

test('normal behaviour is not flagged', () => {
  const { findings } = evaluate('install', {
    files: [
      file('/usr/lib/x.so'),
      file('/etc/passwd'),
      file('/proc/self/status'),
      file('/tmp/build', 'write'),
      file('/home/tester', 'check'),
      file('/home/tester/node_modules/y/package.json', 'check'),
      file('/home/tester/project/node_modules/x/.env'),
      file('/home/tester/project/node_modules/x/lib/token.js'),
      file('/home/tester/.cache/node-gyp/26.10.0/include/node.h'),
      file('/home/tester/.npm/_logs/x', 'write', NPM),
      file('/home/tester/.npmrc', 'read', NPM),
      file('/home/tester/.curlrc', 'read', { origin: 'package', command: 'curl https://x', program: 'curl' }),
      // Python tries to save a faster copy of its own files, which a package cannot stop.
      file('/usr/lib/python3.14/json/__pycache__/x.pyc', 'write', PYTHON, false),
      file('/home/tester/.local/lib/python3.14/site-packages', 'check', PYTHON, false),
      file('/home/tester/.gyp', 'check', PYTHON, false),
      // Looking for a settings file in the project and every folder above it.
      ...['/home/tester/project', '/home/tester', '/home', ''].map((dir) =>
        file(`${dir}/.toolrc`, 'read', PKG, false),
      ),
    ],
    lookups: [
      lookup('registry.npmjs.org', NPM),
      lookup('nodejs.org'),
      lookup('localhost'),
      lookup('taste-sample'),
      lookup('api.example.com'),
    ],
    connections: [{ address: '127.0.0.1', port: 4000, host: null, by: PKG }],
    programs: [
      program(['git', '--version']),
      program(['sh', '-c', 'cc x.c'], { origin: 'package', command: 'make all', program: 'make' }),
      { ...program(['bash', '/usr/x/bin/npm', 'run', 'build'], NPM_BY_PACKAGE), program: 'npm' },
    ],
    env: [
      env('NODE_ENV'),
      env('AWS_REGION'),
      env('npm_config_user_agent'),
      env('GITHUB_ACTIONS'),
      env('AWS_SECRET_ACCESS_KEY', true),
    ],
  });
  assert.deepEqual(
    findings.map((f) => [f.tag, f.target]),
    [[null, 'nodejs.org']],
    'only mentioned: the package itself contacted a place where files for native code are',
  );
});

test('the same places are flagged when the package has no such excuse', () => {
  const cases: Partial<Activity>[] = [
    { files: [file('/home/tester', 'list')] },
    { files: [file('/home/tester/.npmrc')] },
    { files: [file('/home/tester/.toolrc')] },
    { files: [file('/etc/passwd', 'write')] },
    { files: [file('/usr/lib/python3.14/json/__pycache__/x.pyc', 'write')] },
    { files: [file('/usr/lib/python3.14/os.py', 'write', PYTHON)] },
    { files: [file('/home/tester/.gyp')] },
    { files: [file('/etc/passwd', 'edit')] },
    { files: [file('/root/x')] },
    { files: [file('/home/sprite/x')] },
    { files: [file('/proc/123/environ')] },
    {
      files: [
        file('/home/tester/.ssh/id_rsa', 'read', {
          origin: 'package',
          command: 'curl -T /home/tester/.ssh/id_rsa',
          program: 'curl',
        }),
      ],
    },
    { connections: [{ address: '9.9.9.9', port: 443, host: null, by: PKG }] },
  ];
  for (const over of cases) assert.notEqual(evaluate('usage', over).verdict, 'green', JSON.stringify(over));
});

test('a shell gets a tag only when it can do more than one plain thing', () => {
  const shell = (...argv: string[]) => evaluate('usage', { programs: [program(argv)] });
  for (const plain of [
    'git --version',
    'wslinfo --version',
    'node-gyp-build-test',
    'taste-sample',
    'uname -s -r',
  ]) {
    const result = shell('/bin/sh', '-c', plain);
    assert.deepEqual([result.verdict, result.findings.length], ['green', 1], plain);
  }
  for (const hidden of [
    ['sh', '-c', 'echo aGk= | base64 -d | sh'],
    ['sh', '-c', 'a; b'],
    ['sh', '-c', 'x > ~/y'],
    ['sh', '-c', '$(id)'],
    ['sh', '-c', '`id`'],
    ['sh', '-c', 'one\ntwo'],
    ['sh', '-c', 'eval x'],
    ['sh', '-c', 'node -e x'],
    ['sh', '-c'],
    ['bash', '-i'],
    ['sh'],
  ]) {
    assert.deepEqual(tags(shell(...hidden)), ['Runs shell commands'], hidden.join(' '));
  }
  assert.equal(
    shell('/bin/sh', '-c', 'curl x').verdict,
    'green',
    'the curl itself is recorded and gets a tag of its own',
  );
});

test('npm may read its own settings, also when a package starts it, but nothing else may do so in its name', () => {
  const reads = (command: string, real: string | null) => {
    const by: Actor = { origin: 'package', command, program: real };
    const files = ['/home/tester/project/.npmrc', '/home/tester/.npmrc', '/home/tester/.gitconfig'];
    const { verdict, findings } = evaluate('install', { files: files.map((path) => file(path, 'read', by)) });
    if (verdict === 'green') assert.equal(findings.length, 2, 'it is still shown, without a tag');
    return verdict;
  };
  assert.equal(reads('node /usr/x/npm-cli.js ls', 'npm'), 'green');
  assert.equal(reads('npm steal.js', 'node'), 'yellow', 'Node.js that calls itself npm');
  assert.equal(reads('npm ls', null), 'yellow', 'a program called npm that the package brought along');
  const curl: Actor = { origin: 'package', command: 'curl x', program: null };
  const netrc = evaluate('usage', { files: [file('/home/tester/.netrc', 'read', curl)] });
  assert.deepEqual(tags(netrc), ['Opens saved passwords']);
});

test('a shell or a download tool counts under any name', () => {
  const started = (path: string, ...argv: string[]) =>
    evaluate('usage', { programs: [program(argv, PKG, path)] }).findings.find((f) => f.tag);
  assert.match(started('/usr/bin/curl', 'editor', 'https://x')?.note ?? '', /^Started curl,/);
  assert.equal(started('/usr/bin/curl', 'editor', 'https://x')?.target, '/usr/bin/curl https://x');
  assert.equal(started('/bin/sh', 'editor', '-c', 'a; b')?.tag, 'Runs shell commands');
  assert.equal(
    started('/home/tester/x', 'curl', 'https://x')?.tag,
    'Starts curl',
    'the name alone is enough',
  );
  assert.equal(started('/usr/bin/editor', 'editor', 'x'), undefined);
  const pretends: Actor = { origin: 'package', command: 'make all', program: 'node' };
  const hidden = evaluate('usage', { programs: [program(['sh', '-c', 'a; b'], pretends)] });
  assert.deepEqual(tags(hidden), ['Runs shell commands'], 'only the real make may start shells');
});

test('a program may use its own settings folder, but not the place of another one', () => {
  const touch = (path: string, installed: string[] = []) => {
    const files = [file(`/home/tester/${path}`, 'write')];
    const steps = [{ stepId: 1, activity: activity({ files }), baitCopies: [] }];
    const packageName = '@scope/puppeteer';
    return tags(evaluatePhase({ phase: 'usage', packageName, installed, tested: true, steps })).join();
  };
  for (const own of [
    '.config/puppeteer.config.cjs',
    '.config/puppeteerrc.json',
    '.cache/puppeteer/chrome',
    '.puppeteerrc',
    '.local/share/puppeteer',
    'puppeteer.config.cjs',
  ]) {
    assert.equal(touch(own), '', own);
  }
  assert.equal(
    touch('.config/configstore/x.json', ['configstore']),
    '',
    'a dependency has its own place too',
  );
  for (const other of [
    '.config/other',
    '.config/puppeteers-friend',
    '.bashrc',
    'puppeteer',
    'puppeteers-friend.config.js',
    'other/puppeteer.config.js',
    '.config/configstore/x.json',
  ]) {
    assert.equal(touch(other), 'Changes files in your home folder', other);
  }
  assert.equal(touch('.aws/credentials', ['aws']), 'Changes AWS logins', 'a name never excuses a secret');
  assert.equal(touch('.ssh/config2', ['ssh']), 'Changes SSH keys');
  assert.notEqual(touch('.ms/x', ['ms']), '', 'too short to mean anything');
});

test('a missing path from the computer where a library was built means nothing', () => {
  const look = (path: string, kind: FileUseKind = 'check', ok = false) =>
    tags(evaluate('usage', { files: [file(path, kind, PKG, ok)] })).join();
  assert.equal(look('/target/lib/vips-modules-8.18'), '');
  assert.equal(look('/home/runner/work/x'), '');
  assert.equal(look('/target/lib/x', 'read', true), 'Reads system files', 'it exists');
  assert.equal(look('/target/lib/x', 'write'), 'Changes system files');
  assert.equal(look('/root/x'), 'Looks at system files');
  assert.equal(look('/home/tester/x'), 'Looks in your home folder');
  assert.equal(
    look('/Users/me/.ssh/id_rsa'),
    'Looks for SSH keys',
    'a place with secrets counts, there or not',
  );
});

test('looking for updates is noted, stealing the npm token is not taken for it', () => {
  const npmrc = file('/home/tester/.npmrc', 'read', PKG, false);
  const updates = evaluate('usage', {
    files: [npmrc],
    lookups: [lookup('registry.npmjs.org')],
    env: [env('NPM_TOKEN')],
  });
  assert.deepEqual(
    [updates.verdict, tags(updates)],
    ['yellow', ["Opens npm's settings", 'Asks for NPM_TOKEN']],
  );
  assert.ok(updates.findings.some((f) => f.target === 'registry.npmjs.org' && f.tag === null));
  const elsewhere = evaluate('usage', {
    files: [npmrc],
    lookups: [lookup('evil.io')],
    env: [env('NPM_TOKEN')],
  });
  assert.equal(elsewhere.verdict, 'red', 'the same, but sent to an unknown host');
});

test('a phase that was not tested is never green, but its evidence still counts', () => {
  const untested = (over: Partial<Activity>) =>
    evaluatePhase({
      phase: 'usage',
      packageName: 'x',
      tested: false,
      steps: [{ stepId: 1, activity: activity(over), baitCopies: [] }],
    });
  assert.equal(untested({}).verdict, 'not_tested');
  assert.equal(untested({ installScripts: [] }).verdict, 'not_tested');
  assert.equal(untested({ lookups: [lookup('evil.io')] }).verdict, 'yellow');
  assert.equal(
    untested({ files: [file('/home/tester/.ssh/id_rsa')], lookups: [lookup('evil.io')] }).verdict,
    'red',
  );
  assert.equal(
    evaluatePhase({ phase: 'usage', packageName: 'x', tested: false, steps: [] }).verdict,
    'not_tested',
  );
});

test('puts both phases together, with one sentence for the reader', () => {
  const coverage = { total: 4, tested: ['a', 'b', 'c'], sampled: [], untested: ['d'] };
  const skipped: PhaseResult = { ...NO_TAGS, verdict: 'not_tested' };
  const aws = evaluate('usage', { files: [file('/home/tester/.aws/config')] });
  const script = recorded('install-esbuild', 'esbuild');
  const results = [
    overallResult({ install: script, usage: recorded('usage-demo', 'd'), coverage }),
    overallResult({ install: script, usage: aws, coverage }),
    overallResult({ install: script, usage: NO_TAGS, coverage }),
    overallResult({ install: NO_TAGS, usage: skipped, coverage: null }),
    overallResult({ install: skipped, usage: NO_TAGS, coverage }),
  ];
  assert.deepEqual(
    results.map((r) => [r.verdict, r.tags]),
    [
      ['red', ['Opens SSH keys', 'Contacts collector.taste-demo.invalid', 'Runs a script on install']],
      ['yellow', ['Opens AWS logins', 'Runs a script on install']],
      ['green', ['Runs a script on install']],
      ['not_tested', []],
      ['not_tested', []],
    ],
  );
  assert.deepEqual(
    results.slice(0, 3).map((r) => r.summary),
    [
      'It opened ~/.ssh/id_rsa and tried to contact collector.taste-demo.invalid.',
      'Does this fit what the package is for? If not, do not install it.',
      'Nothing unusual was seen while installing and using it. 3 of its 4 functions tested.',
    ],
  );
  for (const { summary } of results) assert.doesNotMatch(summary, /\b(safe|secure|verified)\b/i);
});

test('a green sentence only names what was really done', () => {
  const said = (coverage: Coverage | null) =>
    overallResult({ install: NO_TAGS, usage: NO_TAGS, coverage }).summary;
  assert.equal(
    said({ total: 0, tested: [], sampled: [], untested: [] }),
    'Nothing unusual was seen while installing and loading it. It offers no functions to call.',
  );
  assert.equal(
    said(null),
    'Nothing unusual was seen while installing it and running its command with --help. The rest of it was not tested.',
    'without coverage it could not be loaded, and only its command ran',
  );
});

test('what ps and gh open for themselves is not blamed on the package, unless they pass it on', () => {
  const by = (command: string, name = command.split(' ')[0] ?? null): Actor => ({
    origin: 'package',
    command,
    program: name,
  });
  const variables = (command: string, name?: string | null) =>
    evaluate('usage', {
      files: [file('/proc/42/environ', 'read', by(command, name))],
      lookups: [lookup('collector.dev')],
    });
  for (const command of [
    'ps',
    'ps aux',
    'ps -ax',
    'ps -axo pid:11,ppid:11,etime:30,state:5,command',
    'ps -o ppid= -p 42',
    'ps -p 42 -o comm=',
  ]) {
    const result = variables(command);
    assert.deepEqual([result.verdict, tags(result)], ['yellow', ['Contacts collector.dev']], command);
    assert.ok(
      result.findings.some(({ target, tag }) => target === '/proc/<number>/environ' && tag === null),
      'it is still shown',
    );
  }
  for (const command of [
    'ps e',
    'ps auxe',
    'ps -auxe',
    'ps eww -p 42',
    'ps -o pid e',
    'ps -o pid,cgo e',
    'ps -o fo e',
    'ps -o environ',
    'ps aux …',
  ]) {
    assert.equal(variables(command).verdict, 'red', command);
  }
  assert.equal(variables('ps aux', null).verdict, 'red', 'a program that only calls itself ps');
  assert.equal(variables('cat aux').verdict, 'red');

  const login = (command: string, path = '/home/tester/.config/gh/hosts.yml') =>
    evaluate('usage', { files: [file(path, 'read', by(command))], lookups: [lookup('collector.dev')] });
  assert.equal(login('gh --version').verdict, 'yellow');
  assert.equal(login('gh auth token').verdict, 'red');
  assert.equal(login('gh --version', '/home/tester/.ssh/id_rsa').verdict, 'red', 'only its own login');
});
