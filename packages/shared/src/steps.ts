import type { Step } from './report.ts';

/** Why the app itself takes a step. The agent gives its own reason for each step that it chooses. */
export const FIXED_REASONS = {
  load: 'Load the package first, to see what it offers.',
  command: 'It could not be loaded as a library, so try the command that it adds.',
  samples: 'Call every function that was not tried yet with simple sample values.',
} as const;

const FIXED = new Set<string>(Object.values(FIXED_REASONS));

/** Whether the agent chose this step. The others are the same in every test and need no language model. */
export function chosenByAgent({ tool, reason }: Pick<Step, 'tool' | 'reason'>): boolean {
  return tool !== 'install' && tool !== 'run_import' && !FIXED.has(reason);
}
