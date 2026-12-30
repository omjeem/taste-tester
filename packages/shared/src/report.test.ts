import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FAILED_TEXT, resultText, VERDICT_TEXT, type Verdict, worseVerdict } from './report.ts';

const all: Verdict[] = ['green', 'yellow', 'red', 'not_tested'];

test('only two green phases make a green result', () => {
  for (const a of all)
    for (const b of all) {
      const result = worseVerdict(a, b);
      assert.equal(result === 'green', a === 'green' && b === 'green', `${a} + ${b} = ${result}`);
      assert.equal(result, worseVerdict(b, a));
    }
});

test('evidence outranks a phase that was not tested', () => {
  assert.equal(worseVerdict('not_tested', 'red'), 'red');
  assert.equal(worseVerdict('yellow', 'not_tested'), 'yellow');
  assert.equal(worseVerdict('green', 'not_tested'), 'not_tested');
});

test('a failed scan never reads as a good result', () => {
  for (const verdict of [...all, null]) assert.equal(resultText({ status: 'failed', verdict }), FAILED_TEXT);
  assert.equal(resultText({ status: 'done', verdict: null }), FAILED_TEXT);
});

test('the wording never promises safety', () => {
  for (const text of [...Object.values(VERDICT_TEXT), FAILED_TEXT])
    assert.doesNotMatch(text, /safe|secure|verified/i);
});
