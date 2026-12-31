import {
  type Coverage,
  comparisonText,
  coverageText,
  factsText,
  newFirst,
  type PackageFacts,
  resultText,
  type ScanReport,
  tagsOf,
} from '@taste/shared';

export type Style = { color: boolean };
type Look = 'green' | 'yellow' | 'cyan' | 'red' | 'grey' | 'bold' | 'dim';
const CODES: Record<Look, [number, number]> = {
  green: [32, 39],
  yellow: [33, 39],
  cyan: [36, 39],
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

const LOOKS = { green: 'green', yellow: 'cyan', red: 'red', not_tested: 'grey' } as const;
/** Every result starts with its own sign, so it can be told apart without colour. */
const SIGNS = { green: '(o)', yellow: '(i)', red: '[X]', not_tested: '( )', failed: '[-]' } as const;
const MOST_TAGS = 10;
const WIDTH = 76;

/** What somebody needs to decide. The files, scripts and explanations behind it are easier to read on the report's page. */
export function reportLines(
  report: ScanReport,
  facts: PackageFacts,
  link: string,
  style: Style,
  now: number,
): string[] {
  const c = paint(style);
  const failed = report.status !== 'done' || !report.verdict;
  const look = failed || !report.verdict ? 'grey' : LOOKS[report.verdict];
  const sign = failed || !report.verdict ? SIGNS.failed : SIGNS[report.verdict];
  const lines = [
    '',
    `  ${c(look, `${sign} ${c('bold', resultText(report))}`)}   ${plain(report.package)}@${plain(report.version)}`,
  ];
  const paragraph = (text: string) =>
    lines.push(...wrap(plain(text), WIDTH).map((line) => `      ${line}`), '');
  if (report.demo) lines.push('      This is a demo package that we wrote.');
  const known = factsText(facts, now).map(({ text, rare }) => (rare ? c('yellow', text) : text));
  if (known.length > 0) lines.push(`      ${known.join(', ')}`);

  // For tags that are only good to know, the sentence is a question about them, so it comes after them.
  const asks = report.verdict === 'yellow';
  if (asks) lines.push('');
  else paragraph(failed ? `${report.error ?? ''} There is no result.` : (report.summary ?? ''));

  const news = report.comparison?.news ?? [];
  const tags = newFirst({ ...report, tags: tagsOf(report) });
  for (const tag of tags.slice(0, MOST_TAGS)) {
    const mark = news.includes(tag) ? `${c('yellow', c('bold', 'NEW'))} ` : '';
    lines.push(`      * ${mark}${c('bold', plain(tag))}`);
  }
  if (tags.length > MOST_TAGS) lines.push(`      and ${tags.length - MOST_TAGS} more in the report`);
  if (tags.length > 0) lines.push('');
  if (asks) paragraph(report.summary ?? '');
  if (report.comparison) paragraph(comparisonText(report.comparison));

  if (!failed) lines.push(`      Tested: ${tested(report, report.coverage)}`);
  const [gap, ...gaps] = report.notTested;
  if (gap) lines.push(`      ${cut(`Not tested: ${plain(gap)}`)}`);
  if (gaps.length > 0) lines.push(`      and ${gaps.length} more in the report`);
  if (!failed || gap) lines.push('');
  lines.push(`      ${failed ? 'More about this test' : 'Full report, with everything that was recorded'}:`);
  // On a line of its own, so that it can be clicked or copied.
  lines.push(`      ${c('cyan', link)}`, '');
  return lines;
}

/** One line. What does not fit is on the report's page. */
function cut(text: string): string {
  const [first = '', ...rest] = wrap(text, WIDTH - 2);
  return rest.length > 0 ? `${first} …` : first;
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
