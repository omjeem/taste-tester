import { ScanBox } from '../components/scan-box.tsx';
import { ScanList } from '../components/scan-list.tsx';
import { Loading, Notice, Problem } from '../components/states.tsx';
import { type Dashboard, loginLink } from '../lib/api.ts';
import { useAccount, useApi, useTitle } from '../lib/hooks.tsx';

export function DashboardPage() {
  useTitle('My tests');
  const account = useAccount();
  const user = account.data?.user ?? null;
  const { data, error, loading, reload } = useApi<Dashboard>(user ? '/api/dashboard' : null);

  if (account.loading) return <Loading rows={5} />;
  if (!user) return <SignInFirst returnTo="/dashboard" />;
  return (
    <div className="space-y-10">
      <div className="space-y-6">
        <h1 className="text-4xl">My tests</h1>
        <div className="max-w-2xl">
          <ScanBox label="Test another package" />
          {data?.dailyLimit && (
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
            Tests that you start here or with <code className="font-mono">taste check</code> in your terminal
            appear in this list. Only you and the administrator can see that they are yours.
          </p>
        </Notice>
      ) : (
        <ScanList scans={data.scans} />
      )}
    </div>
  );
}

export function SignInFirst({ returnTo }: { returnTo: string }) {
  const { data: me } = useAccount();
  return (
    <Notice title="Sign in to see this page">
      {me?.login === false ? (
        <p>Sign-in is not set up on this server.</p>
      ) : (
        <a className="button" href={loginLink(returnTo)}>
          Sign in
        </a>
      )}
    </Notice>
  );
}
