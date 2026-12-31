import type { Llm } from '@taste/llm';
import type { Coverage } from '@taste/shared';
import { z } from 'zod';
import { checkCode, withoutFences, wrapCode } from './check-code.ts';
import { isHonest } from './explain.ts';
import { EXPLORE_INSTRUCTIONS, explorePrompt, type PastStep } from './prompt.ts';
import { sampleScript } from './samples.ts';
import type { Explored, ImportOutcome, Subject, UsageTools } from './types.ts';

/** Loading the package is the first of these. */
export const MAX_STEPS = 5;
export const LOAD_REASON = 'Load the package first, to see what it offers.';
export const SAMPLE_REASON = 'Call every function that was not tried yet with simple sample values.';
/** Below this there is no time for another step and for saving the result. */
const ENOUGH_SECONDS = 60;

export type ExploreInput = {
  subject: Subject;
  tools: UsageTools;
  /** Null when there is no language model. Everything else still works. */
  llm: Llm | null;
  secondsLeft: () => number;
  log?: (message: string) => void;
};

const decision = z.object({
  tool: z.enum(['run_usage_script', 'run_cli', 'finish']),
  reason: z.string().min(1).max(300),
  code: z.string().max(8000).nullable(),
});
type Decision = z.infer<typeof decision>;

/**
 * Uses a package in different ways. The model only chooses what to try. What it writes is saved and shown, but
 * the result comes from the recordings and the rules alone.
 */
export async function explore(input: ExploreInput): Promise<Explored> {
  const { subject, tools } = input;
  const loaded = await tools.runImport(LOAD_REASON);
  const called = new Set<string>();
  const history: PastStep[] = [{ tool: 'run_import', reason: '', outcome: loaded }];
  let tested = loaded.ok;
  let triedCli = false;
  let guided = false;
  let withoutProgress = 0;

  for (let step = 2; input.llm && step <= MAX_STEPS && input.secondsLeft() > ENOUGH_SECONDS; step++) {
    const untested = loaded.functions.filter((name) => !called.has(name));
    if (loaded.ok ? untested.length === 0 && (triedCli || subject.commands.length === 0) : triedCli) break;
    const next = await decide(input, input.llm, { loaded, called, untested, history, triedCli });
    if (!next) break;
    guided = true;

    if (next.tool === 'run_usage_script' && next.code && loaded.ok) {
      const outcome = await tools.runUsageScript(next.reason, wrapCode(next.code));
      const before = called.size;
      for (const name of outcome.called) if (loaded.functions.includes(name)) called.add(name);
      history.push({ tool: next.tool, reason: next.reason, outcome });
      withoutProgress = called.size > before ? 0 : withoutProgress + 1;
      if (withoutProgress === 2) break;
    } else if (next.tool === 'run_cli' && subject.commands.length > 0 && !triedCli) {
      const outcome = await tools.runCli(next.reason);
      triedCli = true;
      tested ||= outcome.ok;
      history.push({ tool: next.tool, reason: next.reason, outcome });
    } else {
      if (next.tool === 'finish') tools.finish(next.reason);
      break;
    }
  }

  if (!tested && !triedCli && subject.commands.length > 0) {
    tested = (await tools.runCli('It could not be loaded as a library, so try the command that it adds.')).ok;
  }

  // Needs no model, so hidden behaviour can be found even when none is available.
  const sampled = new Set<string>();
  const untried = loaded.functions.filter((name) => !called.has(name));
  if (loaded.ok && untried.length > 0 && input.secondsLeft() > ENOUGH_SECONDS / 2) {
    const { called: names } = await tools.runUsageScript(SAMPLE_REASON, sampleScript(untried));
    for (const name of names) sampled.add(name);
  }
  return { tested, coverage: loaded.ok ? coverageOf(loaded.functions, called, sampled) : null, guided };
}

const PLAIN_REASONS: Record<Decision['tool'], string> = {
  run_usage_script: 'Try more of its functions.',
  run_cli: 'Try the command that it adds.',
  finish: 'Another step would not show anything new.',
};

type State = {
  loaded: ImportOutcome;
  called: Set<string>;
  untested: string[];
  history: PastStep[];
  triedCli: boolean;
};

/** Asks for the next step. A script that breaks our rules is sent back once. */
async function decide(input: ExploreInput, llm: Llm, state: State): Promise<Decision | null> {
  let problem: string | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    let answer: Decision;
    try {
      answer = await llm.ask({
        instructions: EXPLORE_INSTRUCTIONS,
        text: explorePrompt({
          subject: input.subject,
          loaded: state.loaded,
          untested: state.untested,
          tested: [...state.called],
          history: state.history,
          triedCli: state.triedCli,
          problem,
        }),
        answer: decision,
        timeoutMs: Math.min(45_000, (input.secondsLeft() - ENOUGH_SECONDS / 2) * 1000),
      });
    } catch (error) {
      input.log?.(`The language model could not choose a step: ${(error as Error).message}`);
      return null;
    }
    // These words end up in the report, so they follow the same rule as the rest of it.
    if (!isHonest(answer.reason, 'green')) answer = { ...answer, reason: PLAIN_REASONS[answer.tool] };
    if (answer.tool !== 'run_usage_script') return answer;
    const code = withoutFences(answer.code ?? '');
    problem = code.trim() ? checkCode(code) : 'there was no code.';
    if (!problem) return { ...answer, code };
  }
  input.log?.(`The language model wrote a script that was not allowed: ${problem}`);
  return null;
}

export function coverageOf(functions: string[], called: Set<string>, sampled: Set<string>): Coverage {
  return {
    total: functions.length,
    tested: functions.filter((name) => called.has(name)),
    sampled: functions.filter((name) => !called.has(name) && sampled.has(name)),
    untested: functions.filter((name) => !called.has(name) && !sampled.has(name)),
  };
}
