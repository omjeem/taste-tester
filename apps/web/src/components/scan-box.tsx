import { packagePath, parsePackageSpec } from '@taste/shared';
import { type FormEvent, useId, useState } from 'react';
import { useNavigate } from 'react-router';
import { ApiError, get, type Lookup, loginLink, startScan } from '../lib/api.ts';
import { useAccount } from '../lib/hooks.tsx';
import { until } from '../lib/time.ts';

type State =
  { at: 'idle' } | { at: 'working' } | { at: 'problem'; message: string } | { at: 'sign-in'; found: Lookup };

/** Opens a saved result when there is one, and starts a new test when there is not. */
export function ScanBox({ initial = '', label = 'npm package' }: { initial?: string; label?: string }) {
  const [text, setText] = useState(initial);
  const [state, setState] = useState<State>({ at: 'idle' });
  const { data: me } = useAccount();
  const navigate = useNavigate();
  const id = useId();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const spec = parsePackageSpec(text);
    if (!spec.ok) return setState({ at: 'problem', message: spec.error });
    setState({ at: 'working' });
    try {
      const found = await get<Lookup>(`/api/lookup?package=${encodeURIComponent(text.trim())}`);
      if (found.saved) return navigate(packagePath(found.package, found.version));
      if (!me?.user) return setState({ at: 'sign-in', found });
      const asked = await startScan(`${found.package}@${found.version}`);
      return navigate(`/scans/${asked.scan.id}`);
    } catch (error) {
      const problem = error instanceof ApiError ? error : null;
      const when = problem?.retryAt ? ` You can start another one ${until(problem.retryAt)}.` : '';
      setState({ at: 'problem', message: (problem?.message ?? 'Something went wrong.') + when });
    }
  };

  const problem = state.at === 'problem' ? state.message : null;
  return (
    <form onSubmit={submit} noValidate>
      <label htmlFor={id} className="mb-1.5 block font-semibold">
        {label}
      </label>
      <div className="flex flex-col gap-2.5 sm:flex-row">
        <input
          id={id}
          className="field"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            if (state.at !== 'idle' && state.at !== 'working') setState({ at: 'idle' });
          }}
          placeholder="cool-dates or cool-dates@1.2.0"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-invalid={problem !== null}
          aria-describedby={`${id}-status`}
        />
        <button type="submit" className="button min-h-12 shrink-0" disabled={state.at === 'working'}>
          {state.at === 'working' ? 'Looking it up' : 'Test it'}
        </button>
      </div>
      <div id={`${id}-status`} aria-live="polite" className="mt-2">
        {problem && <p className="font-semibold text-paprika">{problem}</p>}
        {state.at === 'sign-in' && (
          <div className="card flex flex-wrap items-center gap-x-5 gap-y-3 p-4">
            <p className="min-w-60 flex-1">
              <strong className="font-mono wrap-anywhere">
                {state.found.package}@{state.found.version}
              </strong>{' '}
              has no saved result yet.{' '}
              {me?.login === false ? 'Sign-in is not set up on this server.' : 'Sign in to test it.'}
            </p>
            {me?.login !== false && (
              <a className="button" href={loginLink(`/?package=${encodeURIComponent(state.found.package)}`)}>
                Sign in
              </a>
            )}
          </div>
        )}
      </div>
    </form>
  );
}
