import { linesOf, newFirst, type ScanReport, type ScanSummary, tagsOf } from '@taste/shared';

const LOOK = 'rounded-md border border-rim-strong bg-plate wrap-anywhere';

/** Marks what an older version did not do. */
export function NewMark() {
  return (
    <span className="mr-1.5 rounded bg-turmeric px-1.5 py-px text-sm font-bold text-porcelain">
      New<span className="sr-only">: </span>
    </span>
  );
}

/** Where the evidence for a tag is, on the page of a report. */
export const tagId = (tags: string[], tag: string): string => `tag-${tags.indexOf(tag) + 1}`;

/** What a package does, in a few words each. Hostnames in them come from the package, so they are only text. */
export function Tags({ scan, most }: { scan: ScanSummary; most: number }) {
  const all = newFirst(scan);
  if (all.length === 0) return null;
  return (
    <ul aria-label="What it does" className="flex flex-wrap gap-1.5">
      {all.slice(0, most).map((tag) => (
        <li key={tag} className={`px-2 py-0.5 text-sm ${LOOK}`}>
          {scan.comparison?.news.includes(tag) && <NewMark />}
          {tag}
        </li>
      ))}
      {all.length > most && (
        <li className="px-1 py-0.5 text-sm text-ink-soft">and {all.length - most} more</li>
      )}
    </ul>
  );
}

/** The same at the top of a report, where each tag leads to what was recorded. */
export function TagLinks({ report }: { report: ScanReport }) {
  const tags = tagsOf(report);
  const all = newFirst({ ...report, tags });
  if (all.length === 0) return null;
  return (
    <ul aria-label="What it does" className="flex flex-wrap gap-2.5">
      {all.map((tag) => (
        <li key={tag}>
          <a
            href={`#${tagId(tags, linesOf(report, tag)[0]?.tag ?? tag)}`}
            className={`inline-block px-3 py-1.5 text-lg font-semibold hover:border-aubergine hover:bg-aubergine-tint ${LOOK}`}
          >
            {report.comparison?.news.includes(tag) && <NewMark />}
            {tag}
          </a>
        </li>
      ))}
    </ul>
  );
}
