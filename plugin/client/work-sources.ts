type SourceSession = { short_id: string; title: string };
type SessionSources = { session: SourceSession; references: string[] };

/** A session only belongs to a work item when one of that item's own records identifies it. */
export function groupWorkSources(
  references: string[], checked: string | null | undefined,
  sessions: ReadonlyMap<string, SourceSession>, resolved: Readonly<Record<string, SourceSession>> = {},
) {
  const grouped = new Map<string, SessionSources>();
  const other: string[] = [];
  for (const address of new Set([...(checked ? [checked] : []), ...references])) {
    const shortId = address.startsWith('s:') ? address.slice(2).split('#')[0] : undefined;
    const session = shortId ? sessions.get(shortId) ?? { short_id: shortId, title: '' } : resolved[address];
    if (!session) {
      other.push(address);
      continue;
    }
    let group = grouped.get(session.short_id);
    if (!group) {
      group = { session, references: [] };
      grouped.set(session.short_id, group);
    }
    if (address !== 's:' + session.short_id) group.references.push(address);
  }
  return { sessions: [...grouped.values()], other };
}

export function referenceLabel(address: string, withinSession = false) {
  if (address.startsWith('s:')) {
    const [session, ordinal] = address.slice(2).split('#');
    if (!ordinal) return 'Session ' + session;
    const [turn, item] = ordinal.split('.');
    return (withinSession ? '' : session + ' · ') + 'Turn ' + turn + (item ? ' · Item ' + item : '');
  }
  const [kind, id] = address.split(':');
  const kinds: Record<string, string> = { digest: 'Digest', chunk: 'Excerpt', event: 'Change', question: 'Question' };
  const label = Object.hasOwn(kinds, kind) ? kinds[kind] : undefined;
  return label && id ? label + ' ' + id : address;
}
