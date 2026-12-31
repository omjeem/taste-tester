import type { Evidence, Phase, ScanReport } from '@taste/shared';
import { counted, EVERY_VARIABLE, suffix } from './evaluate.ts';
import { OTHER_PLACES, PRIVATE_PLACES } from './settings.ts';

type Tested = Pick<ScanReport, 'evidence' | 'installVerdict' | 'usageVerdict'>;
export type News = {
  /** Tags for what is new. */
  news: string[];
  /** The lines of evidence behind them. */
  lines: number[];
  /** Set when only this part of the older version could be tested. */
  only: Phase | null;
};

/**
 * What a version does that an older one did not do. Null when nothing of the older one could be tested. Then everything
 * would look new, which says nothing.
 */
export function whatIsNew(newer: Tested, older: Tested): News | null {
  const phases = (['install', 'usage'] as const).filter((phase) => older[`${phase}Verdict`] !== 'not_tested');
  if (phases.length === 0) return null;

  const known = new Map<string, number>();
  for (const line of older.evidence) {
    if (!line.tag) continue;
    const { what, strength } = meaning(line);
    known.set(what, Math.max(strength, known.get(what) ?? 0));
  }
  const isKnown = (line: Evidence) => {
    const { what, strength } = meaning(line);
    const copiedAll = known.has(`${line.phase} variable ${EVERY_VARIABLE}`);
    return (known.get(what) ?? -1) >= strength || (line.type === 'env' && copiedAll);
  };

  const fresh = newer.evidence.filter((line) => line.tag && phases.includes(line.phase) && !isKnown(line));
  const scripts = new Set(
    older.evidence.filter((line) => line.type === 'script').map((line) => line.process),
  );
  const byTag = new Map<string, Evidence[]>();
  for (const line of fresh) {
    const changed = line.type === 'script' && scripts.has(line.process);
    const tag = changed ? `Runs a different script${suffix(line.phase)}` : (line.tag ?? '');
    byTag.set(tag, [...(byTag.get(tag) ?? []), line]);
  }
  return {
    news: [...byTag].map(([tag, lines]) => onlyNew(tag, lines)),
    lines: fresh.map((line) => line.id),
    only: phases.length === 1 ? (phases[0] ?? null) : null,
  };
}

/** A tag such as "Contacts a.com and 2 more servers" counts everything. This one only counts what is new. */
function onlyNew(tag: string, lines: Evidence[]): string {
  const [first] = lines;
  const targets = [...new Set(lines.map((line) => line.target))];
  if (!first || targets.includes(EVERY_VARIABLE)) return tag;
  if (first.type === 'network') return `Contacts ${counted(targets, 'server')}${suffix(first.phase)}`;
  if (first.type === 'env') return `Asks for ${counted(targets, 'variable')}${suffix(first.phase)}`;
  return tag;
}

/**
 * What a line is about, so that the same thing is recognised in another version. Servers and variables have names. For
 * files it is the kind of place, because file names differ from run to run, and how far the package went there.
 */
function meaning({ phase, type, target, process, tag }: Evidence): { what: string; strength: number } {
  if (type === 'network') return { what: `${phase} server ${target}`, strength: 0 };
  if (type === 'env') return { what: `${phase} variable ${target}`, strength: 0 };
  if (type === 'script') return { what: `script ${process} ${target}`, strength: 0 };
  const words = (tag ?? '').slice(0, (tag ?? '').length - suffix(phase).length);
  for (const { look, read, change } of [...PRIVATE_PLACES, ...OTHER_PLACES]) {
    const strength = [look, read, change].indexOf(words);
    if (strength >= 0) return { what: `${phase} place ${read}`, strength };
  }
  return { what: `${phase} ${words}`, strength: 0 };
}
