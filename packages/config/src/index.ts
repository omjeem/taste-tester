import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { loadEnvFile } from 'node:process';
import { z } from 'zod';

/** The only place in the project that reads environment variables. */

export type LlmConfig =
  | { kind: 'connector'; baseUrl: string; model: string }
  | { kind: 'direct'; baseUrl: string; model: string; apiKey: string };

export type LoginConfig = { clientId: string; apiKey: string; cookiePassword: string };

export type Config = {
  production: boolean;
  port: number;
  publicBaseUrl: string;
  databasePath: string;
  llm: LlmConfig;
  sprites: { apiBaseUrl: string; token: string; testSprites: string[] };
  /** Null only in development, before the WorkOS keys are filled in. */
  login: LoginConfig | null;
  /** Lets a developer start scans before login is set up. Always null in production. */
  devAccessToken: string | null;
  adminEmail: string;
  dailyScanLimit: number;
  /** Debug only: skip the reset after a scan. The reset before a scan always happens. */
  keepDirty: boolean;
};

export type Env = Record<string, string | undefined>;

export class ConfigError extends Error {
  readonly problems: string[];

  constructor(problems: string[]) {
    super(
      `The configuration has ${problems.length} problem(s):\n${problems.map((p) => `  - ${p}`).join('\n')}`,
    );
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

const GEMINI_DIRECT_URL = 'https://generativelanguage.googleapis.com';
export const TEST_SPRITE_PREFIX = 'taste-test-';

const httpUrl = z.url({ protocol: /^https?$/ }).transform((value) => value.replace(/\/+$/, ''));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  PUBLIC_BASE_URL: httpUrl.optional(),
  DATABASE_PATH: z.string().default('./data/taste.db'),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string({ error: 'is missing. Set it to the Gemini model to use.' }),
  LLM_BASE_URL: httpUrl.optional(),
  SPRITES_API_BASE_URL: httpUrl.default('https://api.sprites.dev/v1'),
  SPRITES_TOKEN: z.string({
    error: 'is missing. Create one in the Fly.io dashboard under Sprites > Tokens.',
  }),
  TEST_SPRITES: z.string({ error: `is missing. Example: ${TEST_SPRITE_PREFIX}1` }),
  WORKOS_CLIENT_ID: z.string().optional(),
  WORKOS_API_KEY: z.string().optional(),
  WORKOS_COOKIE_PASSWORD: z.string().min(32, 'must have at least 32 characters.').optional(),
  DEV_ACCESS_TOKEN: z.string().min(16, 'must have at least 16 characters.').optional(),
  ADMIN_EMAIL: z.email({ error: 'is missing or is not an email address.' }),
  DAILY_SCAN_LIMIT: z.coerce.number().int().min(1).max(1000).default(10),
  KEEP_DIRTY: z.enum(['0', '1', 'true', 'false']).default('0'),
});

/**
 * Checks every variable at once and reports all problems together.
 * Messages name the variable but never repeat its value.
 */
export function parseConfig(env: Env): Config {
  // An empty line such as "SPRITES_TOKEN=" means "not set".
  const filled = Object.fromEntries(Object.entries(env).filter(([, value]) => value?.trim()));
  const parsed = schema.safeParse(filled);
  const problems: string[] = [];

  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const name = String(issue.path[0]);
      problems.push(`${name} ${readable(issue)}`);
    }
  }

  const testSprites = [
    ...new Set(
      (filled.TEST_SPRITES ?? '')
        .split(',')
        .map((name) => name.trim())
        .filter(Boolean),
    ),
  ];
  if (testSprites.some((name) => !isTestSpriteName(name))) {
    problems.push(`TEST_SPRITES may only contain names that start with "${TEST_SPRITE_PREFIX}".`);
  }
  if (!filled.LLM_BASE_URL && !filled.GEMINI_API_KEY) {
    problems.push('LLM_BASE_URL or GEMINI_API_KEY is missing. Set one of them.');
  }

  const production = filled.NODE_ENV === 'production';
  const loginNames = ['WORKOS_CLIENT_ID', 'WORKOS_API_KEY', 'WORKOS_COOKIE_PASSWORD'] as const;
  const missingLogin = loginNames.filter((name) => !filled[name]);
  if (production) {
    for (const name of missingLogin) problems.push(`${name} is missing. Login is required in production.`);
    if (!filled.PUBLIC_BASE_URL) problems.push('PUBLIC_BASE_URL is missing. It is required in production.');
  }

  if (!parsed.success || problems.length > 0) throw new ConfigError(problems);

  const value = parsed.data;
  return {
    production,
    port: value.PORT,
    publicBaseUrl: value.PUBLIC_BASE_URL ?? `http://localhost:${value.PORT}`,
    databasePath: value.DATABASE_PATH,
    llm: chooseLlm(value),
    sprites: { apiBaseUrl: value.SPRITES_API_BASE_URL, token: value.SPRITES_TOKEN.trim(), testSprites },
    login:
      value.WORKOS_CLIENT_ID && value.WORKOS_API_KEY && value.WORKOS_COOKIE_PASSWORD
        ? {
            clientId: value.WORKOS_CLIENT_ID,
            apiKey: value.WORKOS_API_KEY,
            cookiePassword: value.WORKOS_COOKIE_PASSWORD,
          }
        : null,
    devAccessToken: production ? null : (value.DEV_ACCESS_TOKEN ?? null),
    adminEmail: value.ADMIN_EMAIL.toLowerCase(),
    dailyScanLimit: value.DAILY_SCAN_LIMIT,
    keepDirty: value.KEEP_DIRTY === '1' || value.KEEP_DIRTY === 'true',
  };
}

/** Loads the root .env file, if there is one, and checks everything. */
export function loadConfig(): Config {
  const file = findUp('.env');
  if (file) loadEnvFile(file);
  const config = parseConfig(process.env);
  const root = file ? dirname(file) : process.cwd();
  return { ...config, databasePath: resolve(root, config.databasePath) };
}

export function isTestSpriteName(name: string): boolean {
  return name.startsWith(TEST_SPRITE_PREFIX) && /^[a-z0-9-]+$/.test(name.slice(TEST_SPRITE_PREFIX.length));
}

/**
 * The connector rule: a connector URL wins, and then no key is kept at all, because the gateway adds it.
 * Otherwise the provider is called directly with the key.
 */
function chooseLlm(value: {
  LLM_BASE_URL?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL: string;
}): LlmConfig {
  if (value.LLM_BASE_URL)
    return { kind: 'connector', baseUrl: value.LLM_BASE_URL, model: value.GEMINI_MODEL };
  return {
    kind: 'direct',
    baseUrl: GEMINI_DIRECT_URL,
    model: value.GEMINI_MODEL,
    apiKey: value.GEMINI_API_KEY ?? '',
  };
}

function readable(issue: z.core.$ZodIssue): string {
  if (/^(is missing|must have)/.test(issue.message)) return issue.message;
  return 'has a value that is not allowed.';
}

function findUp(name: string): string | null {
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    if (existsSync(join(dir, name))) return join(dir, name);
    if (dirname(dir) === dir) return null;
  }
}
