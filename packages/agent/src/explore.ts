import type { Coverage } from '@taste/shared';
import { sampleScript } from './samples.ts';
import type { Explored, Subject, UsageTools } from './types.ts';

export type ExploreInput = { subject: Subject; tools: UsageTools };

/** Loads the package, or runs its command if it cannot be loaded, and then calls its functions. */
export async function explore({ subject, tools }: ExploreInput): Promise<Explored> {
  const loaded = await tools.runImport('Load the package first, to see what it offers.');
  let tested = loaded.ok;
  if (!loaded.ok && subject.commands.length > 0) {
    tested = (await tools.runCli('It could not be loaded as a library, so try the command that it adds.')).ok;
  }
  if (!loaded.ok) return { tested, coverage: null, guided: false };

  const called = new Set<string>();
  const sampled = new Set<string>();
  const untried = loaded.functions.filter((name) => !called.has(name));
  if (untried.length > 0) {
    const reason = 'Call every function that was not tried yet with simple sample values.';
    for (const name of (await tools.runUsageScript(reason, sampleScript(untried))).called) sampled.add(name);
  }
  return { tested, coverage: coverageOf(loaded.functions, called, sampled), guided: false };
}

export function coverageOf(functions: string[], called: Set<string>, sampled: Set<string>): Coverage {
  return {
    total: functions.length,
    tested: functions.filter((name) => called.has(name)),
    sampled: functions.filter((name) => !called.has(name) && sampled.has(name)),
    untested: functions.filter((name) => !called.has(name) && !sampled.has(name)),
  };
}
