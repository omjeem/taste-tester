import type { ReactNode } from 'react';
import { useState } from 'react';
import { ScanList } from '../components/scan-list.tsx';
import { Loading, Problem } from '../components/states.tsx';
import { type AdminPage as AdminData, type AdminSprite, ApiError, post } from '../lib/api.ts';
import { useAccount, useApi, useTitle } from '../lib/hooks.tsx';
import { ago } from '../lib/time.ts';
import { SignInFirst } from './dashboard.tsx';
import { NotFoundPage } from './not-found.tsx';

const SPRITE_STATUS: Record<AdminSprite['status'], string> = {
  free: 'Ready',
  busy: 'Testing',
  broken: 'Broken, not used',
  unprepared: 'Not prepared, not used',
};

export function AdminPage() {
  useTitle('Admin');
  const account = useAccount();
  const user = account.data?.user ?? null;
  const { data, error, loading, reload } = useApi<AdminData>(user?.admin ? '/api/admin' : null);

  if (account.loading) return <Loading rows={5} />;
  if (!user) return <SignInFirst returnTo="/admin" />;
  if (!user.admin) return <NotFoundPage />;
  if (error) return <Problem error={error} retry={reload} />;
  if (loading || !data) return <Loading rows={8} />;
  const waiting = data.scans.filter((scan) => scan.status === 'queued').length;
  const running = data.scans.filter((scan) => scan.status === 'running').length;

  return (
    <div className="space-y-12">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-4xl">Admin</h1>
        <button type="button" className="button-quiet" onClick={reload}>
          Refresh
        </button>
      </div>

      <section aria-labelledby="machines">
        <h2 id="machines" className="text-2xl">
          Test machines
        </h2>
        <ul className="card mt-4 divide-y divide-rim">
          {data.sprites.map((sprite) => (
            <li key={sprite.name} className="flex flex-wrap items-center gap-x-6 gap-y-2 px-5 py-4">
              <div className="min-w-0 flex-1 basis-72">
                <p className="font-mono font-semibold">{sprite.name}</p>
                <p className="text-base text-ink-soft">
                  {SPRITE_STATUS[sprite.status]}, changed {ago(sprite.updatedAt)}
                </p>
                {sprite.lastError && (
                  <p className="mt-1 text-base break-words text-paprika">{sprite.lastError}</p>
                )}
              </div>
              <Action
                path={`/api/admin/sprites/${sprite.name}/reset`}
                done={reload}
                disabled={!['free', 'broken'].includes(sprite.status)}
              >
                Reset it
              </Action>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="scans">
        <h2 id="scans" className="text-2xl">
          All tests
        </h2>
        <p className="mt-1 mb-4 text-ink-soft">
          {running} running, {waiting} waiting. Who asked for a test is shown only on this page.
        </p>
        <ScanList
          scans={data.scans}
          extra={(scan) => {
            const full = data.scans.find((each) => each.id === scan.id);
            if (!full) return null;
            const by =
              full.requestedBy.join(', ') ||
              (full.trigger === 'preset' ? 'a visitor, as an example' : 'the command line');
            return (
              <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-base text-ink-soft">
                <span className="wrap-anywhere">Asked for by {by}</span>
                {full.error && <span className="break-words text-paprika">{full.error}</span>}
                {full.status === 'failed' && (
                  <Action path={`/api/admin/scans/${full.id}/retry`} done={reload}>
                    Try again
                  </Action>
                )}
              </div>
            );
          }}
        />
      </section>
    </div>
  );
}

function Action(props: { path: string; done: () => void; disabled?: boolean; children: ReactNode }) {
  const [state, setState] = useState<{ busy: boolean; problem: string | null }>({
    busy: false,
    problem: null,
  });
  const run = async () => {
    setState({ busy: true, problem: null });
    try {
      await post(props.path);
      setState({ busy: false, problem: null });
      props.done();
    } catch (error) {
      setState({ busy: false, problem: error instanceof ApiError ? error.message : 'That did not work.' });
    }
  };
  return (
    <span className="inline-flex flex-wrap items-center gap-3">
      <button type="button" className="button-quiet" onClick={run} disabled={props.disabled || state.busy}>
        {state.busy ? 'Working' : props.children}
      </button>
      {state.problem && (
        <span role="alert" className="text-paprika">
          {state.problem}
        </span>
      )}
    </span>
  );
}
