import { comparisonText, packagePath, type ScanReport } from '@taste/shared';
import { Link } from 'react-router';
import { Mark } from './verdict.tsx';

/** What is new since an older version, or why that is not known. */
export function ComparisonLine({ report }: { report: ScanReport }) {
  const { comparison } = report;
  if (!comparison) return null;
  const running = comparison.state === 'running';
  return (
    <p
      className="flex max-w-prose flex-wrap items-center gap-x-3 gap-y-1"
      aria-live="polite"
      aria-busy={running}
    >
      {running && <Mark look="busy" className="size-4 text-aubergine" />}
      <span>{comparisonText(comparison)}</span>
      {comparison.state === 'done' && (
        <Link className="link" to={packagePath(report.package, comparison.version)}>
          See {comparison.version}
        </Link>
      )}
    </p>
  );
}

/** On the page of an older version that nobody asked for. */
export function ComparedFor({ report }: { report: ScanReport }) {
  if (!report.comparedFor) return null;
  const { version } = report.comparedFor;
  return (
    <p className="max-w-prose text-ink-soft">
      This version was only tested to see what is new in{' '}
      <Link className="link" to={packagePath(report.package, version)}>
        {version}
      </Link>
      . It was used in exactly the same way.
    </p>
  );
}
