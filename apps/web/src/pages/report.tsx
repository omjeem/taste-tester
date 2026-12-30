import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { CopyLine } from '../components/copy.tsx';
import { ReportView } from '../components/report-view.tsx';
import { ScanBox } from '../components/scan-box.tsx';
import { Loading, Notice, Problem } from '../components/states.tsx';
import { ApiError, type ScanReport, startScan } from '../lib/api.ts';
import { useAccount, useApi, useTitle } from '../lib/hooks.tsx';
import { until } from '../lib/time.ts';
import { NotFoundPage } from './not-found.tsx';

/** The lasting address of a result: /packages/name/version, also for @scope/name. */
export function ReportPage() {
  const path = useParams()['*'] ?? '';
  const slash = path.lastIndexOf('/');
  const name = path.slice(0, Math.max(slash, 0));
  const version = path.slice(slash + 1);
  const wanted = name && version;
  const query = new URLSearchParams({ package: name, version });
  const { data, error, loading, reload } = useApi<ScanReport>(wanted ? `/api/report?${query}` : null);
  useTitle(wanted ? `${name}@${version}` : 'Not found');

  if (!wanted) return <NotFoundPage />;
  if (loading) return <Loading rows={5} label="Loading the report" />;
  if (error?.code === 'not_tested') {
    return (
      <Notice title="This version has not been tested yet">
        <p>
          There is no result for{' '}
          <span className="font-mono wrap-anywhere">
            {name}@{version}
          </span>
          .
        </p>
        <ScanBox initial={`${name}@${version}`} />
      </Notice>
    );
  }
  if (error) return <Problem error={error} retry={reload} />;
  if (!data) return null;
  return (
    <div className="space-y-10">
      <ReportView report={data} actions={<Again report={data} />} />
      {!data.demo && (
        <section aria-labelledby="use-it" className="max-w-xl">
          <h2 id="use-it" className="text-2xl">
            Install exactly this version
          </h2>
          <p className="mt-2 mb-3">
            The command shows this result first and asks before it installs anything unusual.
          </p>
          <CopyLine command={`taste add ${data.package}@${data.version}`} />
        </section>
      )}
    </div>
  );
}

function Again({ report }: { report: ScanReport }) {
  const { data: me } = useAccount();
  const navigate = useNavigate();
  const [state, setState] = useState<{ busy: boolean; problem: string | null }>({
    busy: false,
    problem: null,
  });
  if (!me?.user) return null;
  const again = async () => {
    setState({ busy: true, problem: null });
    try {
      const asked = await startScan(`${report.package}@${report.version}`, true);
      navigate(`/scans/${asked.scan.id}`);
    } catch (error) {
      const problem = error instanceof ApiError ? error : null;
      const when = problem?.retryAt ? ` Try again ${until(problem.retryAt)}.` : '';
      setState({ busy: false, problem: (problem?.message ?? 'That did not work.') + when });
    }
  };
  return (
    <>
      <button type="button" className="button-quiet" onClick={again} disabled={state.busy}>
        {state.busy ? 'Starting' : 'Test it again'}
      </button>
      {state.problem && (
        <span role="alert" className="font-semibold text-paprika">
          {state.problem}
        </span>
      )}
    </>
  );
}
