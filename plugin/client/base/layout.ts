/**
 * The three layouts every base screen is drawn in. `desktop`: the full table. `panel`: one column in a pointer-driven
 * window (a sidebar panel, a narrowed desktop window, the space left beside Steward). `phone`: the same column where
 * there is no hover, so what hover reveals elsewhere sits behind a long press.
 */
export type Layout = 'desktop' | 'panel' | 'phone';

/** Below this the table's columns no longer fit their content. */
export const DESKTOP_MIN_WIDTH = 1000;

/** `width` is that of the screen's own root, not the window: a panel beside a conversation is narrow in a wide window. */
export function layoutFor(width: number, isCompactHost: boolean): Layout {
  if (isCompactHost) return 'phone';
  return width >= DESKTOP_MIN_WIDTH ? 'desktop' : 'panel';
}

/** How long ago `at` was, as short as a table cell needs it: `now`, `12m`, `5h`, `16d`. */
export function ago(at: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(at)) / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return minutes + 'm';
  if (minutes < 24 * 60) return Math.floor(minutes / 60) + 'h';
  return Math.floor(minutes / (24 * 60)) + 'd';
}
