import { type Coverage, coverageText, type Verdict, worseVerdict } from '@taste/shared';
import { byImportance, type PhaseResult } from './evaluate.ts';

export type OverallInput = { install: PhaseResult; usage: PhaseResult; coverage: Coverage | null };
export type OverallResult = { verdict: Verdict; tags: string[]; summary: string };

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

function summarise(
  verdict: Verdict,
  install: PhaseResult,
  usage: PhaseResult,
  coverage: Coverage | null,
): string {
  if (verdict === 'red') return [install.alarm, usage.alarm].filter(Boolean).join(' ');
  if (verdict === 'yellow') return 'Does this fit what the package is for? If not, do not install it.';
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
