const LOOK = 'rounded-md border border-rim-strong bg-plate wrap-anywhere';

/** Where the evidence for a tag is, on the page of a report. */
export const tagId = (tags: string[], tag: string): string => `tag-${tags.indexOf(tag) + 1}`;

/** What a package does, in a few words each. Hostnames in them come from the package, so they are only text. */
export function Tags({ tags, most = tags.length }: { tags: string[]; most?: number }) {
  if (tags.length === 0) return null;
  return (
    <ul aria-label="What it does" className="flex flex-wrap gap-1.5">
      {tags.slice(0, most).map((tag) => (
        <li key={tag} className={`px-2 py-0.5 text-sm ${LOOK}`}>
          {tag}
        </li>
      ))}
      {tags.length > most && (
        <li className="px-1 py-0.5 text-sm text-ink-soft">and {tags.length - most} more</li>
      )}
    </ul>
  );
}

/** The same at the top of a report, where each tag leads to what was recorded. */
export function TagLinks({ tags }: { tags: string[] }) {
  if (tags.length === 0) return null;
  return (
    <ul aria-label="What it does" className="flex flex-wrap gap-2.5">
      {tags.map((tag) => (
        <li key={tag}>
          <a
            href={`#${tagId(tags, tag)}`}
            className={`inline-block px-3 py-1.5 text-lg font-semibold hover:border-aubergine hover:bg-aubergine-tint ${LOOK}`}
          >
            {tag}
          </a>
        </li>
      ))}
    </ul>
  );
}
