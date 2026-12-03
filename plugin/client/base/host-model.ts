// Pure host color assignment and multi-select filtering helpers shared by Home and Project screens.

export const HOST_PALETTE = [
  '#3B82F6', // blue
  '#10B981', // emerald
  '#F59E0B', // amber
  '#A855F7', // violet
  '#EC4899', // rose
  '#06B6D4', // cyan
  '#F97316', // orange
  '#6366F1', // indigo
] as const;

/** Stable, deterministic accent color for a host label across every screen. */
export function hostColor(host: string): string {
  const normalized = host.trim().toLowerCase();
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return HOST_PALETTE[(hash >>> 0) % HOST_PALETTE.length]!;
}

/** Collects distinct hosts from a list of items with `hosts`, ordered by count desc then name asc. */
export function collectHostCounts(items: ReadonlyArray<{ hosts?: readonly string[] }>): Array<{ host: string; count: number; color: string }> {
  const counts = new Map<string, number>();
  for (const item of items) {
    for (const raw of item.hosts ?? []) {
      const host = raw.trim();
      if (!host) continue;
      counts.set(host, (counts.get(host) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([host, count]) => ({ host, count, color: hostColor(host) }));
}

/** Toggles a host in a multi-select filter list. */
export function toggleHostSelection(selected: readonly string[], host: string): string[] {
  return selected.includes(host) ? selected.filter((item) => item !== host) : [...selected, host];
}

/** Matches an item against a multi-select host filter; empty selection matches everything. */
export function matchesHostFilter(itemHosts: readonly string[] | undefined, selected: readonly string[]): boolean {
  if (selected.length === 0) return true;
  if (!itemHosts || itemHosts.length === 0) return false;
  return itemHosts.some((host) => selected.includes(host));
}
