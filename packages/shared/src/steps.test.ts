import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chosenByAgent, FIXED_REASONS } from './steps.ts';

test('only the steps that the agent chose count as its own', () => {
  assert.equal(chosenByAgent({ tool: 'run_usage_script', reason: 'Try to parse a date.' }), true);
  assert.equal(chosenByAgent({ tool: 'run_cli', reason: 'Try the command that it adds.' }), true);
  assert.equal(chosenByAgent({ tool: 'finish', reason: 'Every function was called.' }), true);

  assert.equal(chosenByAgent({ tool: 'install', reason: 'Install the exact version.' }), false);
  assert.equal(chosenByAgent({ tool: 'run_import', reason: FIXED_REASONS.load }), false);
  assert.equal(chosenByAgent({ tool: 'run_cli', reason: FIXED_REASONS.command }), false);
  assert.equal(chosenByAgent({ tool: 'run_usage_script', reason: FIXED_REASONS.samples }), false);
});
