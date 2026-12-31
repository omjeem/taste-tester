import { newFirst, packagePath, type ScanSummary } from '@taste/shared';
import { Link } from 'react-router';
import { ago } from '../lib/time.ts';
import { Tags } from './tags.tsx';
import { ResultTag } from './verdict.tsx';

/** Where a click on a test leads: to the lasting report, or to the live view while there is none. */
export const scanLink = (scan: ScanSummary) =>
  scan.status === 'done' ? packagePath(scan.package, scan.version) : `/scans/${scan.id}`;

export function DemoLabel() {
  return (
    <span className="rounded-md border border-rim-strong px-1.5 py-px text-sm whitespace-nowrap text-ink-soft">
      a demo package we wrote
    </span>
  );
}

export function ScanList({ scans }: { scans: ScanSummary[] }) {
  return (
    <ul className="card divide-y divide-rim">
      {scans.map((scan) => (
        <li
          key={scan.id}
          className="relative flex flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-3.5 hover:bg-aubergine-tint/50 sm:px-5"
        >
          <div className="min-w-0 flex-1 basis-60">
            <Link
              to={scanLink(scan)}
              className="font-mono font-semibold wrap-anywhere after:absolute after:inset-0"
            >
              {scan.package}
              <span className="font-normal text-ink-soft">@{scan.version}</span>
            </Link>
            {scan.demo && (
              <span className="ml-2">
                <DemoLabel />
              </span>
            )}
            {newFirst(scan).length > 0 && (
              <div className="mt-1.5">
                <Tags scan={scan} most={3} />
              </div>
            )}
          </div>
          <ResultTag scan={scan} />
          <span className="text-base text-ink-soft sm:w-32 sm:text-right">
            {ago(scan.finishedAt ?? scan.createdAt)}
          </span>
        </li>
      ))}
    </ul>
  );
}
