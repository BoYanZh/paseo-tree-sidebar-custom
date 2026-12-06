/** Ignore deleted hosts without discarding offline hosts (which remain in the catalog). */
export function resolveHostFilter(saved: readonly string[], knownIds: readonly string[]): ReadonlySet<string> {
  if (saved.length === 0) return new Set();
  const known = new Set(knownIds);
  return new Set(saved.filter((id) => known.has(id)));
}

/** Selecting a host from All starts a selection. Unchecking the last one returns to All. */
export function toggleHostFilter(selected: ReadonlySet<string>, id: string): string[] {
  return selected.has(id) ? [...selected].filter((other) => other !== id) : [...selected, id];
}
