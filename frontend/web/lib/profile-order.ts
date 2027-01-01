interface Dated {
  startDate?: string | undefined;
  endDate?: string | undefined;
  displayOrder: number;
}

/** Sorts after every real date: the entry has started and has no end, so it is the current one. */
const CURRENT = "9999-12-31";

/**
 * Work and education the way employers read them: a current entry first, then the one that ended
 * last, and entries without any date at the end. Equal dates keep the order they were saved in.
 */
export function inDateOrder<T extends object>(entries: readonly T[]): T[] {
  const end = (entry: Dated) => entry.endDate || (entry.startDate ? CURRENT : "");
  return [...entries].sort((first, second) => {
    const a = first as Dated;
    const b = second as Dated;
    return (
      end(b).localeCompare(end(a)) ||
      (b.startDate ?? "").localeCompare(a.startDate ?? "") ||
      a.displayOrder - b.displayOrder
    );
  });
}
