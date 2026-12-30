import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ScanReport, Verdict } from '@taste/shared';
import { plain } from './print.ts';
import { run, type World } from './run.ts';
import { checkServer } from './session.ts';

const NOW = 1_800_000_000_000;
const jwt = (expiresIn: number) =>
  `h.${Buffer.from(JSON.stringify({ exp: NOW / 1000 + expiresIn })).toString('base64url')}.s`;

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
    score: 0,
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
  /** Answers to polling, one after another. */
  polls?: (ScanReport | Error)[];
  answer?: boolean | null;
  tokens?: { accessToken: string; refreshToken: string } | null;
  /** Access tokens that the server accepts. */
  accepts?: string[];
  workos?: (form: URLSearchParams) => [number, object];
  npmExit?: number;
};

/** Runs the real command against a pretend server. */
async function taste(argv: string[], options: Options = {}) {
  const home = mkdtempSync(join(tmpdir(), 'taste-cli-'));
  const tokens =
    options.tokens === undefined ? { accessToken: jwt(300), refreshToken: 'r1' } : options.tokens;
  const config = join(home, '.taste', 'config.json');
  mkdirSync(join(home, '.taste'));
  writeFileSync(
    config,
    JSON.stringify({ server: 'https://taste.test', clientId: 'client_1', ...(tokens && { tokens }) }),
  );
  const out: string[] = [];
  const err: string[] = [];
  const statuses: string[] = [];
  const asked: string[] = [];
  const npm: string[][] = [];
  const requests: { path: string; body: Record<string, unknown> | null; token: string | null }[] = [];
  const pages: string[] = [];
  const waits: number[] = [];
  let clock = NOW;
  const polls = [...(options.polls ?? [])];

  const world: World = {
    argv,
    home,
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
    openPage: (url) => pages.push(url),
    now: () => clock,
    sleep: async (ms) => {
      waits.push(ms);
      clock += ms;
    },
    fetch: async (url, init) => {
      const { origin, pathname } = new URL(String(url));
      if (origin === 'https://api.workos.com') {
        const [status, body] = options.workos?.(init?.body as URLSearchParams) ?? [500, {}];
        return Response.json(body, { status });
      }
      assert.equal(origin, 'https://taste.test');
      const token = new Headers(init?.headers).get('authorization')?.replace('Bearer ', '') ?? null;
      requests.push({ path: pathname, body: init?.body ? JSON.parse(String(init.body)) : null, token });
      const known = token !== null && (options.accepts?.includes(token) ?? true);
      if (pathname === '/api/cli') return Response.json({ clientId: 'client_1' });
      if (pathname === '/api/me') return Response.json({ user: known ? { email: 'dev@example.com' } : null });
      if (pathname === '/api/lookup') {
        const first = options.saved ?? polls.find((poll): poll is ScanReport => !(poll instanceof Error));
        return Response.json({
          package: first?.package ?? 'cool-dates',
          version: first?.version ?? '1.2.0',
          saved: options.saved ?? null,
        });
      }
      if (pathname === '/api/scans') {
        if (!known) return Response.json({ error: 'Sign in first.' }, { status: 401 });
        return Response.json({ kind: 'created', scan: { id: 'scan1' } });
      }
      const next =
        options.saved && polls.length === 0 ? options.saved : polls.length > 1 ? polls.shift() : polls[0];
      if (!next || next instanceof Error) throw next ?? new Error('no answer');
      return Response.json(next);
    },
  };
  const exit = await run(world);
  const saved = JSON.parse(readFileSync(config, 'utf8')) as {
    tokens?: { accessToken: string; refreshToken: string };
  };
  return {
    exit,
    out: out.join('\n'),
    err: err.join('\n'),
    statuses,
    asked,
    npm,
    requests,
    pages,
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
  assert.match(result.out, /Nothing suspicious seen/);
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

test('saved results need no login, new tests do', async () => {
  assert.equal((await taste(['check', 'cool-dates'], { saved: report('green'), tokens: null })).exit, 0);
  for (const argv of [
    ['check', 'cool-dates'],
    ['add', 'cool-dates', '--fresh'],
  ]) {
    const result = await taste(argv, { tokens: null, polls: [report('green')] });
    assert.deepEqual([result.exit, result.npm], [2, []]);
    assert.match(result.err, /taste login/);
  }
});

test('--json prints one line for a program', async () => {
  const result = await taste(['check', 'cool-dates', '--json'], { saved: report('green') });
  const parsed = JSON.parse(result.out);
  assert.deepEqual(
    [parsed.verdict, parsed.saved, parsed.url],
    ['green', true, 'https://taste.test/packages/cool-dates/1.2.0'],
  );
});

test('login: shows a code, waits politely and keeps the tokens private', async () => {
  const answers: [number, object][] = [
    [
      200,
      {
        device_code: 'dc',
        user_code: 'ABCD-EFGH',
        verification_uri: 'https://login.test/device',
        verification_uri_complete: 'https://login.test/device?c=1',
        expires_in: 300,
        interval: 5,
      },
    ],
    [400, { error: 'authorization_pending' }],
    [400, { error: 'slow_down' }],
    [200, { access_token: 'a1', refresh_token: 'r1' }],
  ];
  const forms: string[] = [];
  const result = await taste(['login'], {
    tokens: null,
    workos: (form) => {
      forms.push(form.toString());
      return answers.shift() ?? [500, {}];
    },
  });
  assert.equal(result.exit, 0);
  assert.match(result.out, /https:\/\/login\.test\/device\n.*ABCD-EFGH\nSigned in as dev@example\.com\./);
  assert.deepEqual(result.waits, [5000, 5000, 10_000]);
  assert.deepEqual(result.pages, ['https://login.test/device?c=1']);
  assert.deepEqual(result.saved.tokens, { accessToken: 'a1', refreshToken: 'r1' });
  assert.equal(statSync(result.config).mode & 0o777, 0o600);
  assert.doesNotMatch(forms.join(), /secret|api_key/);
});

test('login: a refused or expired code signs nobody in', async () => {
  const device = {
    device_code: 'dc',
    user_code: 'A',
    verification_uri: 'https://x.test',
    expires_in: 12,
    interval: 5,
  };
  for (const [error, message] of [
    ['access_denied', /refused/],
    ['expired_token', /expired/],
    ['authorization_pending', /expired/],
  ] as const) {
    let first = true;
    const result = await taste(['login'], {
      tokens: null,
      workos: () => {
        const answer: [number, object] = first ? [200, device] : [400, { error }];
        first = false;
        return answer;
      },
    });
    assert.equal(result.exit, 2);
    assert.match(result.err, message);
    assert.equal(result.saved.tokens, undefined);
  }
});

test('tokens are renewed when they run out or are refused, and removed when the session is over', async () => {
  const renewed: [number, object] = [200, { access_token: 'new', refresh_token: 'r2' }];
  for (const accessToken of [jwt(5), jwt(3000)]) {
    const result = await taste(['whoami'], {
      tokens: { accessToken, refreshToken: 'r1' },
      accepts: ['new'],
      workos: () => renewed,
    });
    if (accessToken === jwt(5))
      assert.deepEqual(result.saved.tokens, { accessToken: 'new', refreshToken: 'r2' });
  }
  const refused = await taste(['check', 'cool-dates'], {
    polls: [report('green')],
    accepts: ['new'],
    workos: () => renewed,
  });
  assert.deepEqual([refused.exit, refused.saved.tokens?.accessToken], [0, 'new']);
  const over = await taste(['check', 'cool-dates'], {
    polls: [report('green')],
    accepts: [],
    workos: () => [400, {}],
  });
  assert.deepEqual([over.exit, over.saved.tokens], [2, undefined]);
  assert.match(over.err, /taste login/);
});

test('logout forgets the tokens', async () => {
  const result = await taste(['logout']);
  assert.deepEqual([result.exit, result.saved.tokens], [0, undefined]);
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
    points: 60,
    note: nasty,
  } as const;
  const result = await taste(['check', 'cool-dates'], {
    saved: report('red', { evidence: [evidence], summary: nasty, explanation: nasty, notTested: [nasty] }),
  });
  // biome-ignore lint/suspicious/noControlCharactersInRegex: looking for exactly these.
  assert.doesNotMatch(result.out, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202e\u200b]/);
});

test('bad names, commands and servers are refused before anything is sent', async () => {
  for (const argv of [
    ['check'],
    ['check', '../x'],
    ['add', 'https://evil.com/x.tgz'],
    ['check', 'a', 'b'],
    ['nope'],
    ['check', 'x', '--what'],
  ]) {
    const result = await taste(argv);
    assert.deepEqual([result.exit, result.requests, result.npm], [2, [], []], argv.join(' '));
  }
  assert.equal(checkServer('http://localhost:3000/x'), 'http://localhost:3000');
  assert.equal(checkServer('https://example.com'), 'https://example.com');
  for (const bad of ['http://example.com', 'ftp://x', 'nonsense']) assert.throws(() => checkServer(bad), bad);
});
