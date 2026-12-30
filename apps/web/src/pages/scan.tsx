import { packagePath, resultText } from '@taste/shared';
import { Link, useParams } from 'react-router';
import { Progress } from '../components/progress.tsx';
import { ReportView } from '../components/report-view.tsx';
import { ScanBox } from '../components/scan-box.tsx';
import { Loading, Problem } from '../components/states.tsx';
import { useLiveReport, useTitle } from '../lib/hooks.tsx';
import { NotFoundPage } from './not-found.tsx';

/** One test, live while it runs. */
export function ScanPage() {
  const { report, error, loading } = useLiveReport(useParams().id ?? '');
  useTitle(report ? `${report.package}: ${resultText(report)}` : 'Test');

  if (loading && !report) return <Loading rows={5} label="Loading the test" />;
  if (error?.status === 404 || error?.status === 400) return <NotFoundPage />;
  if (error) return <Problem error={error} />;
  if (!report) return null;
  const active = report.status === 'queued' || report.status === 'running';
  return (
    <div className="space-y-10">
      <ReportView
        report={report}
        progress={active ? <Progress report={report} /> : undefined}
        actions={
          report.status === 'done' ? (
            <Link className="link" to={packagePath(report.package, report.version)}>
              Lasting link to this version
            </Link>
          ) : undefined
        }
      />
      {report.status === 'failed' && (
        <ScanBox label="Try it again" initial={`${report.package}@${report.version}`} />
      )}
    </div>
  );
}
