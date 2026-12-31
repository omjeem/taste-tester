import {
  type Coverage,
  coverageText,
  plainDescription,
  type ScanReport,
  type Step,
  type ToolName,
} from '@taste/shared';
import type { ReactNode } from 'react';
import { date, dateTime, seconds } from '../lib/time.ts';
import { ComparedFor, ComparisonLine } from './comparison.tsx';
import { Facts } from './facts.tsx';
import { Recorded } from './recorded.tsx';
import { DemoLabel } from './scan-list.tsx';
import { TagLinks } from './tags.tsx';
import { ResultStamp } from './verdict.tsx';

/** A report, finished or not. Text from a package is only ever shown as plain text. */
export function ReportView({
  report,
  actions,
  progress,
}: {
  report: ScanReport;
  actions?: ReactNode;
  progress?: ReactNode;
}) {
  const failed = report.status === 'failed';
  const description = plainDescription(report.description);
  return (
    <article className="space-y-10">
      <header className="space-y-5">
        <div>
          <h1 className="font-mono text-3xl wrap-anywhere sm:text-4xl">
            {report.package}
            <span className="font-normal text-ink-soft">@{report.version}</span>
          </h1>
          {report.demo && (
            <p className="mt-2">
              <DemoLabel />
            </p>
          )}
          {description && <p className="mt-2 max-w-prose text-ink-soft">{description}</p>}
          {!report.demo && <Facts name={report.package} />}
        </div>
        <ResultStamp scan={report} />
        {/* Next to tags that are only good to know, the sentence is a question about them. */}
        {report.verdict === 'yellow' && <TagLinks report={report} />}
        {report.status === 'done' && <p className="max-w-prose text-xl leading-snug">{report.summary}</p>}
        {failed && (
          <div className="max-w-prose space-y-2">
            <p className="text-xl leading-snug break-words">{report.error}</p>
            <p className="text-ink-soft">There is no result. That is neither a good sign nor a bad one.</p>
          </div>
        )}
        {report.verdict !== 'yellow' && <TagLinks report={report} />}
        <ComparisonLine report={report} />
        <ComparedFor report={report} />
        {progress}
        {(report.finishedAt || actions) && (
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3 text-base text-ink-soft">
            {report.finishedAt && <span>Tested {dateTime(report.finishedAt)}</span>}
            {report.publishedAt && <span>Published {date(report.publishedAt)}</span>}
            {!report.demo && (
              <a
                className="link"
                href={`https://www.npmjs.com/package/${report.package}/v/${report.version}`}
                rel="noreferrer"
              >
                See it on npm
              </a>
            )}
            {actions}
          </div>
        )}
      </header>

      {report.status !== 'queued' && <Recorded report={report} />}
      {report.status === 'done' && <Explanation report={report} />}
      {report.steps.length > 0 && <Steps steps={report.steps} />}
      {report.coverage && <CoverageBar coverage={report.coverage} />}
      {report.status === 'done' && <Limits report={report} />}
    </article>
  );
}

function Explanation({ report }: { report: ScanReport }) {
  if (report.tags.length === 0 || report.comparedFor) return null;
  return (
    <section aria-labelledby="explanation" className="max-w-prose">
      <h2 id="explanation" className="text-2xl">
        In plain words
      </h2>
      <p className="mt-2">{report.explanation ?? 'Explanation unavailable.'}</p>
      {report.explanation && (
        <p className="mt-2 text-base text-ink-soft">
          A language model wrote this from the recording. It did not decide the result.
        </p>
      )}
    </section>
  );
}

const DID: Record<ToolName, string> = {
  install: 'Installed it',
  run_import: 'Loaded it',
  run_cli: 'Ran its command',
  run_usage_script: 'Used its functions',
  finish: 'Stopped there',
};

function Steps({ steps }: { steps: Step[] }) {
  return (
    <section aria-labelledby="steps">
      <h2 id="steps" className="text-2xl">
        What we did
      </h2>
      <ol className="mt-4 space-y-3">
        {steps.map((step, i) => (
          <li
            key={step.id}
            id={`step-${i + 1}`}
            className="card scroll-mt-6 px-5 py-4 target:border-aubergine target:ring-2 target:ring-aubergine"
          >
            <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
              <h3 className="text-lg">
                <span className="mr-2 font-mono font-normal text-ink-soft">{i + 1}</span>
                {DID[step.tool]}
              </h3>
              {step.tool !== 'finish' && (
                <span className="text-base text-ink-soft">
                  {step.timedOut
                    ? 'stopped at the time limit'
                    : step.exitCode === 0
                      ? 'worked'
                      : step.exitCode === null
                        ? 'crashed'
                        : `ended with error ${step.exitCode}`}
                  , {seconds(step.durationMs)}
                </span>
              )}
            </div>
            <p className="mt-1 max-w-prose">{step.reason}</p>
            {step.script && (
              <details className="mt-2">
                <summary className="link inline-block min-h-8 font-semibold">Show the script</summary>
                <pre className="mt-2 max-h-96 overflow-auto rounded-lg bg-porcelain p-4 font-mono text-sm leading-relaxed">
                  {step.script}
                </pre>
              </details>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

function CoverageBar({ coverage }: { coverage: Coverage }) {
  if (coverage.total === 0) return null;
  const parts = [
    { name: 'Tested', items: coverage.tested, bar: 'bg-aubergine' },
    { name: 'Called with sample values only', items: coverage.sampled, bar: 'bg-aubergine/40' },
    { name: 'Not called', items: coverage.untested, bar: 'bg-rim-strong/50' },
  ].filter((part) => part.items.length > 0);
  return (
    <section aria-labelledby="coverage">
      <h2 id="coverage" className="text-2xl">
        How much of it was used
      </h2>
      <p className="mt-2 max-w-prose">{coverageText(coverage)}</p>
      <div className="mt-3 flex h-3 gap-0.5 overflow-hidden rounded-full" aria-hidden="true">
        {parts.map((part) => (
          <div key={part.name} className={part.bar} style={{ flexGrow: part.items.length }} />
        ))}
      </div>
      <dl className="mt-4 space-y-3">
        {parts.map((part) => (
          <div key={part.name}>
            <dt className="flex items-center gap-2 font-semibold">
              <span className={`size-3 rounded-full ${part.bar}`} aria-hidden="true" />
              {part.name}: {part.items.length}
            </dt>
            <dd className="mt-0.5 max-h-40 overflow-auto font-mono text-base break-words text-ink-soft">
              {part.items.join(', ')}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Limits({ report }: { report: ScanReport }) {
  return (
    <section aria-labelledby="limits" className="max-w-prose">
      <h2 id="limits" className="text-2xl">
        What this does not tell you
      </h2>
      <ul className="mt-3 list-disc space-y-2 pl-5">
        {report.notTested.map((gap) => (
          <li key={gap} className="break-words">
            {gap}
          </li>
        ))}
        <li>It was tested on Linux. It may behave differently on macOS or Windows.</li>
        <li>
          A package can notice that it is being watched, or wait for a certain day, and behave well until
          then.
        </li>
        <li>Its dependencies can change after this test, unless your lockfile pins them.</li>
      </ul>
    </section>
  );
}
