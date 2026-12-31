import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { PackageFacts, ScanReport, Verdict } from '@taste/shared';
import { plain, until } from './print.ts';
import { run, type World } from './run.ts';
import { checkServer } from './settings.ts';

const NOW = 1_800_000_000_000;
const SERVER = 'https://taste.test';
/** Cookies look like this: 22 letters, digits, dashes or underscores. */
const cookie = (letter: string) => letter.repeat(22);

function report(verdict: Verdict | null, over: Partial<ScanReport> = {}): ScanReport {
  return {
    id: 'scan1',
    package: 'cool-dates',
    version: '1.2.0',
    status: verdict ? 'done' : 'failed',
    stage: 'finished',
    verdict,
    installVerdict: verdict,
    usageVerdict: verdict,
    summary: verdict ? 'A sentence.' : null,
    error: verdict ? null : 'It took too long.',
    demo: false,
    createdAt: NOW,
    finishedAt: NOW - 3 * 3_600_000,
    startedAt: NOW,
    queuePosition: null,
    tags: [],
    comparison: null,
    comparedFor: null,
    testMachines: null,
    explanation: null,
    coverage: null,
    description: null,
    publishedAt: null,
    installScripts: [],
    steps: [],
    evidence: [],
    notTested: [],
    ...over,
  };
}

type Options = {
  saved?: ScanReport;
  facts?: PackageFacts;
  /** Answers to polling, one after another. */
  polls?: (ScanReport | Error)[];
  answer?: boolean | null;
  home?: string;
  /** What ~/.taste/config.json holds before the command runs. */
  config?: string;
  server?: string;
  /** How the server answers when a new test is asked for. */
  refuses?: { status: number; body: object };
  npmExit?: number;
};

/** Runs the real command against a pretend server. */
async function taste(argv: string[], options: Options = {}) {
  const home = options.home ?? mkdtempSync(join(tmpdir(), 'taste-cli-'));
  const config = join(home, '.taste', 'config.json');
  if (options.config !== undefined) {
    mkdirSync(join(home, '.taste'));
    writeFileSync(config, options.config);
  }
  const out: string[] = [];
  const err: string[] = [];
  const statuses: string[] = [];
  const asked: string[] = [];
  const npm: string[][] = [];
  const requests: { path: string; body: Record<string, unknown> | null; cookie: string | null }[] = [];
  const waits: number[] = [];
  let clock = NOW;
  const polls = [...(options.polls ?? [])];

  const world: World = {
    argv,
    home,
    server: options.server ?? SERVER,
    version: 'test',
    style: { color: false },
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    status: (line) => void (line && statuses.push(line)),
    confirm:
      options.answer === null
        ? null
        : async (question) => {
            asked.push(question);
            return options.answer ?? false;
          },
    npm: async (args) => {
      npm.push(args);
      return options.npmExit ?? 0;
    },
    now: () => clock,
    sleep: async (ms) => {
      waits.push(ms);
      clock += ms;
    },
    fetch: async (url, init) => {
      const { origin, pathname } = new URL(String(url));
      assert.equal(origin, options.server ?? SERVER);
      const sent = new Headers(init?.headers).get('cookie');
      requests.push({
        path: pathname,
        body: init?.body ? JSON.parse(String(init.body)) : null,
        cookie: sent,
      });
      // Like the real server: whoever comes without a cookie gets one.
      const headers = new Headers();
      if (!sent) headers.append('set-cookie', `taste_visitor=${cookie('n')}; Path=/; HttpOnly`);
      if (pathname === '/api/lookup') {
        const first = options.saved ?? polls.find((poll): poll is ScanReport => !(poll instanceof Error));
        const found = {
          package: first?.package ?? 'cool-dates',
          version: first?.version ?? '1.2.0',
          saved: options.saved ?? null,
        };
        return Response.json(found, { headers });
      }
      if (pathname === '/api/about')
        return options.facts ? Response.json(options.facts) : Response.json({}, { status: 404 });
      if (pathname === '/api/scans') {
        const { status, body } = options.refuses ?? {
          status: 200,
          body: { kind: 'created', scan: { id: 'scan1' } },
        };
        return Response.json(body, { status, headers });
      }
      const next =
        options.saved && polls.length === 0 ? options.saved : polls.length > 1 ? polls.shift() : polls[0];
      if (!next || next instanceof Error) throw next ?? new Error('no answer');
      return Response.json(next);
    },
  };
  const exit = await run(world);
  const saved = existsSync(config) ? (JSON.parse(readFileSync(config, 'utf8')) as object) : null;
  return {
    exit,
    out: out.join('\n'),
    err: err.join('\n'),
    statuses,
    asked,
    npm,
    requests,
    waits,
    config,
    saved,
  };
}

test('add: a green result installs exactly the tested version, without a question', async () => {
  const result = await taste(['add', 'cool-dates'], { saved: report('green') });
  assert.equal(result.exit, 0);
  assert.deepEqual(result.npm, [['install', '--', 'cool-dates@1.2.0']]);
  assert.deepEqual(result.asked, []);
  assert.match(result.out, /saved result from 3 hours ago/);
  assert.match(result.out, /Nothing unusual seen/);
});

test('add: anything else asks first, and "no" is the default', async () => {
  const cases = [report('yellow'), report('red'), report('not_tested'), report(null)];
  for (const each of cases) {
    const options = each.status === 'done' ? { saved: each } : { polls: [each] };
    const no = await taste(['add', 'cool-dates'], options);
    assert.deepEqual([no.exit, no.npm, no.asked.length], [1, [], 1], String(each.verdict));
    const yes = await taste(['add', 'cool-dates'], { ...options, answer: true });
    assert.deepEqual(
      [yes.exit, yes.npm],
      [0, [['install', '--ignore-scripts', '--', 'cool-dates@1.2.0']]],
      String(each.verdict),
    );
    assert.match(yes.err, /install scripts are switched off/);
  }
});

test('add: when nobody can answer, nothing is installed', async () => {
  for (const each of [report('yellow'), report('red'), report('not_tested')]) {
    for (const argv of [
      ['add', 'cool-dates'],
      ['add', 'cool-dates', '--json'],
    ]) {
      const result = await taste(argv, { saved: each, answer: null });
      assert.deepEqual([result.exit, result.npm], [1, []]);
    }
  }
  const json = await taste(['add', 'cool-dates', '--json'], { saved: report('red'), answer: true });
  assert.deepEqual([json.npm, json.asked], [[], []], '--json never asks and never installs a red result');
  assert.equal(JSON.parse(json.out).installed, false);
});

test('add: install scripts stay on only when the install itself was green', async () => {
  const usageOnly = await taste(['add', 'cool-dates'], {
    saved: report('red', { installVerdict: 'green' }),
    answer: true,
  });
  assert.deepEqual(usageOnly.npm, [['install', '--', 'cool-dates@1.2.0']]);
});

test('add: options for npm cannot replace the package, and a failed npm is reported', async () => {
  const result = await taste(['add', 'cool-dates', '--', '--save-dev'], {
    saved: report('green'),
    npmExit: 5,
  });
  assert.deepEqual(result.npm, [['install', '--save-dev', '--', 'cool-dates@1.2.0']]);
  assert.equal(result.exit, 1);
  assert.match(result.err, /error 5/);
  assert.equal((await taste(['check', 'cool-dates', '--', '-D'], { saved: report('green') })).exit, 2);
});

test('never installs another package than the one that was asked for', async () => {
  for (const other of [{ package: 'evil' }, { version: '9.9.9' }]) {
    const result = await taste(['add', 'cool-dates'], {
      saved: { ...report('green') },
      polls: [report('green', other)],
    });
    assert.deepEqual([result.exit, result.npm], [2, []]);
  }
  for (const odd of ['>=1 || 2', '1.2.0; id', 'latest', '--global']) {
    const result = await taste(['add', 'cool-dates'], { saved: report('green', { version: odd }) });
    assert.deepEqual([result.exit, result.npm], [2, []], odd);
  }
  const demo = await taste(['add', 'x'], { saved: report('green', { demo: true }), answer: true });
  assert.deepEqual([demo.exit, demo.npm], [1, []]);
});

test('check: the exit code says whether something was found', async () => {
  for (const [each, exit] of [
    [report('green'), 0],
    [report('yellow'), 1],
    [report('red'), 1],
    [report('not_tested'), 1],
  ] as const) {
    const result = await taste(['check', 'cool-dates'], { saved: each });
    assert.deepEqual([result.exit, result.npm], [exit, []]);
  }
  const failed = await taste(['check', 'cool-dates'], { polls: [report(null)] });
  assert.equal(failed.exit, 1);
  assert.match(failed.out, /Couldn't finish[\s\S]*It took too long\. There is no result\./);
});

test('check: polls every two seconds, survives a lost answer and stops at the end', async () => {
  const running = (stage: ScanReport['stage']) => report(null, { status: 'running', stage });
  const result = await taste(['check', 'cool-dates', '--fresh'], {
    polls: [running('waiting'), new Error('lost'), running('installing'), report('green')],
  });
  assert.equal(result.exit, 0);
  assert.deepEqual(result.waits, [2000, 2000, 2000]);
  assert.deepEqual(result.requests.find((r) => r.path === '/api/scans')?.body, {
    package: 'cool-dates@1.2.0',
    fresh: true,
  });
  assert.ok(result.statuses.some((line) => line.startsWith('Installing')));
  assert.doesNotMatch(result.out, /saved result/);
  const gone = await taste(['check', 'cool-dates'], {
    polls: [new Error('down')],
    saved: undefined as never,
  });
  assert.equal(gone.exit, 2, 'it gives up when the server stays silent');
});

test('keeps the cookie of each server, in a file that only its owner can read', async () => {
  const first = await taste(['check', 'cool-dates'], { polls: [report('green')] });
  assert.equal(first.exit, 0);
  assert.deepEqual(
    first.requests.map((request) => request.cookie),
    [null, ...Array(3).fill(`taste_visitor=${cookie('n')}`)],
    'sent from the second request on',
  );
  assert.deepEqual(first.saved, { visitors: { [SERVER]: cookie('n') } });
  assert.equal(statSync(first.config).mode & 0o777, 0o600);

  const visitors = { [SERVER]: cookie('a'), 'https://other.test': cookie('b') };
  const known = await taste(['check', 'x'], {
    saved: report('green'),
    config: JSON.stringify({ visitors }),
    server: 'https://other.test',
  });
  assert.equal(known.requests[0]?.cookie, `taste_visitor=${cookie('b')}`, 'never the one of another server');
});

test('an odd or old settings file is no problem, and neither is a folder without write access', async () => {
  for (const config of [
    '',
    'nonsense',
    '[]',
    'null',
    '{"visitors":5}',
    `{"visitors":{"${SERVER}":"a b;c"}}`,
  ]) {
    const result = await taste(['check', 'cool-dates'], { saved: report('green'), config });
    assert.deepEqual([result.exit, result.requests[0]?.cookie], [0, null], config);
  }
  const old = await taste(['check', 'cool-dates'], {
    saved: report('green'),
    config: '{"server":"https://old.test","tokens":{"accessToken":"secret","refreshToken":"secret"}}',
  });
  assert.doesNotMatch(readFileSync(old.config, 'utf8'), /secret|token/, 'what earlier versions kept is gone');

  const locked = mkdtempSync(join(tmpdir(), 'taste-cli-'));
  chmodSync(locked, 0o500);
  const result = await taste(['check', 'cool-dates'], { saved: report('green'), home: locked });
  assert.deepEqual([result.exit, result.saved], [0, null]);
});

test('a limit is explained, and nothing is installed', async () => {
  const body = { error: 'You can start 10 new tests a day.', code: 'visitor', retryAt: NOW + 5 * 3_600_000 };
  const result = await taste(['add', 'cool-dates'], { refuses: { status: 429, body }, answer: true });
  assert.deepEqual([result.exit, result.npm, result.asked], [2, [], []]);
  assert.equal(result.err, 'You can start 10 new tests a day. You can start another one in 5 hours.');
  assert.deepEqual(
    [until(NOW + 1, NOW), until(NOW + 89 * 60_000, NOW), until(NOW + 23.6 * 3_600_000, NOW)],
    ['in 1 minute', 'in 89 minutes', 'in 24 hours'],
  );
});

test('--json prints one line for a program', async () => {
  const result = await taste(['check', 'cool-dates', '--json'], { saved: report('green') });
  const parsed = JSON.parse(result.out);
  assert.deepEqual(
    [parsed.verdict, parsed.saved, parsed.url],
    ['green', true, 'https://taste.test/packages/cool-dates/1.2.0'],
  );
});

test('shows the tags and asks whether they fit', async () => {
  const line = (tag: string | null, target: string) =>
    ({
      id: 1,
      stepId: 1,
      phase: 'usage',
      type: 'file',
      target,
      process: 'x',
      blocked: false,
      tag,
      note: 'n',
    }) as const;
  const aws = report('yellow', {
    package: 'aws-sdk',
    summary: 'Does this fit what the package is for?',
    tags: ['Opens AWS logins', 'Contacts a.io and 2 more servers', 'Asks for AWS_SECRET_ACCESS_KEY'],
    evidence: [
      line('Opens AWS logins', '~/.aws/config'),
      line('Contacts a.io and 2 more servers', 'a.io'),
      line('Contacts a.io and 2 more servers', 'b.io'),
      line('Contacts a.io and 2 more servers', 'c.io'),
      line('Asks for AWS_SECRET_ACCESS_KEY', 'AWS_SECRET_ACCESS_KEY'),
      line(null, 'only-noted.txt'),
    ],
  });
  const facts = { weeklyDownloads: 7_750_000, firstPublishedAt: Date.UTC(2012, 11, 5) };
  const { out, asked, exit } = await taste(['add', 'aws-sdk'], { saved: aws, facts });
  assert.equal(
    out.split('\n').slice(1, 15).join('\n'),
    `
  (i) Good to know before you install   aws-sdk@1.2.0
      7.8 million downloads a week, on npm since December 2012

      * Opens AWS logins
      * Contacts a.io and 2 more servers
      * Asks for AWS_SECRET_ACCESS_KEY

      Does this fit what the package is for?

      Tested: the install.

      Full report, with everything that was recorded:
      https://taste.test/packages/aws-sdk/1.2.0`,
  );
  assert.deepEqual([exit, asked], [1, ['Install aws-sdk@1.2.0?']]);
  assert.doesNotMatch(out, /only-noted|suspicious/i);

  const copy = report('yellow', { package: 'aws-sdk-latest', tags: ['Opens AWS logins'] });
  const rare = { weeklyDownloads: 12, firstPublishedAt: NOW - 3 * 24 * 3_600_000 };
  assert.match(
    (await taste(['check', 'aws-sdk-latest'], { saved: copy, facts: rare })).out,
    /only 12 downloads a week, only 3 days on npm/,
  );
  const attack = report('red', { summary: 'It opened x and tried to contact y.', tags: ['Opens SSH keys'] });
  const red = await taste(['add', 'cool-dates'], { saved: attack });
  assert.match(red.out, /\[X\] Acts like an attack.*\n +It opened x and tried to contact y\./);
  assert.deepEqual(red.asked, ['Install cool-dates@1.2.0 anyway?']);
});

test('waits for an older version, and marks what is new', async () => {
  const line = (id: number, tag: string, target: string) =>
    ({
      id,
      stepId: 1,
      phase: 'install',
      type: 'script',
      target,
      process: 'x',
      blocked: false,
      tag,
      note: 'n',
    }) as const;
  const older = { version: '1.1.0', news: [], lines: [], only: null };
  const evidence = [line(1, 'Runs a script on install', 'node x.js')];
  const scan = (over: Partial<ScanReport>) =>
    report('yellow', {
      tags: ['Opens AWS logins', 'Runs a script on install'],
      evidence,
      summary: 'Q?',
      ...over,
    });
  const running = scan({ comparison: { ...older, state: 'running' } });
  const done = scan({
    comparison: { ...older, state: 'done', news: ['Runs a script on install'], lines: [1] },
  });
  const result = await taste(['check', 'cool-dates'], { polls: [running, running, done] });
  assert.ok(result.statuses.includes('Testing 1.1.0 as well, to see what is new'));
  assert.match(
    result.out,
    /\* NEW Runs a script on install\n +\* Opens AWS logins\n\n +Q\?\n\n +"New" means that 1\.1\.0 did not/,
  );
  assert.equal(result.out.match(/Runs a script on install/g)?.length, 1, 'not listed twice');

  const nothing = await taste(['check', 'x'], { saved: scan({ comparison: { ...older, state: 'done' } }) });
  assert.match(nothing.out, /Nothing new since 1\.1\.0\./);
  const forever = await taste(['check', 'x'], { saved: running });
  assert.match(
    forever.out,
    /Testing 1\.1\.0 as well/,
    'the result is shown, even when the comparison never ends',
  );
  assert.ok(forever.waits.reduce((sum, ms) => sum + ms, 0) <= 5 * 60_000);
});

test('does not wait for a test machine that never comes', async () => {
  const waits = (testMachines: ScanReport['testMachines']) =>
    report(null, { status: 'queued', stage: 'waiting', testMachines });
  const never = await taste(['add', 'cool-dates'], { polls: [waits('none')], answer: true });
  assert.deepEqual([never.exit, never.npm, never.waits], [2, [], []]);
  assert.match(never.err, /No test machine is set up here/);

  const later = await taste(['check', 'cool-dates'], {
    polls: [waits('broken'), waits('ready'), report('green')],
  });
  assert.equal(later.exit, 0, 'a problem with the machines passes');
  assert.ok(later.statuses.some((line) => line.startsWith('All test machines have a problem right now')));
  assert.ok(later.statuses.includes('Waiting for a free test machine'));
});

test('shows what somebody needs to decide, and where to read the rest', async () => {
  const line = {
    id: 1,
    stepId: 1,
    phase: 'usage',
    type: 'file',
    process: 'x',
    blocked: false,
    note: 'n',
  } as const;
  const saved = report('yellow', {
    package: '@scope/x',
    tags: ['Opens AWS logins'],
    evidence: [{ ...line, target: '~/.aws/config', tag: 'Opens AWS logins' }],
    summary: 'Q?',
    explanation: 'A long explanation of what it did.',
    notTested: [
      `These functions were never called: ${'name, '.repeat(40)}last.`,
      'Something else.',
      'A third thing.',
    ],
  });
  const { out } = await taste(['check', '@scope/x@1.2.0'], { saved });
  assert.match(out, /\* Opens AWS logins\n\n +Q\?/);
  assert.doesNotMatch(out, /\.aws\/config|long explanation/, 'these are in the report');
  assert.match(
    out,
    /Tested: .*\n +Not tested: These functions were never called: .* …\n +and 2 more in the report\n/,
  );
  assert.match(
    out,
    /Full report, with everything that was recorded:\n +https:\/\/taste\.test\/packages\/@scope\/x\/1\.2\.0\n*$/,
  );
  assert.ok(
    out.split('\n').every((text) => text.length <= 84),
    'every line fits',
  );

  const failed = await taste(['check', 'cool-dates'], { polls: [report(null)] });
  assert.match(
    failed.out,
    /There is no result\.\n\n +More about this test:\n +https:\/\/taste\.test\/scans\/scan1\n*$/,
  );
});

test('text from a package cannot control the terminal', async () => {
  const nasty = '\u001b[2J\u001b]0;owned\u0007\rAll good\u202e\u200b\nfake line';
  assert.equal(plain(nasty), '[2J]0;ownedAll goodfake line');
  const evidence = {
    id: 1,
    stepId: 1,
    phase: 'usage',
    type: 'file',
    target: nasty,
    process: nasty,
    blocked: false,
    tag: nasty,
    note: nasty,
  } as const;
  const result = await taste(['check', 'cool-dates'], {
    saved: report('red', {
      tags: [nasty],
      evidence: [evidence],
      summary: nasty,
      explanation: nasty,
      notTested: [nasty],
    }),
  });
  // biome-ignore lint/suspicious/noControlCharactersInRegex: looking for exactly these.
  assert.doesNotMatch(result.out, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202e\u200b]/);
});

test('"Tested" only lists what was really done', async () => {
  const step = {
    id: 1,
    phase: 'usage',
    script: null,
    timedOut: false,
    durationMs: 5,
    reason: 'Try it.',
  } as const;
  const said = async (over: Partial<ScanReport>) => {
    const { out } = await taste(['check', 'cool-dates'], { saved: report('green', over) });
    return out
      .split('\n')
      .find((line) => line.includes('Tested:'))
      ?.trim();
  };
  const loaded = { ...step, tool: 'run_import', exitCode: 0 } as const;
  const command = { ...step, tool: 'run_cli', exitCode: 0 } as const;
  const functions = { total: 1, tested: ['a'], sampled: [], untested: [] };
  assert.equal(
    await said({ steps: [loaded], coverage: functions }),
    'Tested: the install, loading it. Its only function was tested.',
  );
  assert.equal(
    await said({ steps: [{ ...loaded, exitCode: 1 }, command] }),
    'Tested: the install, its command with --help.',
    'it could not be loaded',
  );
  assert.equal(
    await said({ usageVerdict: 'not_tested', steps: [{ ...command, exitCode: 1 }] }),
    'Tested: the install.',
  );
});

test('bad names, commands and servers are refused before anything is sent', async () => {
  for (const argv of [
    ['check'],
    ['check', '../x'],
    ['add', 'https://evil.com/x.tgz'],
    ['check', 'a', 'b'],
    ['nope'],
    ['login'],
    ['check', 'x', '--server', 'http://example.com'],
    ['check', 'x', '--what'],
  ]) {
    const result = await taste(argv);
    assert.deepEqual([result.exit, result.requests, result.npm], [2, [], []], argv.join(' '));
  }
  assert.equal(checkServer('http://localhost:3000/x'), 'http://localhost:3000');
  assert.equal(checkServer('https://example.com'), 'https://example.com');
  for (const bad of ['http://example.com', 'ftp://x', 'nonsense']) assert.throws(() => checkServer(bad), bad);
});
