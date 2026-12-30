import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import { ApiError, get, type Me, type ScanReport } from './api.ts';

export type Loaded<T> = { data: T | null; error: ApiError | null; loading: boolean; reload: () => void };

/** Loads something from the API. Old data stays visible while newer data is on its way. */
export function useApi<T>(path: string | null): Loaded<T> {
  const [state, setState] = useState<{ path: string | null; data: T | null; error: ApiError | null }>({
    path: null,
    data: null,
    error: null,
  });
  const [turn, setTurn] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `turn` changes when someone asks for a reload.
  useEffect(() => {
    if (!path) return;
    const stop = new AbortController();
    get<T>(path, stop.signal)
      .then((data) => setState({ path, data, error: null }))
      .catch((error) => {
        if (!stop.signal.aborted) setState({ path, data: null, error: error as ApiError });
      });
    return () => stop.abort();
  }, [path, turn]);

  const reload = useCallback(() => setTurn((n) => n + 1), []);
  return { data: state.data, error: state.error, loading: path !== null && state.path !== path, reload };
}

const Account = createContext<Loaded<Me>>({ data: null, error: null, loading: true, reload: () => {} });

export function AccountProvider({ children }: { children: ReactNode }) {
  return <Account value={useApi<Me>('/api/me')}>{children}</Account>;
}
export const useAccount = () => useContext(Account);

export function useTitle(title: string) {
  useEffect(() => {
    document.title = title === 'TasteTester' ? title : `${title} · TasteTester`;
  }, [title]);
}

const isOver = (report: ScanReport | null) => report?.status === 'done' || report?.status === 'failed';

/**
 * Loads a scan and follows it while it runs. The server sends the whole state each time, so nothing is lost
 * when the page is reloaded or the connection drops.
 */
export function useLiveReport(id: string): {
  report: ScanReport | null;
  error: ApiError | null;
  loading: boolean;
} {
  const saved = useApi<ScanReport>(`/api/scans/${id}`);
  const [live, setLive] = useState<ScanReport | null>(null);
  const over = isOver(saved.data);
  const known = saved.data !== null;

  useEffect(() => {
    if (!known || over) return;
    const source = new EventSource(`/api/scans/${id}/live`);
    source.addEventListener('report', (event) => setLive(JSON.parse(event.data) as ScanReport));
    // Closing at once matters: an open connection keeps the server awake.
    source.addEventListener('end', () => source.close());
    return () => source.close();
  }, [id, known, over]);

  const report = live?.id === id ? live : saved.data?.id === id ? saved.data : null;
  return { report, error: saved.error, loading: saved.loading };
}

export { ApiError };
