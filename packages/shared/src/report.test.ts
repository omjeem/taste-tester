import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  coverageText,
  FAILED_TEXT,
  resultText,
  SHORT_TEXT,
  VERDICT_TEXT,
  type Verdict,
  worseVerdict,
} from './report.ts';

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

test('the wording never promises safety, and accuses nobody without an alarm', () => {
  for (const text of [...Object.values(VERDICT_TEXT), ...Object.values(SHORT_TEXT), FAILED_TEXT])
    assert.doesNotMatch(text, /safe|secure|verified/i);
  assert.doesNotMatch(VERDICT_TEXT.yellow, /suspicious|unusual|warning|danger/i);
  assert.equal(resultText({ status: 'done', verdict: 'yellow' }, SHORT_TEXT), 'Good to know');
});

test('describes coverage without overstating it', () => {
  const names = (n: number) => Array.from({ length: n }, (_, i) => `f${i}`);
  const cover = (tested: number, sampled: number, untested: number) =>
    coverageText({
      total: tested + sampled + untested,
      tested: names(tested),
      sampled: names(sampled),
      untested: names(untested),
    });
  assert.equal(cover(6, 0, 2), '6 of its 8 functions tested.');
  assert.equal(cover(3, 5, 0), '3 of its 8 functions tested, 5 more called with sample values only.');
  assert.equal(cover(0, 3, 0), '3 of its 3 functions called with sample values only.');
  assert.equal(cover(0, 0, 2), 'None of its 2 functions were called.');
  assert.equal(cover(0, 1, 0), 'Its only function was called with sample values only.');
  assert.equal(cover(0, 0, 0), 'It offers no functions to call.');
});
