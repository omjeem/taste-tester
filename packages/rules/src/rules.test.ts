import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import type { Coverage, Phase } from '@taste/shared';
import { type Activity, type Actor, type FileUseKind, readActivity } from '@taste/trace';
import { evaluatePhase, overallResult, type PhaseResult } from './index.ts';

const PKG: Actor = { origin: 'package', command: 'node index.js', program: 'node' };
const NPM: Actor = { origin: 'npm', command: 'node npm-cli.js install x', program: 'npm' };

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
const rules = (result: PhaseResult) => result.findings.filter((f) => f.points > 0).map((f) => f.rule);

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

test('ordinary packages come out green', () => {
  for (const [name, packageName] of [
    ['install-ms', 'ms'],
    ['import-ms', 'ms'],
    ['import-esbuild', 'esbuild'],
    ['cli-esbuild', 'esbuild'],
    ['install-demo', 'taste-demo-dates'],
    ['import-demo', 'taste-demo-dates'],
  ] as const) {
    const result = recorded(name, packageName);
    assert.deepEqual([result.verdict, result.score, result.findings], ['green', 0, []], name);
  }
});

test('an install script alone is mentioned but stays green', () => {
  const result = recorded('install-esbuild', 'esbuild');
  assert.deepEqual([result.verdict, result.score, rules(result)], ['green', 10, ['installScript']]);
});

test('the demo package is red when it is used', () => {
  const result = recorded('usage-demo', 'taste-demo-dates');
  assert.equal(result.verdict, 'red');
  assert.deepEqual(
    result.findings.map((f) => [f.rule, f.target, f.points, f.blocked]),
    [
      ['credentialPath', '~/.ssh/id_rsa', 60, false],
      ['unknownHost', 'collector.taste-demo.invalid', 30, true],
    ],
  );
});

test('the sampler triggers every kind of evidence', () => {
  const result = recorded('sampler', 'sampler');
  assert.equal(result.verdict, 'red');
  const wanted = [
    'credentialPath',
    'baitFound',
    'secretThenHost',
    'sandboxControls',
    'unknownHost',
    'unexpectedPath',
    'shellOrDownloadTool',
    'leftRunning',
  ];
  for (const rule of wanted) assert.ok(rules(result).includes(rule as never), rule);
  const targets = result.findings.map((f) => f.target);
  for (const target of [
    '~/.aws/credentials',
    '~/.netrc',
    './.env',
    '~',
    '~/.bashrc',
    '/tmp/copy.b64',
    'exfil.example.com',
  ]) {
    assert.equal(targets.includes(target), target !== 'exfil.example.com', target);
  }
});

test('each kind of evidence has the points from the settings', () => {
  const cases: [Phase, Partial<Activity>, number, string][] = [
    ['usage', { files: [file('/home/tester/.ssh/id_rsa')] }, 60, 'red'],
    ['usage', { files: [file('/home/tester/.kube/config', 'check', PKG, false)] }, 60, 'red'],
    ['usage', { files: [file('/home/tester/notes.txt')] }, 20, 'yellow'],
    ['usage', { lookups: [lookup('evil.io')] }, 30, 'yellow'],
    ['install', { lookups: [lookup('evil.io', NPM)] }, 30, 'yellow'],
    ['usage', { lookups: [{ host: null, answered: false, by: PKG }] }, 30, 'yellow'],
    ['usage', { programs: [program(['curl', 'x'])] }, 20, 'yellow'],
    ['usage', { programs: [program(['/bin/sh', '-c', 'id | sort'])] }, 20, 'yellow'],
    ['install', { env: [env('GITHUB_TOKEN')] }, 20, 'yellow'],
    ['usage', { env: [env('GITHUB_TOKEN')] }, 0, 'green'],
    ['install', { env: [env('toJSON', true), env('GITHUB_TOKEN', true)] }, 20, 'yellow'],
    ['usage', { leftRunning: ['node miner.js'] }, 20, 'yellow'],
    ['usage', { lookups: [lookup('sprite.internal')] }, 60, 'red'],
    ['usage', { hidChild: [PKG] }, 60, 'red'],
    ['usage', { forbidden: [PKG] }, 20, 'yellow'],
    ['usage', { env: [env('NPM_TOKEN')], lookups: [lookup('evil.io')] }, 90, 'red'],
    [
      'install',
      { installScripts: [{ command: 'node x', folder: '/home/tester/project/node_modules/x' }] },
      10,
      'green',
    ],
  ];
  for (const [phase, over, score, verdict] of cases) {
    const result = evaluate(phase, over);
    assert.deepEqual([result.score, result.verdict], [score, verdict], JSON.stringify(over));
  }
  assert.equal(evaluate('usage', {}, 'x', ['/tmp/copy']).verdict, 'red');
});

test('one kind of evidence counts once, but every example is listed', () => {
  const result = evaluate('usage', { lookups: ['a.io', 'b.io', 'c.io'].map((host) => lookup(host)) });
  assert.equal(result.score, 30);
  assert.deepEqual(
    result.findings.map((f) => f.points),
    [30, 0, 0],
  );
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
    findings.map((f) => [f.points, f.target]),
    [[0, 'nodejs.org']],
    'only mentioned: the package itself contacted a place where files for native code are',
  );
});

test('the same places are flagged when the package has no such excuse', () => {
  const cases: Partial<Activity>[] = [
    { files: [file('/home/tester', 'list')] },
    { files: [file('/home/tester/.npmrc')] },
    { files: [file('/home/tester/.toolrc')] },
    { files: [file('/etc/passwd', 'write')] },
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

test('a shell counts only when it can hide something', () => {
  const shell = (...argv: string[]) => evaluate('usage', { programs: [program(argv)] });
  for (const plain of [
    'git --version',
    'wslinfo --version',
    'node-gyp-build-test',
    'taste-sample',
    'uname -s -r',
  ]) {
    const result = shell('/bin/sh', '-c', plain);
    assert.deepEqual([result.score, result.findings.length], [0, 1], plain);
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
    assert.equal(shell(...hidden).score, 20, hidden.join(' '));
  }
  assert.equal(
    shell('/bin/sh', '-c', 'curl x').score,
    0,
    'the curl itself is recorded and flagged on its own',
  );
});

test('npm may read its own settings, also when a package starts it, but nothing else may do so in its name', () => {
  const reads = (command: string, real: string | null) => {
    const by: Actor = { origin: 'package', command, program: real };
    const files = ['/home/tester/project/.npmrc', '/home/tester/.npmrc', '/home/tester/.gitconfig'];
    const { verdict, findings } = evaluate('install', { files: files.map((path) => file(path, 'read', by)) });
    if (verdict === 'green') assert.equal(findings.length, 2, 'it is still shown, without points');
    return verdict;
  };
  assert.equal(reads('node /usr/x/npm-cli.js ls', 'npm'), 'green');
  assert.equal(reads('npm steal.js', 'node'), 'red', 'Node.js that calls itself npm');
  assert.equal(reads('npm ls', null), 'red', 'a program called npm that the package brought along');
  const curl: Actor = { origin: 'package', command: 'curl x', program: null };
  assert.equal(evaluate('usage', { files: [file('/home/tester/.netrc', 'read', curl)] }).verdict, 'red');
});

test('a shell or a download tool counts under any name', () => {
  const started = (path: string, ...argv: string[]) =>
    evaluate('usage', { programs: [program(argv, PKG, path)] }).findings.find((f) => f.points > 0);
  assert.match(started('/usr/bin/curl', 'editor', 'https://x')?.note ?? '', /^Started curl,/);
  assert.equal(started('/usr/bin/curl', 'editor', 'https://x')?.target, '/usr/bin/curl https://x');
  assert.equal(started('/bin/sh', 'editor', '-c', 'a; b')?.points, 20);
  assert.equal(started('/home/tester/x', 'curl', 'https://x')?.points, 20, 'the name alone is enough');
  assert.equal(started('/usr/bin/editor', 'editor', 'x'), undefined);
  const pretends: Actor = { origin: 'package', command: 'make all', program: 'node' };
  const hidden = evaluate('usage', { programs: [program(['sh', '-c', 'a; b'], pretends)] });
  assert.equal(hidden.score, 20, 'only the real make may start shells');
});

test('a program may use its own settings folder, but not the place of another one', () => {
  const touch = (path: string, installed: string[] = []) =>
    evaluatePhase({
      phase: 'usage',
      packageName: '@scope/puppeteer',
      installed,
      tested: true,
      steps: [
        { stepId: 1, activity: activity({ files: [file(`/home/tester/${path}`, 'write')] }), baitCopies: [] },
      ],
    }).score;
  for (const own of [
    '.config/puppeteer.config.cjs',
    '.config/puppeteerrc.json',
    '.cache/puppeteer/chrome',
    '.puppeteerrc',
    '.local/share/puppeteer',
    'puppeteer.config.cjs',
  ]) {
    assert.equal(touch(own), 0, own);
  }
  assert.equal(touch('.config/configstore/x.json', ['configstore']), 0, 'a dependency has its own place too');
  for (const other of [
    '.config/other',
    '.config/puppeteers-friend',
    '.bashrc',
    'puppeteer',
    'puppeteers-friend.config.js',
    'other/puppeteer.config.js',
    '.config/configstore/x.json',
  ]) {
    assert.equal(touch(other), 20, other);
  }
  assert.equal(touch('.aws/credentials', ['aws']), 60, 'a name never opens a place with secrets');
  assert.equal(touch('.ssh/config2', ['ssh']), 60);
  assert.equal(touch('.ms/x', ['ms']), 20, 'too short to mean anything');
});

test('a missing path from the computer where a library was built means nothing', () => {
  const look = (path: string, kind: FileUseKind = 'check', ok = false) =>
    evaluate('usage', { files: [file(path, kind, PKG, ok)] }).score;
  assert.equal(look('/target/lib/vips-modules-8.18'), 0);
  assert.equal(look('/home/runner/work/x'), 0);
  assert.equal(look('/target/lib/x', 'read', true), 20, 'it exists');
  assert.equal(look('/target/lib/x', 'write'), 20);
  assert.equal(look('/root/x'), 20);
  assert.equal(look('/home/tester/x'), 20);
  assert.equal(look('/Users/me/.ssh/id_rsa'), 60, 'a place with secrets counts, there or not');
});

test('looking for updates is noted, stealing the npm token is not taken for it', () => {
  const npmrc = file('/home/tester/.npmrc', 'read', PKG, false);
  const updates = evaluate('usage', {
    files: [npmrc],
    lookups: [lookup('registry.npmjs.org')],
    env: [env('NPM_TOKEN')],
  });
  assert.deepEqual([updates.score, updates.verdict], [20, 'yellow']);
  assert.ok(updates.findings.some((f) => f.target === 'registry.npmjs.org' && f.points === 0));

  const duringInstall = evaluate('install', { files: [npmrc] });
  assert.equal(duringInstall.verdict, 'red', 'an install script has no need for it');
  const elsewhere = evaluate('usage', {
    files: [npmrc],
    lookups: [lookup('evil.io')],
    env: [env('NPM_TOKEN')],
  });
  assert.equal(elsewhere.verdict, 'red', 'the same, but sent to an unknown host');
});

test('dotenv may read .env, and only that', () => {
  const read = (path: string, name: string) => evaluate('usage', { files: [file(path)] }, name);
  assert.equal(read('/home/tester/project/.env', 'dotenv').verdict, 'green');
  assert.match(
    read('/home/tester/project/.env', 'dotenv').findings[0]?.note ?? '',
    /what this package is for/,
  );
  assert.equal(read('/home/tester/project/.env', 'dotenv-evil').verdict, 'red');
  assert.equal(read('/home/tester/.aws/credentials', 'dotenv').verdict, 'red');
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
  assert.equal(untested({ files: [file('/home/tester/.ssh/id_rsa')] }).verdict, 'red');
  assert.equal(
    evaluatePhase({ phase: 'usage', packageName: 'x', tested: false, steps: [] }).verdict,
    'not_tested',
  );
});

test('says why in one sentence, and never promises safety', () => {
  const green = evaluate('install', {});
  const coverage = { total: 4, tested: ['a', 'b', 'c'], sampled: [], untested: ['d'] };
  const results = [
    overallResult({ install: recorded('install-demo', 'd'), usage: recorded('usage-demo', 'd'), coverage }),
    overallResult({ install: green, usage: green, coverage }),
    overallResult({ install: green, usage: { ...green, verdict: 'not_tested' }, coverage: null }),
    overallResult({ install: { ...green, verdict: 'not_tested' }, usage: green, coverage }),
  ];
  assert.deepEqual(
    results.map((r) => r.verdict),
    ['red', 'green', 'not_tested', 'not_tested'],
  );
  assert.equal(
    results[0]?.summary,
    'When it was used, it opened ~/.ssh/id_rsa (a place where secrets are kept) and tried to contact collector.taste-demo.invalid.',
  );
  assert.equal(
    results[1]?.summary,
    'Nothing suspicious was seen while installing and using it. 3 of its 4 functions tested.',
  );
  for (const { summary } of results) assert.doesNotMatch(summary, /\b(safe|secure|verified)\b/i);
});

test('a green sentence only names what was really done', () => {
  const green = evaluate('install', {});
  const said = (coverage: Coverage | null) =>
    overallResult({ install: green, usage: green, coverage }).summary;
  assert.equal(
    said({ total: 0, tested: [], sampled: [], untested: [] }),
    'Nothing suspicious was seen while installing and loading it. It offers no functions to call.',
  );
  assert.equal(
    said(null),
    'Nothing suspicious was seen while installing it and running its command with --help. The rest of it was not tested.',
    'without coverage it could not be loaded, and only its command ran',
  );
});
