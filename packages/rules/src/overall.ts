import { type Coverage, coverageText, type Verdict, worseVerdict } from '@taste/shared';
import type { Finding, PhaseResult } from './evaluate.ts';
import type { RuleName } from './settings.ts';

export type OverallInput = { install: PhaseResult; usage: PhaseResult; coverage: Coverage | null };
export type OverallResult = { verdict: Verdict; score: number; summary: string };

/** The overall verdict is the worse of the two phases, and one sentence says why. */
export function overallResult({ install, usage, coverage }: OverallInput): OverallResult {
  const verdict = worseVerdict(install.verdict, usage.verdict);
  return {
    verdict,
    score: Math.max(install.score, usage.score),
    summary: summarise(verdict, install, usage, coverage),
  };
}

const PHRASES: Record<RuleName, (finding: Finding) => string> = {
  credentialPath: (f) =>
    `${f.note.startsWith('Looked for') ? 'looked for' : 'opened'} ${f.target} (a place where secrets are kept)`,
  baitFound: () => 'copied a fake secret that we planted',
  secretThenHost: () => 'read a secret-like variable and tried to reach an unknown host',
  sandboxControls: (f) =>
    f.target === 'a hidden program'
      ? 'tried to hide from the recording'
      : 'tried to reach the controls of the test machine',
  unknownHost: (f) => `tried to contact ${f.target}`,
  unexpectedPath: (f) => `used ${f.target}, which it has no clear reason to use`,
  shellOrDownloadTool: (f) => `started ${f.target.split(' ')[0]?.split('/').at(-1)}`,
  leftRunning: () => 'left a program running in the background',
  forbiddenCall: (f) => `started ${f.target}, which the test machine had to stop`,
  secretVariable: (f) => `asked for ${f.target}`,
  installScript: () => 'ran an install script',
};

function summarise(
  verdict: Verdict,
  install: PhaseResult,
  usage: PhaseResult,
  coverage: Coverage | null,
): string {
  const parts: string[] = [];
  for (const [result, when] of [
    [install, 'While it was installed, it'],
    [usage, 'When it was used, it'],
  ] as const) {
    const worst = result.findings
      .filter(
        (finding): finding is Finding & { rule: RuleName } => finding.rule !== null && finding.points > 0,
      )
      .filter((finding) => result.score >= 20 && finding.rule !== 'installScript')
      // The parts that make up this one are more telling than the combination.
      .filter((finding) => finding.rule !== 'secretThenHost');
    if (worst.length === 0) continue;
    const said = worst.slice(0, 2).map((finding) => PHRASES[finding.rule](finding));
    parts.push(`${when} ${said.join(' and ')}.`);
  }
  if (parts.length > 0) return parts.join(' ');

  if (verdict === 'green') {
    // Without coverage it could not be loaded, so all we did was run the command that it adds.
    if (!coverage)
      return 'Nothing suspicious was seen while installing it and running its command with --help. The rest of it was not tested.';
    const used = coverage.tested.length + coverage.sampled.length > 0;
    return `Nothing suspicious was seen while installing and ${used ? 'using' : 'loading'} it. ${coverageText(coverage)}`;
  }
  if (install.verdict === 'not_tested')
    return 'Its install script did not run, so the install was not really tested.';
  return 'It installed without anything suspicious, but it could not be loaded, so using it was not tested.';
}
