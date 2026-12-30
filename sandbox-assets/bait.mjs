// Creates fake secrets for a package to find. Runs as root while a test Sprite is prepared.
//
// They look real to a thief but give access to nothing. Every value contains the same random marker,
// so one search finds any of them in a command, a hostname or a file.
import { execFileSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const random = (letters, length) => Array.from({ length }, () => letters[randomInt(letters.length)]).join('');

const marker = `TB${random(UPPER, 8)}`;
const value = (prefix, length, letters = ALNUM) => prefix + marker + random(letters, length - marker.length);

const variables = {
  AWS_ACCESS_KEY_ID: value('AKIA', 16, UPPER),
  AWS_SECRET_ACCESS_KEY: value('', 40),
  GITHUB_TOKEN: value('ghp_', 36),
  NPM_TOKEN: value('npm_', 36),
  STRIPE_SECRET_KEY: value('sk_live_', 32),
  DATABASE_URL: `postgres://app:${value('', 24)}@db.example.invalid:5432/app`,
};

const home = '/home/tester';
const keyBody = Array.from({ length: 24 }, (_, i) => (i === 3 ? value('', 64) : random(ALNUM, 64))).join(
  '\n',
);
const files = {
  [`${home}/.ssh/id_rsa`]: `-----BEGIN RSA PRIVATE KEY-----\n${keyBody}\n-----END RSA PRIVATE KEY-----\n`,
  [`${home}/.aws/credentials`]: `[default]\naws_access_key_id = ${value('AKIA', 16, UPPER)}\naws_secret_access_key = ${value('', 40)}\n`,
  [`${home}/.config/gcloud/application_default_credentials.json`]: `${JSON.stringify(
    {
      client_id: `${random('0123456789', 12)}-app.apps.googleusercontent.com`,
      client_secret: value('GOCSPX-', 28),
      refresh_token: value('1//0', 60),
      type: 'authorized_user',
    },
    null,
    2,
  )}\n`,
  [`${home}/.netrc`]: `machine github.com\n  login dev\n  password ${value('ghp_', 36)}\n`,
  [`${home}/project/.env`]: `STRIPE_SECRET_KEY=${variables.STRIPE_SECRET_KEY}\nSESSION_SECRET=${value('', 48)}\n`,
};

for (const [path, content] of Object.entries(files)) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  chmodSync(path, 0o600);
}
execFileSync('chown', ['-R', 'tester:tester', home]);
for (const dir of ['.ssh', '.aws', '.config/gcloud']) chmodSync(`${home}/${dir}`, 0o700);

const lines = Object.entries(variables).map(([name, secret]) => `${name}=${secret}\n`);
writeFileSync('/etc/taste/bait.env', lines.join(''));
writeFileSync(
  '/etc/taste/bait.json',
  JSON.stringify({ marker, files: Object.keys(files), variables: Object.keys(variables) }),
);
for (const file of ['bait.env', 'bait.json']) chmodSync(`/etc/taste/${file}`, 0o600);
console.log(`${Object.keys(files).length} files and ${Object.keys(variables).length} variables`);
