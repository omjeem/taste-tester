import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isExactVersion, isValidPackageName, packagePath, parsePackageSpec } from './package-name.ts';

test('accepts plain, scoped and versioned names', () => {
  const cases: [string, string, string][] = [
    ['ms', 'ms', 'latest'],
    [' ms ', 'ms', 'latest'],
    ['ms@2.1.3', 'ms', '2.1.3'],
    ['@scope/name', '@scope/name', 'latest'],
    ['@scope/name@1.0.0-beta.1', '@scope/name', '1.0.0-beta.1'],
    ['react@^18.2.0', 'react', '^18.2.0'],
    ['react@next', 'react', 'next'],
    ['JSONStream', 'JSONStream', 'latest'],
  ];
  for (const [input, name, wanted] of cases) {
    assert.deepEqual(parsePackageSpec(input), { ok: true, value: { name, wanted } }, input);
  }
});

test('refuses anything that is not a registry package', () => {
  const bad = [
    '',
    '   ',
    './local',
    '../up',
    '/etc/passwd',
    'file:../x',
    'https://example.com/x.tgz',
    'git+ssh://git@github.com/a/b.git',
    'github:user/repo',
    'user/repo',
    'ms@npm:other@1.0.0',
    'ms@https://example.com/x.tgz',
    'ms@file:../x',
    'ms@github:a/b',
    '--global',
    '-g',
    '.hidden',
    '_private',
    'has space',
    'semi;colon',
    '$(id)',
    '`id`',
    'a\nb',
    'node_modules',
    '@scope',
    '@scope/',
    '@/name',
    `${'a'.repeat(215)}`,
    'ms@',
    'ms@1.0.0; id',
  ];
  for (const input of bad) assert.equal(parsePackageSpec(input).ok, false, JSON.stringify(input));
});

test('knows exact versions from ranges and tags', () => {
  assert.equal(isExactVersion('1.2.3'), true);
  assert.equal(isExactVersion('1.2.3-rc.1'), true);
  for (const v of ['^1.2.3', '1.2', 'latest', 'v1.2.3', '']) assert.equal(isExactVersion(v), false, v);
});

test('limits length and builds report links', () => {
  assert.equal(isValidPackageName('a'.repeat(214)), true);
  assert.equal(packagePath('@scope/name', '1.0.0+build'), '/packages/@scope/name/1.0.0%2Bbuild');
});
