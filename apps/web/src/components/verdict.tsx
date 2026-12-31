import { resultText, type ScanStatus, SHORT_TEXT, type Verdict } from '@taste/shared';

type Look = 'green' | 'yellow' | 'red' | 'not_tested' | 'failed' | 'busy';

export function lookOf(scan: { status: ScanStatus; verdict: Verdict | null }): Look {
  if (scan.status === 'queued' || scan.status === 'running') return 'busy';
  if (scan.status === 'failed' || !scan.verdict) return 'failed';
  return scan.verdict;
}

export const TONE: Record<Look, string> = {
  green: 'bg-spinach-tint text-spinach',
  yellow: 'bg-blueberry-tint text-blueberry',
  red: 'bg-paprika-tint text-paprika',
  not_tested: 'bg-pewter-tint text-pewter',
  failed: 'bg-pewter-tint text-pewter',
  busy: 'bg-aubergine-tint text-aubergine',
};

/** Every result has its own shape, so it can be told apart without colour. */
export function Mark({ look, className = 'size-5' }: { look: Look; className?: string }) {
  const line = { fill: 'none', stroke: 'currentColor', strokeWidth: 2.2, strokeLinecap: 'round' } as const;
  return (
    <svg viewBox="0 0 24 24" className={`shrink-0 ${className}`} aria-hidden="true" focusable="false">
      {look === 'green' && (
        <>
          <circle cx="12" cy="12" r="9" {...line} />
          <circle cx="12" cy="12" r="3.4" fill="currentColor" />
        </>
      )}
      {look === 'yellow' && (
        <>
          <path d="M12.6 3.6h7.8v7.8l-9 9-7.8-7.800z" {...line} strokeLinejoin="round" />
          <circle cx="16.300" cy="7.700" r="1.700" fill="currentColor" />
        </>
      )}
      {look === 'red' && (
        <>
          <path
            d="M8 2.800h8L21.200 8v8L16 21.200H8L2.800 16V8z"
            fill="currentColor"
            stroke="currentColor"
            strokeLinejoin="round"
          />
          <path d="m8.700 8.700 6.600 6.600m0-6.600-6.600 6.600" {...line} className="stroke-plate" />
        </>
      )}
      {look === 'not_tested' && <circle cx="12" cy="12" r="9" {...line} strokeDasharray="3.200 4.200" />}
      {look === 'failed' && (
        <>
          <rect x="3.500" y="3.500" width="17" height="17" rx="4" {...line} />
          <path d="M8 12h8" {...line} />
        </>
      )}
      {look === 'busy' && (
        <path
          d="M12 3a9 9 0 1 0 9 9"
          {...line}
          className="origin-center animate-spin [animation-duration:1.600s]"
        />
      )}
    </svg>
  );
}

type Result = { status: ScanStatus; verdict: Verdict | null };

/** A small label for lists. */
export function ResultTag({ scan }: { scan: Result }) {
  const look = lookOf(scan);
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-sm font-semibold ${TONE[look]}`}
    >
      <Mark look={look} className="size-4" />
      {resultText(scan, SHORT_TEXT)}
    </span>
  );
}

/** The large result at the top of a report. Without any test machine nothing turns, because nothing will happen. */
export function ResultStamp({ scan }: { scan: Result & { testMachines: string | null } }) {
  const stuck = scan.testMachines === 'none';
  const look = stuck ? 'failed' : lookOf(scan);
  return (
    <div className={`inline-flex items-center gap-3 rounded-xl px-4 py-3 sm:px-5 ${TONE[look]}`}>
      <Mark look={look} className="size-9" />
      <span className="text-2xl leading-tight font-bold tracking-tight sm:text-3xl">
        {stuck ? 'Cannot start' : resultText(scan)}
      </span>
    </div>
  );
}
