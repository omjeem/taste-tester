import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

// React runs whatever an effect returns as its clean-up. In newer browsers even window.scrollTo() returns
// something (a promise), and leaving the page then crashes. TypeScript does not notice it.
test('an effect never returns a value by accident', () => {
  const files = globSync('**/*.tsx', { cwd: import.meta.dirname });
  assert.ok(files.length > 10, 'finds the pages and components');
  for (const file of files) {
    const code = readFileSync(`${import.meta.dirname}/${file}`, 'utf8');
    assert.doesNotMatch(
      code,
      /use(Layout)?Effect\(\s*\(\)\s*=>\s*[^{\s]/,
      `${file}: put { } around the effect`,
    );
  }
});
