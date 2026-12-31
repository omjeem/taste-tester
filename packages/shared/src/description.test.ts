import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plainDescription } from './description.ts';

test('keeps the words of a description and drops the decoration', () => {
  for (const [written, shown] of [
    [
      '[![NPM version](https://badge.fury.io/js/swagger-ui-dist.svg)](http://badge.fury.io/js/swagger-ui-dist)',
      null,
    ],
    ['AWS SDK for JavaScript', 'AWS SDK for JavaScript'],
    ['# **Fast** `glob` for [Node.js](https://nodejs.org)', 'Fast glob for Node.js'],
    ['![logo](x.png) A date library', 'A date library'],
    ['<p align="center">Parse <b>netrc</b> files</p>', 'Parse netrc files'],
    ['Checks a < b and snake_case names', 'Checks a < b and snake_case names'],
    ['Farbige Ausgabe \u2013 f\u00fcr das Terminal', 'Farbige Ausgabe \u2013 f\u00fcr das Terminal'],
    ['\u65e5\u4ed8\u30e9\u30a4\u30d6\u30e9\u30ea', '\u65e5\u4ed8\u30e9\u30a4\u30d6\u30e9\u30ea'],
    ['---', null],
    ['', null],
    [null, null],
  ] as const) {
    assert.equal(plainDescription(written), shown, String(written));
  }
});
