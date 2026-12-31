import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Comparison,
  comparisonText,
  coverageText,
  type Evidence,
  FAILED_TEXT,
  linesOf,
  newFirst,
  noMachineText,
  resultText,
  type ScanReport,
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

test('puts what is new first, and finds the lines behind it', () => {
  const line = (id: number, tag: string, target: string) => ({ id, phase: 'usage', tag, target }) as Evidence;
  const servers = 'Contacts a.io and 2 more servers';
  const evidence = [
    line(1, servers, 'a.io'),
    line(2, servers, 'b.io'),
    line(3, servers, 'c.io'),
    line(4, 'Opens SSH keys', '~/.ssh/id_rsa'),
  ];
  const compared = { version: '1.0.0', state: 'done', news: ['Contacts c.io', 'Opens SSH keys'], only: null };
  const report = {
    tags: [servers, 'Opens SSH keys'],
    evidence,
    comparison: { ...compared, lines: [3, 4] },
  } as unknown as ScanReport;
  assert.deepEqual(newFirst(report), ['Contacts c.io', 'Opens SSH keys', servers]);
  const targets = (tag: string) => linesOf(report, tag).map(({ target }) => target);
  assert.deepEqual(targets('Contacts c.io'), ['c.io']);
  assert.deepEqual(targets(servers), ['a.io', 'b.io', 'c.io']);
  assert.deepEqual(targets('Opens SSH keys'), ['~/.ssh/id_rsa']);
  assert.deepEqual(newFirst({ tags: ['x'], comparison: null }), ['x']);
});

test('says what a comparison means, also when it is not complete', () => {
  const say = (over: Partial<Comparison>) =>
    comparisonText({ version: '1.0.0', state: 'done', news: [], lines: [], only: null, ...over });
  assert.equal(say({}), 'Nothing new since 1.0.0.');
  assert.match(say({ news: ['x'] }), /^"New" means that 1\.0\.0 did not do this\./);
  assert.match(say({ state: 'running' }), /^Testing 1\.0\.0 as well/);
  assert.match(say({ state: 'failed' }), /not known what is new/);
  assert.equal(
    say({ only: 'install' }),
    'Nothing new since 1.0.0. Only installing it could be compared, because using 1.0.0 could not be tested.',
  );
});

test('only says that something is wrong with the machines when it is', () => {
  for (const testMachines of ['ready', null] as const) assert.equal(noMachineText({ testMachines }), null);
  assert.match(noMachineText({ testMachines: 'none' }) ?? '', /says nothing about the package/);
  assert.match(noMachineText({ testMachines: 'broken' }) ?? '', /tried again/);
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
