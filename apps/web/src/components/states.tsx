import type { ReactNode } from 'react';
import type { ApiError } from '../lib/api.ts';

/** Grey bars in the shape of what is coming. */
export function Loading({ rows = 3, label = 'Loading' }: { rows?: number; label?: string }) {
  return (
    <div role="status" className="space-y-3">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, row) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the rows are all the same and never move.
        <div key={row} className="h-14 animate-pulse rounded-lg bg-rim/60" />
      ))}
    </div>
  );
}

export function Notice({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="card px-5 py-6 sm:px-7">
      <h2 className="text-xl">{title}</h2>
      {children && <div className="mt-2 max-w-prose space-y-4 text-ink-soft">{children}</div>}
    </div>
  );
}

export function Problem({ error, retry }: { error: ApiError; retry?: () => void }) {
  return (
    <div role="alert">
      <Notice title="That did not load">
        <p>{error.message}</p>
        {retry && (
          <button type="button" className="button-quiet" onClick={retry}>
            Try again
          </button>
        )}
      </Notice>
    </div>
  );
}
