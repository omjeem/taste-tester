import type { ScanReport, ScanSummary, Verdict } from '@taste/shared';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly retryAt: number | null;

  constructor(status: number, body: { error?: unknown; code?: unknown; retryAt?: unknown }) {
    super(typeof body.error === 'string' ? body.error : 'The server did not answer. Try again in a moment.');
    this.status = status;
    this.code = typeof body.code === 'string' ? body.code : null;
    this.retryAt = typeof body.retryAt === 'number' ? body.retryAt : null;
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { headers: { accept: 'application/json', ...init?.headers }, ...init });
  } catch {
    throw new ApiError(0, { error: 'The server could not be reached. Check your connection and try again.' });
  }
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) throw new ApiError(response.status, body);
  return body as T;
}

export const get = <T>(path: string, signal?: AbortSignal) => call<T>(path, signal ? { signal } : undefined);
export const post = <T>(path: string, body: unknown = {}) =>
  call<T>(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

export type Me = {
  user: { email: string; name: string | null; admin: boolean } | null;
  login: boolean;
  dailyLimit: number;
  usedToday: number;
};
export type Lookup = {
  package: string;
  version: string;
  description: string | null;
  saved: ScanSummary | null;
};
export type Asked = { kind: 'saved' | 'joined' | 'created'; scan: ScanSummary };
export type PackagePage = { items: ScanSummary[]; total: number; page: number; pageSize: number };
export type Preset = { package: string; about: string; demo: boolean; latest: ScanSummary | null };
export type Presets = { presets: Preset[]; nextRunAt: number | null };
export type Dashboard = {
  scans: (ScanSummary & { requestedAt: number })[];
  usedToday: number;
  /** Null for the admin, who has no limit. */
  dailyLimit: number | null;
};
export type AdminSprite = {
  name: string;
  status: 'unprepared' | 'free' | 'busy' | 'broken';
  cleanCheckpointId: string | null;
  scanId: string | null;
  lastError: string | null;
  updatedAt: number;
};
export type AdminPage = {
  scans: (ScanSummary & { trigger: string; error: string | null; requestedBy: string[] })[];
  sprites: AdminSprite[];
};
export type { ScanReport, ScanSummary, Verdict };

export const startScan = (name: string, fresh = false) => post<Asked>('/api/scans', { package: name, fresh });
export const loginLink = (returnTo: string) => `/auth/login?return=${encodeURIComponent(returnTo)}`;
