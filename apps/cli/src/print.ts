import { type Coverage, coverageText, type Evidence, resultText, type ScanReport } from '@taste/shared';

export type Style = { color: boolean };
type Look = 'green' | 'yellow' | 'red' | 'grey' | 'bold' | 'dim';
const CODES: Record<Look, [number, number]> = {
  green: [32, 39],
  yellow: [33, 39],
  red: [31, 39],
  grey: [90, 39],
  bold: [1, 22],
  dim: [2, 22],
};

/**
 * Text from a package could hold codes that move the cursor, hide lines or rename the window. Only plain
 * characters are ever printed.
 */
export function plain(text: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: these are exactly the characters to remove.
  return text.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, '');
}

export function paint({ color }: Style) {
  return (look: Look, text: string) =>
    color ? `\u001b[${CODES[look][0]}m${text}\u001b[${CODES[look][1]}m` : text;
}

const LOOKS = { green: 'green', yellow: 'yellow', red: 'red', not_tested: 'grey' } as const;
/** Every result starts with its own sign, so it can be told apart without colour. */
const SIGNS = { green: '(o)', yellow: '/!\\', red: '[X]', not_tested: '( )', failed: '[-]' } as const;
const MOST_LINES = 12;

export function reportLines(report: ScanReport, link: string, style: Style): string[] {
  const c = paint(style);
  const failed = report.status !== 'done' || !report.verdict;
  const look = failed || !report.verdict ? 'grey' : LOOKS[report.verdict];
  const sign = failed || !report.verdict ? SIGNS.failed : SIGNS[report.verdict];
  const lines = [
    '',
    `  ${c(look, `${sign} ${c('bold', resultText(report))}`)}   ${plain(report.package)}@${plain(report.version)}`,
  ];
  if (report.demo) lines.push('      This is a demo package that we wrote.');
  const reason = failed ? `${report.error ?? ''} There is no result.` : (report.summary ?? '');
  lines.push(...wrap(plain(reason), 76).map((line) => `      ${line}`), '');

  const counted = report.evidence.filter((evidence) => evidence.points > 0);
  for (const evidence of counted.slice(0, MOST_LINES)) lines.push(...evidenceLines(evidence, c));
  if (counted.length > MOST_LINES) lines.push(`      and ${counted.length - MOST_LINES} more in the report`);
  if (counted.length > 0) lines.push('');

  if (report.explanation) {
    lines.push(...wrap(plain(report.explanation), 76).map((line) => `      ${line}`));
    lines.push(c('dim', '      A language model wrote this. It did not decide the result.'), '');
  } else if (counted.length > 0) {
    lines.push(c('dim', '      Explanation unavailable.'), '');
  }
  if (!failed) lines.push(`      Tested: ${tested(report, report.coverage)}`);
  for (const gap of report.notTested)
    lines.push(...wrap(`Not tested: ${plain(gap)}`, 76).map((line) => `      ${line}`));
  lines.push(`      ${c('dim', link)}`, '');
  return lines;
}

function evidenceLines(evidence: Evidence, c: ReturnType<typeof paint>): string[] {
  const when = evidence.phase === 'install' ? 'installing' : 'using';
  const points = `+${evidence.points}`.padStart(5);
  return [
    `${c('bold', points)} ${plain(evidence.note)} ${c('dim', `(${when})`)}`,
    `      ${plain(evidence.target).slice(0, 200)}`,
  ];
}

function tested(report: ScanReport, coverage: Coverage | null): string {
  const parts = [report.installVerdict === 'not_tested' ? 'not the install' : 'the install'];
  if (coverage) parts.push('loading it');
  if (report.steps.some((step) => step.tool === 'run_cli' && step.exitCode === 0))
    parts.push('its command with --help');
  return `${parts.join(', ')}. ${coverage ? coverageText(coverage) : ''}`.trim();
}

export function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  return line ? [...lines, line] : lines;
}

export function age(then: number, now: number): string {
  const minutes = Math.floor((now - then) / 60_000);
  if (minutes < 1) return 'just now';
  const [count, unit] =
    minutes < 60
      ? [minutes, 'minute']
      : minutes < 1440
        ? [Math.floor(minutes / 60), 'hour']
        : [Math.floor(minutes / 1440), 'day'];
  return `${count} ${unit}${count === 1 ? '' : 's'} ago`;
}

export function until(then: number, now: number): string {
  const minutes = Math.max(1, Math.ceil((then - now) / 60_000));
  const [count, unit] = minutes < 90 ? [minutes, 'minute'] : [Math.round(minutes / 60), 'hour'];
  return `in ${count} ${unit}${count === 1 ? '' : 's'}`;
}
