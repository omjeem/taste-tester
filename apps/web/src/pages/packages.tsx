import { VERDICT_TEXT, type Verdict } from '@taste/shared';
import { type FormEvent, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { ScanBox } from '../components/scan-box.tsx';
import { ScanList } from '../components/scan-list.tsx';
import { Loading, Notice, Problem } from '../components/states.tsx';
import { Mark } from '../components/verdict.tsx';
import type { PackagePage } from '../lib/api.ts';
import { useApi, useTitle } from '../lib/hooks.tsx';

const FILTERS: Verdict[] = ['green', 'yellow', 'red', 'not_tested'];

export function PackagesPage() {
  useTitle('Tested packages');
  const [params, setParams] = useSearchParams();
  const query = params.get('query') ?? '';
  const verdict = params.get('verdict') ?? '';
  const page = Math.max(1, Number(params.get('page')) || 1);
  const [text, setText] = useState(query);
  useEffect(() => {
    setText(query);
  }, [query]);

  // The address holds the search, so a link or a reload shows the same list.
  const change = (next: Record<string, string>) => {
    const all = { query, verdict, ...next };
    setParams(Object.fromEntries(Object.entries(all).filter(([, value]) => value && value !== '1')));
  };
  const search = (event: FormEvent) => {
    event.preventDefault();
    change({ query: text.trim(), page: '' });
  };

  const api = new URLSearchParams({
    page: String(page),
    ...(query && { query }),
    ...(verdict && { verdict }),
  });
  const { data, error, loading, reload } = useApi<PackagePage>(`/api/packages?${api}`);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const filtered = Boolean(query || verdict);

  return (
    <div className="space-y-7">
      <div>
        <h1 className="text-4xl">Tested packages</h1>
        <p className="mt-2 max-w-prose text-ink-soft">
          Every version that someone has tested here, with its newest result.
        </p>
      </div>

      <div className="space-y-4">
        <search>
          <form onSubmit={search} className="flex gap-2.5">
            <label htmlFor="search" className="sr-only">
              Search by package name
            </label>
            <input
              id="search"
              type="search"
              className="field"
              placeholder="Search by name"
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
            <button type="submit" className="button min-h-12">
              Search
            </button>
          </form>
        </search>
        <fieldset className="flex flex-wrap gap-2">
          <legend className="sr-only">Filter by result</legend>
          {['', ...FILTERS].map((value) => (
            <label
              key={value || 'all'}
              className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-rim-strong px-3.5 font-semibold has-checked:border-aubergine has-checked:bg-aubergine-tint has-checked:text-aubergine has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-aubergine"
            >
              <input
                type="radio"
                name="verdict"
                className="sr-only"
                checked={verdict === value}
                onChange={() => change({ verdict: value, page: '' })}
              />
              {value ? (
                <>
                  <Mark look={value as Verdict} className="size-4" />
                  {VERDICT_TEXT[value as Verdict]}
                </>
              ) : (
                'All results'
              )}
            </label>
          ))}
        </fieldset>
      </div>

      {error ? (
        <Problem error={error} retry={reload} />
      ) : !data ? (
        <Loading rows={6} label="Loading packages" />
      ) : data.items.length === 0 ? (
        <Notice title={filtered ? 'No tested package matches' : 'Nothing has been tested yet'}>
          <p>{filtered ? 'Test it now, or change the search.' : 'Be the first to test one.'}</p>
          <ScanBox key={query} initial={query} />
        </Notice>
      ) : (
        <div className={loading ? 'opacity-60 transition-opacity' : 'transition-opacity'} aria-busy={loading}>
          <p className="mb-2 text-base text-ink-soft" aria-live="polite">
            {data.total} version{data.total === 1 ? '' : 's'}
          </p>
          <ScanList scans={data.items} />
          {pages > 1 && (
            <nav aria-label="Pages" className="mt-5 flex items-center justify-between gap-4">
              <button
                type="button"
                className="button-quiet"
                disabled={page <= 1}
                onClick={() => change({ page: String(page - 1) })}
              >
                Newer
              </button>
              <span className="text-ink-soft">
                Page {page} of {pages}
              </span>
              <button
                type="button"
                className="button-quiet"
                disabled={page >= pages}
                onClick={() => change({ page: String(page + 1) })}
              >
                Older
              </button>
            </nav>
          )}
        </div>
      )}
    </div>
  );
}
