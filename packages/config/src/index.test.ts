import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigError, type Env, isTestSpriteName, parseConfig } from './index.ts';

const good: Env = {
  GEMINI_API_KEY: 'key-value-that-must-stay-hidden',
  GEMINI_MODEL: 'some-model',
  SPRITES_TOKEN: 'token-value-that-must-stay-hidden',
  TEST_SPRITES: 'taste-test-1, taste-test-2',
  ADMIN_EMAIL: 'Admin@Example.com',
};
const login: Env = {
  WORKOS_CLIENT_ID: 'client_x',
  WORKOS_API_KEY: 'sk_x',
  WORKOS_COOKIE_PASSWORD: 'x'.repeat(32),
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
  assert.equal(config.dailyScanLimit, 10);
  assert.equal(config.adminEmail, 'admin@example.com');
  assert.deepEqual(config.sprites.testSprites, ['taste-test-1', 'taste-test-2']);
  assert.equal(config.login, null);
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
  for (const name of ['GEMINI_MODEL', 'SPRITES_TOKEN', 'TEST_SPRITES', 'ADMIN_EMAIL'])
    assert.match(text, new RegExp(name));
});

test('never prints a value in an error', () => {
  const secret = 'super-secret-value';
  const text = problems({
    ...good,
    PORT: secret,
    PUBLIC_BASE_URL: secret,
    ADMIN_EMAIL: secret,
    WORKOS_COOKIE_PASSWORD: secret,
    KEEP_DIRTY: secret,
    TEST_SPRITES: secret,
    NODE_ENV: secret,
  }).join('\n');
  assert.ok(text.includes('PORT') && text.includes('WORKOS_COOKIE_PASSWORD'));
  assert.equal(text.includes(secret), false);
});

test('refuses to treat the main Sprite as a test Sprite', () => {
  assert.match(problems({ ...good, TEST_SPRITES: 'taste-test-1,taste-main' }).join(), /TEST_SPRITES/);
  for (const name of ['taste-main', 'taste-test-', 'taste-test-1/../taste-main', 'TASTE-TEST-1', ''])
    assert.equal(isTestSpriteName(name), false, name);
  assert.equal(isTestSpriteName('taste-test-1'), true);
});

test('production needs login and a public address, and ignores the development token', () => {
  const env = { ...good, NODE_ENV: 'production', DEV_ACCESS_TOKEN: 'a-long-development-token' };
  assert.match(problems(env).join(), /WORKOS_API_KEY.*PUBLIC_BASE_URL/s);
  const config = parseConfig({ ...env, ...login, PUBLIC_BASE_URL: 'https://example.com' });
  assert.equal(config.devAccessToken, null);
  assert.equal(config.login?.clientId, 'client_x');
});
