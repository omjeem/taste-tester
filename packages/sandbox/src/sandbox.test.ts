import assert from 'node:assert/strict';
import { test } from 'node:test';
import { brotliCompressSync } from 'node:zlib';
import { loadAssets } from './assets.ts';
import { createSandbox, SandboxError, type SandboxErrorCode } from './index.ts';

const VERSION = loadAssets().version;
type Call = { method: string; path: string; token: string; body: Record<string, unknown> };
type Script = Partial<{
  status: string[];
  restore: object[];
  state: string;
  collected: object;
  exec: object;
  policy: unknown;
  attenuate: number;
}>;

/** A pretend Sprites API that remembers every request. */
function fake(script: Script = {}) {
  const calls: Call[] = [];
  const statuses = [...(script.status ?? ['running'])];
  const restores = [...(script.restore ?? [{ type: 'complete' }])];
  let rules: unknown = [];
  const next = <T>(list: T[]): T => (list.length > 1 ? list.shift() : list[0]) as T;

  const answer = (call: Call): [number, unknown] => {
    if (call.path === '/tokens/attenuate') {
      return script.attenuate ? [script.attenuate, { error: 'no' }] : [200, { token: 'weak-token' }];
    }
    if (call.path.endsWith('/restore')) return [200, next(restores)];
    if (call.path.endsWith('/start')) return [200, { type: 'sprite_resumed' }];
    if (call.path.endsWith('/policy/network')) {
      if (call.method === 'POST') rules = call.body.rules;
      return [200, { rules: script.policy ?? rules }];
    }
    if (call.path.endsWith('/exec')) {
      const argv = call.body.argv as string[];
      const text = argv.join(' ');
      if (text.includes('/var/lib/taste/ready')) {
        return [200, { type: 'exec', exit_status: 0, stdout: script.state ?? `${VERSION}\nfresh\n0\n0\n` }];
      }
      if (text.includes('collect.mjs')) {
        return [200, { type: 'exec', exit_status: 0, stdout: JSON.stringify(script.collected ?? {}) }];
      }
      return [200, script.exec ?? { type: 'exec', exit_status: 0, stdout: '', stderr: '' }];
    }
    return [200, { status: next(statuses) }];
  };

  const sandbox = (testSprites = ['taste-test-1']) =>
    createSandbox({
      apiBaseUrl: 'https://api.test',
      token: 'full-token',
      testSprites,
      sleep: async () => {},
      fetch: async (url, init) => {
        const call: Call = {
          method: init?.method ?? 'GET',
          path: String(url).replace('https://api.test', ''),
          token: new Headers(init?.headers).get('authorization') ?? '',
          body: typeof init?.body === 'string' ? JSON.parse(init.body) : {},
        };
        calls.push(call);
        const [status, body] = answer(call);
        return new Response(`${JSON.stringify(body)}\n`, { status });
      },
    });
  return { sandbox, calls, paths: () => calls.map((call) => `${call.method} ${call.path}`) };
}

const code = (wanted: SandboxErrorCode) => (error: unknown) =>
  error instanceof SandboxError && error.code === wanted;

test('reset refuses taste-main and never sends a request, even if the settings list it', async () => {
  for (const list of [['taste-test-1'], ['taste-main'], ['taste-main', 'taste-test-1']]) {
    const api = fake();
    await assert.rejects(api.sandbox(list).reset('taste-main', 'v1'), code('refused'));
    assert.deepEqual(api.calls, []);
  }
});

test('no operation touches a Sprite that is not a listed test Sprite', async () => {
  for (const name of ['taste-main', 'taste-test-2', 'taste-test-1/../taste-main', 'other', '']) {
    const api = fake();
    const s = api.sandbox();
    const all = [
      s.reset(name, 'v1'),
      s.prepare(name),
      s.setNetworkPolicy(name, 'none'),
      s.run(name, { name: 'x', argv: ['true'], timeoutSeconds: 1 }),
      s.readFile(name, '/x'),
      s.writeFile(name, '/x', ''),
      s.killAll(name),
      s.sleep(name),
      s.blockedTraffic(name, 0, 1),
    ];
    for (const result of await Promise.allSettled(all)) {
      assert.ok(result.status === 'rejected' && code('refused')(result.reason), name);
    }
    assert.deepEqual(api.calls, []);
  }
});

test('works only with a copy of the token that is limited to the test Sprites', async () => {
  const api = fake();
  await api.sandbox(['taste-test-1', 'taste-test-2']).reset('taste-test-1', 'v1');
  const [first, ...rest] = api.calls;
  assert.equal(first?.path, '/tokens/attenuate');
  const allowed = first?.body.sprites as Record<string, string[]>;
  assert.deepEqual(Object.keys(allowed), ['taste-test-1', 'taste-test-2']);
  for (const action of ['destroy', 'create', 'fork'])
    assert.equal(allowed['taste-test-1']?.includes(action), false);
  assert.ok(rest.length > 0);
  for (const call of rest) assert.equal(call.token, 'Bearer weak-token', call.path);
});

test('does nothing at all when the token cannot be limited', async () => {
  const api = fake({ attenuate: 403 });
  await assert.rejects(api.sandbox().reset('taste-test-1', 'v1'), /could not be limited/);
  assert.deepEqual(api.paths(), ['POST /tokens/attenuate']);
});

test('wakes a sleeping Sprite before it asks for a restore', async () => {
  const api = fake({ status: ['suspended', 'running'] });
  await api.sandbox().reset('taste-test-1', 'v1');
  const paths = api.paths();
  const start = paths.indexOf('POST /sprites/taste-test-1/start');
  const restore = paths.indexOf('POST /sprites/taste-test-1/checkpoints/v1/restore');
  assert.ok(start > 0 && restore > start, paths.join('\n'));
});

test('notices an error that arrives inside a successful answer', async () => {
  const api = fake({
    restore: [{ type: 'error', code: 'checkpoint_not_found', error: 'No such checkpoint.' }],
  });
  await assert.rejects(api.sandbox().reset('taste-test-1', 'v9'), /checkpoint_not_found/);
});

test('waits when the Sprite is busy with an earlier operation, then tries again', async () => {
  const busy = { type: 'error', error: { code: 'sprite_operation_in_progress', message: 'busy' } };
  const api = fake({ restore: [busy, busy, { type: 'complete' }] });
  await api.sandbox().reset('taste-test-1', 'v1');
  assert.equal(api.paths().filter((path) => path.endsWith('/restore')).length, 3);
});

test('a reset fails unless the Sprite is proven clean', async () => {
  const cases: [string, SandboxErrorCode][] = [
    [`${VERSION}\nused\n0\n0`, 'not_clean'],
    [`${VERSION}\nfresh\n1\n0`, 'not_clean'],
    [`${VERSION}\nfresh\n0\n2`, 'not_clean'],
    ['', 'not_clean'],
    ['older\nfresh\n0\n0', 'needs_preparing'],
  ];
  for (const [state, wanted] of cases) {
    await assert.rejects(
      fake({ state }).sandbox().reset('taste-test-1', 'v1'),
      code(wanted),
      JSON.stringify(state),
    );
  }
});

test('a network policy that did not take effect is an error', async () => {
  const api = fake({ policy: [{ include: 'defaults' }] });
  await assert.rejects(api.sandbox().setNetworkPolicy('taste-test-1', 'none'), code('not_contained'));
  await fake().sandbox().setNetworkPolicy('taste-test-1', 'none');
});

test('passes a command on as a list, and reads back how it ended', async () => {
  const collected = (ended: string | null) => ({
    ended,
    trace: brotliCompressSync('the trace').toString('base64'),
    env: null,
    output: '{}',
    baitCopies: [],
  });
  const command = { name: 'step-1', argv: ['node', '-e', 'a b; $(id)'], timeoutSeconds: 5 };
  const run = async (ended: string | null) => {
    const api = fake({ collected: collected(ended) });
    return { api, result: await api.sandbox().run('taste-test-1', command) };
  };

  const { api, result } = await run('exit-code exited 7');
  assert.deepEqual([result.exitCode, result.timedOut, result.trace], [7, false, 'the trace']);
  const sent = api.calls.find((call) => call.path.endsWith('/exec'))?.body;
  assert.deepEqual(sent?.argv, ['/usr/local/sbin/taste-run', 'step-1', '5', 'node', '-e', 'a b; $(id)']);

  const slow = (await run('timeout killed KILL')).result;
  assert.deepEqual([slow.exitCode, slow.timedOut], [null, true]);
  const leftover = (await run('timeout exited 0')).result;
  assert.deepEqual(
    [leftover.exitCode, leftover.timedOut],
    [0, false],
    'only what it left behind was stopped',
  );
  const crashed = (await run('signal killed SEGV')).result;
  assert.deepEqual([crashed.exitCode, crashed.timedOut], [null, false]);
  await assert.rejects(run(null), code('not_contained'), 'it never started inside the locked-down unit');
});
