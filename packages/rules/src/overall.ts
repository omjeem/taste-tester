import {
  type Coverage,
  coverageText,
  type Evidence,
  type Phase,
  type ScanReport,
  type Verdict,
  worseVerdict,
} from '@taste/shared';
import type { News } from './compare.ts';
import { byImportance, type PhaseResult } from './evaluate.ts';

export type OverallInput = { install: PhaseResult; usage: PhaseResult; coverage: Coverage | null };
export type OverallResult = { verdict: Verdict; tags: string[]; summary: string };

const QUESTION = 'Does this fit what the package is for? If not, do not install it.';

/** The result is the worse of the two phases, with the tags of both and one sentence for the reader. */
export function overallResult({ install, usage, coverage }: OverallInput): OverallResult {
  const verdict = worseVerdict(install.verdict, usage.verdict);
  const findings = [...install.findings, ...usage.findings].sort(byImportance);
  return {
    verdict,
    tags: [...new Set(findings.flatMap(({ tag }) => tag ?? []))],
    summary: summarise(verdict, install, usage, coverage),
  };
}

type Result = Pick<ScanReport, 'verdict' | 'installVerdict' | 'usageVerdict' | 'summary'>;

/**
 * Many ordinary packages run an install script, so that alone is no reason to ask. A script that an older version did not
 * have is one: that is how packages were taken over before.
 */
export function withNews(result: Result, { lines }: News, evidence: Evidence[]): Result {
  const isNew = (phase: Phase) => evidence.some((line) => line.phase === phase && lines.includes(line.id));
  const raised = (verdict: Verdict | null, news: boolean) =>
    news && verdict === 'green' ? 'yellow' : verdict;
  const verdict = raised(result.verdict, lines.length > 0);
  return {
    verdict,
    installVerdict: raised(result.installVerdict, isNew('install')),
    usageVerdict: raised(result.usageVerdict, isNew('usage')),
    summary: verdict === result.verdict ? result.summary : QUESTION,
  };
}

function summarise(
  verdict: Verdict,
  install: PhaseResult,
  usage: PhaseResult,
  coverage: Coverage | null,
): string {
  if (verdict === 'red') return [install.alarm, usage.alarm].filter(Boolean).join(' ');
  if (verdict === 'yellow') return QUESTION;
  if (verdict === 'green') {
    // Without coverage it could not be loaded, so all we did was run the command that it adds.
    if (!coverage)
      return 'Nothing unusual was seen while installing it and running its command with --help. The rest of it was not tested.';
    const used = coverage.tested.length + coverage.sampled.length > 0;
    return `Nothing unusual was seen while installing and ${used ? 'using' : 'loading'} it. ${coverageText(coverage)}`;
  }
  if (install.verdict === 'not_tested')
    return 'Its install script did not run, so the install was not really tested.';
  return 'It installed without anything unusual, but it could not be loaded, so using it was not tested.';
}
