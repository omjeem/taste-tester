import { z } from './zod.ts';

/** What npm knows about a package. It says more than the name, which anyone can choose. */
export const packageFacts = z.object({
  weeklyDownloads: z.number().int().min(0).nullable(),
  /** When the first version appeared. */
  firstPublishedAt: z.number().nullable(),
});
export type PackageFacts = z.infer<typeof packageFacts>;
export const NO_FACTS: PackageFacts = { weeklyDownloads: null, firstPublishedAt: null };

const DAY = 24 * 60 * 60 * 1000;
/** Below these a package is worth a second look: a copy with a familiar name is usually new and hardly used. */
const FEW_DOWNLOADS = 1000;
const NEW_FOR = 60 * DAY;

/** The facts in words. "rare" marks the ones that are worth a second look. */
export function factsText(facts: PackageFacts, now = Date.now()): { text: string; rare: boolean }[] {
  const said: { text: string; rare: boolean }[] = [];
  const { weeklyDownloads: downloads, firstPublishedAt: first } = facts;
  if (downloads !== null) {
    const rare = downloads < FEW_DOWNLOADS;
    const word = downloads === 1 ? 'download' : 'downloads';
    said.push({ text: `${rare ? 'only ' : ''}${amount(downloads)} ${word} a week`, rare });
  }
  if (first !== null) {
    const days = Math.max(0, Math.floor((now - first) / DAY));
    const rare = now - first < NEW_FOR;
    const month = new Date(first).toLocaleDateString('en-GB', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
    const since = days === 0 ? 'new on npm today' : `only ${days} day${days === 1 ? '' : 's'} on npm`;
    said.push({ text: rare ? since : `on npm since ${month}`, rare });
  }
  return said;
}

/** 7.8 million, 640,000 or 12. More digits would only pretend to be exact. */
function amount(count: number): string {
  if (count >= 999_500) return `${(count / 1e6).toFixed(1).replace(/\.0$/, '')} million`;
  const rounded = count >= 10_000 ? Math.round(count / 1000) * 1000 : count;
  return rounded.toLocaleString('en-US');
}
