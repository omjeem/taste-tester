import { factsText, type PackageFacts } from '@taste/shared';
import { useApi } from '../lib/hooks.tsx';

/** How much a package is used and since when it exists. It tells the real one from a copy with a similar name. */
export function Facts({ name }: { name: string }) {
  const { data } = useApi<PackageFacts>(`/api/about?package=${encodeURIComponent(name)}`);
  const facts = data ? factsText(data) : [];
  // It arrives a moment later than the report, and nothing below should jump then.
  return (
    <p className="mt-2 flex min-h-7 flex-wrap gap-x-5">
      {facts.map(({ text, rare }) => (
        <span key={text} className={rare ? 'font-semibold text-turmeric' : 'text-ink-soft'}>
          {text.charAt(0).toUpperCase() + text.slice(1)}
        </span>
      ))}
    </p>
  );
}
