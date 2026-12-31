import { FIXED_REASONS, type Step } from '@taste/shared';
import { coverageOf } from './explore.ts';
import type { Explored, UsageTools } from './types.ts';

/** Below this there is no time for another script and for saving the result. */
const ENOUGH_SECONDS = 40;

/**
 * Uses an older version in exactly the same way as a newer one was used before. With other scripts, something could look
 * new only because nobody tried it the last time. It needs no language model.
 */
export async function replay(input: {
  /** The steps of the newer version. */
  steps: Step[];
  tools: UsageTools;
  secondsLeft: () => number;
}): Promise<Explored> {
  const { steps, tools, secondsLeft } = input;
  const loaded = await tools.runImport(FIXED_REASONS.load);
  let tested = loaded.ok;
  const called = new Set<string>();
  const sampled = new Set<string>();
  for (const { tool, reason, script } of steps) {
    if (secondsLeft() < ENOUGH_SECONDS) break;
    if (tool === 'run_cli') tested = (await tools.runCli(reason)).ok || tested;
    if (tool === 'run_usage_script' && script && loaded.ok) {
      const names = reason === FIXED_REASONS.samples ? sampled : called;
      for (const name of (await tools.runUsageScript(reason, script)).called) names.add(name);
    }
  }
  return {
    tested,
    coverage: loaded.ok ? coverageOf(loaded.functions, called, sampled) : null,
    guided: false,
  };
}
