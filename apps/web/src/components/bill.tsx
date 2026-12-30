import {
  type Evidence,
  type Phase,
  type ScanReport,
  type Step,
  type Verdict,
  VERDICT_TEXT,
} from '@taste/shared';
import { useState } from 'react';
import { Mark, TONE } from './verdict.tsx';

const FEW = 8;
const FEW_TARGETS = 3;

/**
 * The evidence as an itemised bill: what happened on the left, what it adds on the right. Every point can be
 * traced to one line, and every line to the step where it was seen.
 */
export function Bill({ report }: { report: ScanReport }) {
  const finished = report.status === 'done';
  return (
    <section aria-labelledby="evidence" className="ticket rounded-t-xl bg-plate shadow-sm">
      <div className="px-5 pt-6 pb-7 sm:px-8 sm:pt-8">
        <h2 id="evidence" className="text-2xl">
          Evidence
        </h2>
        <p className="mt-1 max-w-prose text-ink-soft">
          Fixed rules give points for anything that is out of the ordinary. From 20 points a result is
          unusual, and from 60 it is suspicious.
        </p>
        <Course phase="install" title="Installing it" verdict={report.installVerdict} report={report} />
        <Course phase="usage" title="Using it" verdict={report.usageVerdict} report={report} />
        {finished && (
          <p className="mt-6 flex items-baseline justify-between border-t-2 border-ink pt-3 text-lg font-bold">
            <span>Score, the higher of the two</span>
            <span className="font-mono">{report.score ?? 0}</span>
          </p>
        )}
      </div>
    </section>
  );
}

function Course(props: { phase: Phase; title: string; verdict: Verdict | null; report: ScanReport }) {
  const { phase, title, verdict, report } = props;
  const [all, setAll] = useState(false);
  const evidence = report.evidence.filter((line) => line.phase === phase);
  const lines = group(evidence);
  const steps = report.steps.filter((step) => step.phase === phase);
  const total = evidence.reduce((sum, line) => sum + line.points, 0);
  const shown = all ? lines : lines.slice(0, FEW);
  const nothing =
    verdict === 'not_tested'
      ? 'This part was not tested, so nothing can be said about it.'
      : steps.length > 0
        ? report.status === 'failed'
          ? 'Nothing out of the ordinary was seen before it stopped.'
          : report.status === 'running'
            ? 'Nothing out of the ordinary so far.'
            : 'Nothing out of the ordinary was seen here.'
        : report.status === 'failed'
          ? 'The test stopped before this part.'
          : 'Not started yet.';

  return (
    <div className="mt-7">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-dashed border-rim-strong pb-2.5">
        <h3 className="text-lg">{title}</h3>
        {verdict && (
          <span
            className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-sm font-semibold ${TONE[verdict]}`}
          >
            <Mark look={verdict} className="size-4" />
            {VERDICT_TEXT[verdict]}
          </span>
        )}
        {/* A failed test has no score. A lone 0 would look like a good one. */}
        {(report.status === 'done' || total > 0) && (
          <span className="ml-auto font-mono font-semibold">
            <span className="sr-only">Points: </span>
            {total}
          </span>
        )}
      </div>
      {lines.length === 0 ? (
        <p className="py-3 text-ink-soft">{nothing}</p>
      ) : (
        <ul className="divide-y divide-dashed divide-rim">
          {shown.map((same) => (
            <Line key={same[0]?.id} lines={same} steps={report.steps} />
          ))}
        </ul>
      )}
      {lines.length > FEW && (
        <button
          type="button"
          className="link min-h-11 font-semibold"
          onClick={() => setAll(!all)}
          aria-expanded={all}
        >
          {all ? 'Show fewer' : `Show all ${lines.length} lines`}
        </button>
      )}
    </div>
  );
}

/** Lines that say the same thing about different files or hosts are one line on the bill. */
function group(lines: Evidence[]): Evidence[][] {
  const groups = new Map<string, Evidence[]>();
  for (const line of lines) {
    const key = [line.type, line.note, line.process, line.stepId].join('\n');
    groups.set(key, [...(groups.get(key) ?? []), line]);
  }
  return [...groups.values()];
}

function Line({ lines, steps }: { lines: Evidence[]; steps: Step[] }) {
  const [all, setAll] = useState(false);
  const [first] = lines;
  if (!first) return null;
  const points = lines.reduce((sum, line) => sum + line.points, 0);
  const number = steps.findIndex((step) => step.id === first.stepId) + 1;
  const shown = all ? lines : lines.slice(0, FEW_TARGETS);
  const byPackage = first.process.startsWith('the package');
  return (
    <li className="grid grid-cols-[1fr_auto] gap-x-4 py-3.5">
      <div className="min-w-0">
        <p>{first.note}</p>
        <ul className="mt-1 space-y-0.5 font-mono text-base font-semibold wrap-anywhere">
          {shown.map((line) => (
            <li key={line.id}>{line.target}</li>
          ))}
        </ul>
        {lines.length > FEW_TARGETS && (
          <button
            type="button"
            className="link min-h-9 font-semibold"
            onClick={() => setAll(!all)}
            aria-expanded={all}
          >
            {all ? 'Show fewer' : `Show ${lines.length - FEW_TARGETS} more like this`}
          </button>
        )}
        <p className="mt-1 flex flex-wrap gap-x-4 text-base text-ink-soft">
          <span className="min-w-0 wrap-anywhere">
            by {byPackage ? first.process : <span className="font-mono">{first.process}</span>}
          </span>
          {number > 0 && (
            <a href={`#step-${number}`} className="link whitespace-nowrap">
              see step {number}
            </a>
          )}
        </p>
      </div>
      <p className="text-right font-mono font-semibold whitespace-nowrap">
        {points > 0 ? `+${points}` : <span className="font-normal text-ink-soft">noted</span>}
      </p>
    </li>
  );
}
