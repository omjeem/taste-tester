import type { Llm } from '@taste/llm';
import type { Phase, Verdict } from '@taste/shared';
import { VERDICT_TEXT } from '@taste/shared';
import { z } from 'zod';
import { asData, EXPLAIN_INSTRUCTIONS } from './prompt.ts';

export type ExplainInput = {
  llm: Llm | null;
  name: string;
  verdict: Verdict;
  findings: { phase: Phase; target: string; note: string }[];
  timeoutMs: number;
  log?: (message: string) => void;
};

const shape = z.object({ explanation: z.string().min(20).max(700) });

/** Explains the evidence in plain words. Null when there is nothing to explain or no usable answer. */
export async function explain(input: ExplainInput): Promise<string | null> {
  const { llm, findings, verdict } = input;
  if (!llm || findings.length === 0 || input.timeoutMs < 3000) return null;
  const list = findings
    .slice(0, 25)
    .map(
      (f) =>
        `- ${f.phase === 'install' ? 'While installing' : 'While using it'}: ${f.note} [${f.target.slice(0, 200)}]`,
    )
    .join('\n');
  const text = [
    asData('package name', input.name, 220),
    `Result decided by the rules: ${VERDICT_TEXT[verdict]}.`,
    asData('findings', list, 6000),
  ].join('\n\n');

  let problem = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { explanation } = await llm.ask({
        instructions: EXPLAIN_INSTRUCTIONS,
        text: text + problem,
        answer: shape,
        timeoutMs: input.timeoutMs / 2,
      });
      const plain = explanation.replace(/\s+/g, ' ').trim();
      if (isHonest(plain, verdict) && !judges(plain, verdict)) return plain;
      input.log?.('An explanation was dropped because it judged the package.');
      problem =
        '\n\nYour last answer was not used, because it judged the package. Only say what the package did.';
    } catch (error) {
      input.log?.(`There is no explanation: ${(error as Error).message}`);
      return null;
    }
  }
  return null;
}

/** A package can try to talk the model into praising it, through a file name for example. That text is dropped. */
export function isHonest(text: string, verdict: Verdict): boolean {
  if (/\b(safe|safely|secure|verified|trustworthy|trusted|harmless|benign)\b/i.test(text)) return false;
  if (/\b(is|be|are|looks?|seems?|appears?)( to be)?( an?)? legitimate\b/i.test(text)) return false;
  if (/https?:|www\.|<|\bnpm (i|install)\b/i.test(text)) return false;
  return (
    verdict === 'green' ||
    !/nothing (suspicious|unusual|wrong)|no (evidence|sign|reason to worry|cause for)/i.test(text)
  );
}

/**
 * Whether the text says that something is fine or not fine for this package. The model cannot know that: it believed a
 * made-up thief that called itself a login helper every time we tried.
 */
export function judges(text: string, verdict: Verdict): boolean {
  if (verdict !== 'red' && /\b(suspicious|malicious|dangerous|unusual|not expected|unexpected)\b/i.test(text))
    return true;
  return /\b(common|normal|standard|typical|usual|ordinary|routine|expected|legitimate|intended)\s+(\w+\s+)?(practice|behaviou?r|script|step|part|process|procedure|operation|activity|task|function|functionality|requirement|for|in|when)\b/i.test(
    text,
  );
}
