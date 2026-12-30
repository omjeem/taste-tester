import { ScanBox } from '../components/scan-box.tsx';
import { ScanList } from '../components/scan-list.tsx';
import { Loading, Notice, Problem } from '../components/states.tsx';
import type { MyTests } from '../lib/api.ts';
import { useApi, useTitle } from '../lib/hooks.tsx';

/** What was tested from this browser. A cookie keeps the list together, there are no accounts. */
export function MyTestsPage() {
  useTitle('My tests');
  const { data, error, loading, reload } = useApi<MyTests>('/api/my-tests');
  return (
    <div className="space-y-10">
      <div className="space-y-6">
        <h1 className="text-4xl">My tests</h1>
        <div className="max-w-2xl">
          <ScanBox label="Test another package" />
          {data && (
            <p className="mt-2 text-base text-ink-soft">
              {data.usedToday} of {data.dailyLimit} new tests used in the last 24 hours. Saved results do not
              count.
            </p>
          )}
        </div>
      </div>
      {error ? (
        <Problem error={error} retry={reload} />
      ) : loading || !data ? (
        <Loading rows={5} label="Loading your tests" />
      ) : data.scans.length === 0 ? (
        <Notice title="You have not tested anything yet">
          <p>
            Tests that you start in this browser appear here. Nobody else can see that they are yours, and
            deleting the cookies of this site empties the list.
          </p>
        </Notice>
      ) : (
        <ScanList scans={data.scans} />
      )}
    </div>
  );
}
