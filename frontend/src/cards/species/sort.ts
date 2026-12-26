/** Sorting and small helpers of the species card (architecture.md §18.2). */
import type { SpeciesSort, SpeciesStats } from "../../types/contract";

export const SORTS: readonly SpeciesSort[] = ["count", "recent", "name", "confidence"];

const collators = new Map<string, Intl.Collator>();

function collatorFor(language: string | undefined): Intl.Collator {
  const key = language ?? "";
  let collator = collators.get(key);
  if (!collator) {
    try {
      collator = new Intl.Collator(language, { sensitivity: "base" });
    } catch {
      collator = new Intl.Collator(undefined, { sensitivity: "base" });
    }
    collators.set(key, collator);
  }
  return collator;
}

const time = (value: string | null): number => {
  if (!value) return Number.NEGATIVE_INFINITY;
  const ms = new Date(value).getTime();
  return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
};

/**
 * Sort a species list without changing it. `count` by count, `recent` by
 * `last_heard`, `confidence` by `max_confidence` (all descending), `name` by
 * common name in the locale's collation. Ties fall back to the common name.
 */
export function sortSpecies(
  rows: readonly SpeciesStats[],
  sort: SpeciesSort,
  language?: string,
): SpeciesStats[] {
  const collator = collatorFor(language);
  const byName = (a: SpeciesStats, b: SpeciesStats) =>
    collator.compare(a.species.common_name, b.species.common_name);
  const primary: Record<SpeciesSort, (a: SpeciesStats, b: SpeciesStats) => number> = {
    count: (a, b) => b.count - a.count,
    recent: (a, b) => time(b.last_heard) - time(a.last_heard),
    name: () => 0,
    confidence: (a, b) => (b.max_confidence ?? -1) - (a.max_confidence ?? -1),
  };
  const compare = primary[sort] ?? primary.count;
  return [...rows].sort((a, b) => compare(a, b) || byName(a, b));
}
