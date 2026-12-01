// What the record viewer works out from an address, kept apart from its views so it can be tested.

/**
 * The lines a chunk address cites (`chunk:12#L3-L5`, counted from 1) when the excerpt's `lineCount` lines hold them
 * all. `null` when they lie beyond the excerpt, which is cut at a few thousand characters (the server then gives the
 * lines on their own); `undefined` when the address cites no lines.
 */
export function citedRange(address: string, lineCount: number): { first: number; last: number } | null | undefined {
  const lines = /#L([1-9]\d*)(?:-L([1-9]\d*))?$/.exec(address);
  if (!lines) return undefined;
  const first = Number(lines[1]);
  const last = Number(lines[2] ?? lines[1]);
  return first <= last && last <= lineCount ? { first, last } : null;
}

/**
 * The session an evidence address belongs to, as `s:<short>`: the address itself names it for a turn, an item or a
 * chapter; anything else names it only in its record. `null` when neither does.
 */
export function sessionOf(address: string, recorded: { short_id: string } | string | null): string | null {
  if (address.startsWith('s:')) return address.split('#')[0];
  if (recorded === null) return null;
  return typeof recorded === 'string' ? recorded : 's:' + recorded.short_id;
}

/** What a list of sources calls an address of a session: `Chapter 2`, `Turn 14`, `Turn 14 · item 3`; anything else as it is. */
export function addressLabel(address: string): string {
  const part = /^s:[^\s#]+#(c?)(\d+)(?:\.(\d+))?$/.exec(address);
  if (!part) return address;
  if (part[1] === 'c') return 'Chapter ' + part[2];
  return part[3] === undefined ? 'Turn ' + part[2] : `Turn ${part[2]} · item ${part[3]}`;
}
