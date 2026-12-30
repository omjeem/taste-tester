import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';
import { createLlm, LlmError, type LlmErrorCode, type LlmSettings } from './index.ts';

const DIRECT: LlmSettings = {
  kind: 'direct',
  baseUrl: 'https://gemini.test',
  model: 'some-model',
  apiKey: 'the-key',
};
const CONNECTOR: LlmSettings = {
  kind: 'connector',
  baseUrl: 'http://sprite.internal/v1/gateway/gemini/abc',
  model: 'some-model',
};
const answer = z.object({ word: z.string() });
const question = { instructions: 'be brief', text: 'say hi', answer };

const good = (text = '{"word":"hi"}') =>
  [200, { candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }] }] as const;

function llm(settings: LlmSettings, answers: (readonly [number, unknown] | Error)[]) {
  const requests: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
  const waits: number[] = [];
  const client = createLlm(settings, {
    sleep: async (ms) => void waits.push(ms),
    fetch: async (url, init) => {
      requests.push({
        url: String(url),
        headers: new Headers(init?.headers),
        body: JSON.parse(String(init?.body)),
      });
      const next = answers.length > 1 ? answers.shift() : answers[0];
      if (!next || next instanceof Error) throw next ?? new Error('nothing to answer');
      return new Response(JSON.stringify(next[1]), { status: next[0] });
    },
  });
  return { client, requests, waits };
}
const code = (wanted: LlmErrorCode) => (error: unknown) => error instanceof LlmError && error.code === wanted;

test('sends no key at all through the connector', async () => {
  const { client, requests } = llm(CONNECTOR, [good()]);
  assert.deepEqual(await client.ask(question), { word: 'hi' });
  const [request] = requests;
  assert.equal(
    request?.url,
    'http://sprite.internal/v1/gateway/gemini/abc/v1beta/models/some-model:generateContent',
  );
  assert.deepEqual(
    [...(request?.headers.keys() ?? [])],
    ['content-type'],
    'no authorization and no key header',
  );
  assert.equal(JSON.stringify(request).includes('key='), false);
});

test('sends the key only in its header when Gemini is called directly', async () => {
  const { client, requests } = llm(DIRECT, [good()]);
  await client.ask(question);
  const [request] = requests;
  assert.equal(request?.headers.get('x-goog-api-key'), 'the-key');
  assert.equal(request?.url.includes('the-key') || JSON.stringify(request?.body).includes('the-key'), false);
});

test('waits longer each time when the service is busy, then gives up', async () => {
  const busy = [429, {}] as const;
  const recovered = llm(DIRECT, [busy, [503, {}], good()]);
  assert.deepEqual(await recovered.client.ask(question), { word: 'hi' });
  assert.deepEqual(recovered.waits, [1500, 4000]);

  const never = llm(DIRECT, [busy]);
  await assert.rejects(never.client.ask(question), code('unavailable'));
  assert.equal(never.requests.length, 4);
  await assert.rejects(llm(DIRECT, [new TypeError('network')]).client.ask(question), code('unavailable'));
});

test('the check at startup works directly and through the connector', async () => {
  // The connector passes on only a few addresses. Asking for one model by its name is not among them.
  const passedOn = /\/v1beta\/models\/[\w.-]+:(generateContent|countTokens)$/;
  const gateway = (models: string[]) =>
    createLlm(CONNECTOR, {
      fetch: async (url, init) => {
        if (init?.method !== 'POST' || !passedOn.test(String(url)))
          return Response.json({ error: 'endpoint is not supported' }, { status: 403 });
        const known = models.some((model) => String(url).includes(`/${model}:`));
        return known ? Response.json({ totalTokens: 1 }) : Response.json({}, { status: 404 });
      },
    });
  await gateway(['some-model']).check();
  await assert.rejects(gateway(['another-model']).check(), code('no_such_model'));

  const { client, requests } = llm(DIRECT, [[200, { totalTokens: 1 }]]);
  await client.check();
  assert.equal(requests[0]?.headers.get('x-goog-api-key'), 'the-key');
  await assert.rejects(llm(DIRECT, [new Error('offline')]).client.check(), code('unavailable'));
});

test('stops at once for a wrong model or a refused key, without repeating the key', async () => {
  for (const [status, wanted] of [
    [404, 'no_such_model'],
    [400, 'unavailable'],
    [403, 'unavailable'],
  ] as const) {
    const { client, requests } = llm(DIRECT, [[status, { error: { message: 'bad key the-key' } }]]);
    await assert.rejects(
      client.ask(question),
      (error) => code(wanted)(error) && !(error as Error).message.includes('the-key'),
    );
    assert.equal(requests.length, 1);
  }
});

test('an answer with the wrong shape is never passed on', async () => {
  for (const text of ['not json', '{"other":1}', '[]', '']) {
    await assert.rejects(llm(DIRECT, [good(text)]).client.ask(question), code('bad_answer'), text);
  }
  const second = llm(DIRECT, [good('oops'), good()]);
  assert.deepEqual(await second.client.ask(question), { word: 'hi' }, 'it asks once more');
});

test('does not wait past the time limit', async () => {
  const { client, waits } = llm(DIRECT, [[503, {}]]);
  await assert.rejects(client.ask({ ...question, timeoutMs: 1000 }), code('unavailable'));
  assert.deepEqual(waits, []);
});
