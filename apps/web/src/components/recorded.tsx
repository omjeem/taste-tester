import { type Evidence, type Phase, type ScanReport, type Step, tagsOf } from '@taste/shared';
import { useState } from 'react';
import { NewMark, tagId } from './tags.tsx';

const FEW_TARGETS = 3;

/** What the test machine recorded, sorted by tag. Every tag can be traced to a step of the test. */
export function Recorded({ report }: { report: ScanReport }) {
  return (
    <section aria-labelledby="recorded" className="ticket rounded-t-xl bg-plate shadow-sm">
      <div className="px-5 pt-6 pb-7 sm:px-8 sm:pt-8">
        <h2 id="recorded" className="text-2xl">
          What was recorded
        </h2>
        <p className="mt-1 max-w-prose text-ink-soft">
          {report.verdict === 'red'
            ? 'This is what the result is based on.'
            : 'Tags are for anything that most packages do not do. They are facts, not an accusation.'}
        </p>
        <Course phase="install" title="While it was installed" report={report} />
        <Course phase="usage" title="While it was used" report={report} />
      </div>
    </section>
  );
}

function Course({ phase, title, report }: { phase: Phase; title: string; report: ScanReport }) {
  const evidence = report.evidence.filter((line) => line.phase === phase);
  const tags = [...new Set(evidence.flatMap(({ tag }) => tag ?? []))];
  const noted = evidence.filter(({ tag }) => tag === null);
  const fresh = new Set(report.comparison?.lines);
  return (
    <div className="mt-7">
      <h3 className="border-b border-dashed border-rim-strong pb-2.5 text-lg">{title}</h3>
      {tags.length === 0 && <p className="py-3 text-ink-soft">{nothing(report, phase)}</p>}
      <ul className="divide-y divide-dashed divide-rim">
        {tags.map((tag) => (
          <li
            key={tag}
            id={tagId(tagsOf(report), tag)}
            className="-mx-3 scroll-mt-6 rounded-lg px-3 py-4 target:bg-aubergine-tint/60"
          >
            <h4 className="text-lg font-bold wrap-anywhere">{tag}</h4>
            <Lines lines={evidence.filter((line) => line.tag === tag)} steps={report.steps} fresh={fresh} />
          </li>
        ))}
      </ul>
      {noted.length > 0 && (
        <details className="border-t border-dashed border-rim pt-3">
          <summary className="link inline-block min-h-8 font-semibold">
            Also seen, but nothing special ({noted.length})
          </summary>
          <Lines lines={noted} steps={report.steps} fresh={fresh} />
        </details>
      )}
    </div>
  );
}

function nothing(report: ScanReport, phase: Phase): string {
  const verdict = phase === 'install' ? report.installVerdict : report.usageVerdict;
  if (verdict === 'not_tested') return 'This part was not tested, so nothing can be said about it.';
  const started = report.steps.some((step) => step.phase === phase);
  if (!started) return report.status === 'failed' ? 'The test stopped before this part.' : 'Not started yet.';
  if (report.status === 'failed') return 'Nothing unusual was seen before it stopped.';
  return report.status === 'running' ? 'Nothing unusual so far.' : 'Nothing unusual was seen here.';
}

/** "fresh" are the lines that an older version did not have. */
type LinesProps = { lines: Evidence[]; steps: Step[]; fresh: Set<number> };

/** Lines that say the same thing about different files or servers are shown as one. */
function Lines({ lines, steps, fresh }: LinesProps) {
  const groups = new Map<string, Evidence[]>();
  for (const line of lines) {
    const key = [line.note, line.process, line.stepId].join('\n');
    groups.set(key, [...(groups.get(key) ?? []), line]);
  }
  return (
    <ul className="space-y-3">
      {[...groups.values()].map((same) => (
        <Line key={same[0]?.id} lines={same} steps={steps} fresh={fresh} />
      ))}
    </ul>
  );
}

function Line({ lines, steps, fresh }: LinesProps) {
  const [all, setAll] = useState(false);
  const [first] = lines;
  if (!first) return null;
  const number = steps.findIndex((step) => step.id === first.stepId) + 1;
  const shown = all ? lines : lines.slice(0, FEW_TARGETS);
  const byPackage = first.process.startsWith('the package');
  return (
    <li className="mt-1.5 min-w-0">
      <p>{first.note}</p>
      <ul className="mt-1 space-y-0.5 font-mono text-base font-semibold wrap-anywhere">
        {shown.map((line) => (
          <li key={line.id}>
            {fresh.has(line.id) && <NewMark />}
            {line.target}
          </li>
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
    </li>
  );
}
