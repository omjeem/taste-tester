import { chosenByAgent, packagePath, type ScanSummary } from '@taste/shared';
import { Link } from 'react-router';
import type { ScanReport } from '../lib/api.ts';
import { useApi } from '../lib/hooks.tsx';
import { seconds } from '../lib/time.ts';

/** What the agent did in a real test, in its own words. Shows nothing when there is no such test. */
export function AgentRun({ scan }: { scan: ScanSummary }) {
  const { data: report } = useApi<ScanReport>(`/api/scans/${scan.id}`);
  const steps = report?.steps.filter(chosenByAgent) ?? [];
  const tried = steps.filter(({ tool }) => tool !== 'finish');
  if (!report || tried.length === 0) return null;
  const { coverage } = report;
  const stopped = steps.length > tried.length;
  return (
    <div className="card mt-9 px-5 py-5 sm:px-6">
      <h3 className="text-xl">
        A real run, with <span className="font-mono wrap-anywhere">{report.package}</span>
      </h3>
      <p className="mt-1 text-ink-soft">
        {coverage ? `The package has ${coverage.total} functions. ` : ''}What the agent tried, in its own
        words:
      </p>
      <ol className="mt-4 divide-y divide-dashed divide-rim-strong border-y border-dashed border-rim-strong">
        {tried.map((step) => (
          <li key={step.id} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-0.5 py-3">
            <q className="max-w-prose min-w-0">{step.reason}</q>
            <span className="text-base text-ink-soft">
              {step.exitCode === 0 ? 'worked' : 'failed'}, {seconds(step.durationMs)}
            </span>
          </li>
        ))}
      </ol>
      <div className="mt-4 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
        <p>
          {stopped && 'Then it stopped by itself. '}
          {coverage &&
            `It had used ${coverage.tested.length === coverage.total ? 'all' : `${coverage.tested.length} of the`} ${coverage.total} functions.`}
        </p>
        <Link className="link font-semibold" to={packagePath(report.package, report.version)}>
          See every script it wrote
        </Link>
      </div>
    </div>
  );
}
