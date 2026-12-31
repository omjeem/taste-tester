import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { ApiError, get, type ScanReport, startScan } from './api.ts';
import { until } from './time.ts';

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

export function useTitle(title: string) {
  useEffect(() => {
    document.title = title === 'TasteTester' ? title : `${title} · TasteTester`;
  }, [title]);
}

/** A finished test can still wait for an older version to compare it with. */
const isOver = (report: ScanReport | null) =>
  report?.status === 'failed' || (report?.status === 'done' && report.comparison?.state !== 'running');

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
  const { reload } = saved;
  const [live, setLive] = useState<ScanReport | null>(null);
  const over = isOver(saved.data);
  const known = saved.data !== null;

  useEffect(() => {
    if (!known || over) return;
    const source = new EventSource(`/api/scans/${id}/live`);
    source.addEventListener('report', (event) => setLive(JSON.parse(event.data) as ScanReport));
    // Closing at once matters: an open connection keeps the server awake.
    source.addEventListener('end', () => source.close());
    // The browser connects again by itself, unless the server said no. Then ask every few seconds instead.
    let timer: number | undefined;
    source.addEventListener('error', () => {
      if (source.readyState === EventSource.CLOSED) timer ??= window.setInterval(reload, 5000);
    });
    return () => {
      source.close();
      window.clearInterval(timer);
    };
  }, [id, known, over, reload]);

  const report = live?.id === id ? live : saved.data?.id === id ? saved.data : null;
  return { report, error: saved.error, loading: saved.loading };
}

/** Starts a new test and gives the address of its live view. */
export const startTest = async (name: string, fresh = false): Promise<string> =>
  `/scans/${(await startScan(name, fresh)).scan.id}`;

/** Goes to a page that first has to be asked for, or says in words why that did not work. */
export function useGo() {
  const navigate = useNavigate();
  const [state, setState] = useState<{ busy: boolean; problem: string | null }>(IDLE);
  const go = useCallback(
    async (where: () => Promise<string>) => {
      setState({ busy: true, problem: null });
      try {
        navigate(await where());
        setState(IDLE);
      } catch (error) {
        setState({ busy: false, problem: explain(error) });
      }
    },
    [navigate],
  );
  const clear = useCallback(() => setState((now) => (now.problem === null ? now : IDLE)), []);
  return { ...state, go, clear };
}
const IDLE = { busy: false, problem: null };

/** The server's own words, and when there is room for a new test again. */
function explain(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Something went wrong.';
  const waits = error.retryAt !== null && error.code !== 'too_many_requests';
  return error.message + (waits ? ` You can start another one ${until(error.retryAt ?? 0)}.` : '');
}
