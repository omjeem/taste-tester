import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigError, type Env, isTestSpriteName, parseConfig } from './index.ts';

const good: Env = {
  GEMINI_API_KEY: 'key-value-that-must-stay-hidden',
  GEMINI_MODEL: 'some-model',
  SPRITES_TOKEN: 'token-value-that-must-stay-hidden',
  TEST_SPRITES: 'taste-test-1, taste-test-2',
};

function problems(env: Env): string[] {
  try {
    parseConfig(env);
  } catch (error) {
    assert.ok(error instanceof ConfigError);
    return error.problems;
  }
  return [];
}

test('fills in defaults and tidies values', () => {
  const config = parseConfig(good);
  assert.equal(config.port, 3000);
  assert.equal(config.publicBaseUrl, 'http://localhost:3000');
  assert.deepEqual(config.dailyScans, { perVisitor: 10, forEveryone: 100 });
  assert.deepEqual(config.sprites.testSprites, ['taste-test-1', 'taste-test-2']);
});

test('a second computer can borrow its test Sprites, the main one cannot', () => {
  assert.equal(parseConfig(good).sprites.borrowFrom, null);
  assert.equal(parseConfig({ ...good, BORROW_FROM: 'fly-main' }).sprites.borrowFrom, 'fly-main');
  for (const odd of ['-oProxyCommand=x', 'a b', 'a;b', '$(x)'])
    assert.match(problems({ ...good, BORROW_FROM: odd }).join(), /BORROW_FROM/, odd);
  const main = { ...good, NODE_ENV: 'production', PUBLIC_BASE_URL: 'https://x.test', BORROW_FROM: 'other' };
  assert.match(problems(main).join(), /BORROW_FROM is not for production/);
});

test('uses the connector without keeping any key when LLM_BASE_URL is set', () => {
  const config = parseConfig({ ...good, LLM_BASE_URL: 'http://sprite.internal/v1/gateway/gemini/abc/' });
  assert.deepEqual(config.llm, {
    kind: 'connector',
    baseUrl: 'http://sprite.internal/v1/gateway/gemini/abc',
    model: 'some-model',
  });
  assert.equal(JSON.stringify(config.llm).includes('must-stay-hidden'), false);
});

test('calls Gemini directly when only a key is set', () => {
  const { llm } = parseConfig(good);
  assert.equal(llm.kind, 'direct');
  assert.equal(llm.model, 'some-model');
});

test('fails at startup when neither a connector nor a key is set', () => {
  assert.match(problems({ ...good, GEMINI_API_KEY: '' }).join(), /LLM_BASE_URL or GEMINI_API_KEY is missing/);
});

test('names every missing variable at once', () => {
  const text = problems({}).join('\n');
  for (const name of ['GEMINI_MODEL', 'SPRITES_TOKEN', 'TEST_SPRITES']) assert.match(text, new RegExp(name));
});

test('never prints a value in an error', () => {
  const secret = 'super-secret-value';
  const text = problems({
    ...good,
    PORT: secret,
    PUBLIC_BASE_URL: secret,
    DAILY_SCAN_LIMIT: secret,
    KEEP_DIRTY: secret,
    TEST_SPRITES: secret,
    NODE_ENV: secret,
  }).join('\n');
  assert.ok(text.includes('PORT') && text.includes('DAILY_SCAN_LIMIT'));
  assert.equal(text.includes(secret), false);
});

test('refuses to treat the main Sprite as a test Sprite', () => {
  assert.match(problems({ ...good, TEST_SPRITES: 'taste-test-1,taste-main' }).join(), /TEST_SPRITES/);
  for (const name of ['taste-main', 'taste-test-', 'taste-test-1/../taste-main', 'TASTE-TEST-1', ''])
    assert.equal(isTestSpriteName(name), false, name);
  assert.equal(isTestSpriteName('taste-test-1'), true);
});

test('production needs a public address, and settings that are no longer used do no harm', () => {
  const env = { ...good, NODE_ENV: 'production', ADMIN_EMAIL: 'not used', WORKOS_API_KEY: 'not-used-either' };
  assert.match(problems(env).join(), /PUBLIC_BASE_URL is missing/);
  const config = parseConfig({ ...env, PUBLIC_BASE_URL: 'https://example.com' });
  assert.equal(config.production, true);
  assert.doesNotMatch(JSON.stringify(config), /not.used/);
});
