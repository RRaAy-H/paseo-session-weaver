/**
 * Pure changelog parser, "What's new" gating policy, and GitHub issue link builder for Session Weaver.
 * Kept free of React / React Native / Node dependencies so both client UI and Vitest unit tests share one source of truth.
 */

export const GITHUB_REPO_SLUG = 'yiju-zhao/paseo-session-weaver';
export const GITHUB_REPO_URL = `https://github.com/${GITHUB_REPO_SLUG}`;
export const GITHUB_RELEASES_URL = `${GITHUB_REPO_URL}/releases`;
export const GITHUB_NEW_ISSUE_URL = `${GITHUB_REPO_URL}/issues/new`;

export type InlineRun = {
  text: string;
  bold?: boolean;
  code?: boolean;
};

export type ReleaseEntry = {
  /** Stable key for React lists: semantic version when present, else the raw heading line. */
  id: string;
  /** Normalized version without leading `v`, e.g. `0.2.6`, or `null` for unversioned historical notes. */
  version: string | null;
  /** Human-readable date string as written in CHANGELOG.md, e.g. `December 6, 2026`. */
  date: string | null;
  /** ISO calendar date (`YYYY-MM-DD`) derived from `date` when parseable. */
  isoDate: string | null;
  /** Optional release headline after the em-dash or dot separator. */
  title: string | null;
  /** Bullet items belonging to this version, newest-first order preserved from CHANGELOG.md. */
  items: string[];
};

const MONTHS: Record<string, string> = {
  january: '01',
  february: '02',
  march: '03',
  april: '04',
  may: '05',
  june: '06',
  july: '07',
  august: '08',
  september: '09',
  october: '10',
  november: '11',
  december: '12',
};

/** Converts `December 6, 2026` or `2026-12-06` into `YYYY-MM-DD`, returning `null` if unparseable. */
export function parseChangelogDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (iso) return trimmed;
  const long = /^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})$/.exec(trimmed);
  if (!long) return null;
  const month = MONTHS[long[1]!.toLowerCase()];
  if (!month) return null;
  const day = long[2]!.padStart(2, '0');
  return `${long[3]}-${month}-${day}`;
}

function parseHeadingLine(line: string): Omit<ReleaseEntry, 'items'> | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  // Format 1: **December 6, 2026 · v0.2.6 — Title** or **November 26, 2026 · Settings and navigation**
  const boldMatch = /^\*\*(.+)\*\*$/.exec(trimmed);
  if (boldMatch) {
    const inner = boldMatch[1]!.trim();
    const parts = inner.split(/\s*·\s*/);
    const maybeDate = parts[0]?.trim() ?? null;
    const isoDate = parseChangelogDate(maybeDate);
    const rest = isoDate ? parts.slice(1).join(' · ').trim() : inner;
    const date = isoDate ? maybeDate : null;
    const verMatch = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?:\s*[—–-]\s*(.+))?$/.exec(rest);
    if (verMatch) {
      const version = verMatch[1]!;
      const title = verMatch[2]?.trim() || null;
      return { id: version, version, date, isoDate, title };
    }
    return {
      id: inner,
      version: null,
      date,
      isoDate,
      title: rest || inner,
    };
  }

  // Format 2: ## [v0.2.6] - 2026-12-06 or ## v0.2.6 — Title (2026-12-06)
  const mdHeading = /^##\s+(.+)$/.exec(trimmed);
  if (mdHeading) {
    const inner = mdHeading[1]!.trim();
    const verMatch = /^\[?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\]?(?:\s*[—–-]\s*(.+))?$/.exec(inner);
    if (verMatch) {
      const version = verMatch[1]!;
      const tail = verMatch[2]?.trim() ?? '';
      const isoDate = parseChangelogDate(tail);
      return {
        id: version,
        version,
        date: isoDate ? tail : null,
        isoDate,
        title: isoDate ? null : tail || null,
      };
    }
  }

  return null;
}

/** Parses `plugin/CHANGELOG.md` into structured release entries, preserving newest-first order. */
export function parseChangelog(raw: string): ReleaseEntry[] {
  const entries: ReleaseEntry[] = [];
  let current: ReleaseEntry | null = null;

  for (const rawLine of raw.replace(/\r\n/g, '\n').split('\n')) {
    const heading = parseHeadingLine(rawLine);
    if (heading) {
      current = { ...heading, items: [] };
      entries.push(current);
      continue;
    }

    if (!current) continue;
    const bullet = /^\s*[-*]\s+(.+)$/.exec(rawLine);
    if (bullet) {
      current.items.push(bullet[1]!.trim());
      continue;
    }

    const continuation = rawLine.trim();
    if (continuation && current.items.length > 0 && !continuation.startsWith('#')) {
      current.items[current.items.length - 1] = `${current.items[current.items.length - 1]} ${continuation}`;
    }
  }

  return entries.filter((entry) => entry.items.length > 0 || entry.version !== null);
}

/** Returns the newest ISO date (`YYYY-MM-DD`) found in parsed changelog entries, e.g. `2026-12-06`. */
export function latestReleaseIsoDate(entries: readonly ReleaseEntry[]): string | null {
  for (const entry of entries) {
    if (entry.isoDate) return entry.isoDate;
  }
  return null;
}

/** Splits inline `**bold**` and `` `code` `` markdown runs for native `<Text>` rendering. */
export function inlineRuns(line: string): InlineRun[] {
  const runs: InlineRun[] = [];
  const token = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let lastIndex = 0;

  for (const match of line.matchAll(token)) {
    const index = match.index ?? 0;
    if (index > lastIndex) {
      runs.push({ text: line.slice(lastIndex, index) });
    }
    const raw = match[0];
    if (raw.startsWith('**') && raw.endsWith('**')) {
      runs.push({ text: raw.slice(2, -2), bold: true });
    } else if (raw.startsWith('`') && raw.endsWith('`')) {
      runs.push({ text: raw.slice(1, -1), code: true });
    } else {
      runs.push({ text: raw });
    }
    lastIndex = index + raw.length;
  }

  if (lastIndex < line.length) {
    runs.push({ text: line.slice(lastIndex) });
  }
  return runs.length > 0 ? runs : [{ text: line }];
}

/** Returns `true` for prerelease versions like `0.2.7-beta.1` or `1.0.0-rc.1`. */
export function isPrerelease(version: string): boolean {
  return /^\d+\.\d+\.\d+-[0-9A-Za-z.-]+/.test(version.trim());
}

/**
 * Decides whether "What's new" should open automatically on this device:
 * - Silent on first install (`lastSeen === null`), recording `installed` so the next update triggers it.
 * - Silent while onboarding is active or loading.
 * - Silent on beta/prerelease builds (`Betas stay quiet.`), preserving `lastSeen` for the next stable release.
 * - Silent when the Settings → General switch is off, recording `installed` so turning it back on won't replay old notes.
 * - Opens once when a new stable version has matching release notes in `CHANGELOG.md`.
 */
export function shouldShowWhatsNew(input: {
  installed: string;
  lastSeen: string | null;
  enabled: boolean;
  onboarding: boolean;
  entries: readonly ReleaseEntry[];
}): { show: boolean; record?: string } {
  const installed = input.installed.trim();
  if (!installed || input.onboarding) return { show: false };
  if (input.lastSeen === null) return { show: false, record: installed };
  if (input.lastSeen === installed) return { show: false };
  if (isPrerelease(installed)) return { show: false };
  if (!input.enabled) return { show: false, record: installed };

  const hasNotes = input.entries.some((entry) => entry.version === installed && entry.items.length > 0);
  if (!hasNotes) return { show: false };

  return { show: true };
}

/** Builds a clean prefilled GitHub new-issue URL containing only non-sensitive version/mode diagnostics. */
export function buildReportIssueUrl(input: {
  version: string;
  revision?: string | null;
  mode?: 'host' | 'client';
}): string {
  const lines = [
    '## Summary',
    '',
    '<!-- Describe the bug, idea, or feedback -->',
    '',
    '## Steps to reproduce (if applicable)',
    '',
    '1. ',
    '',
    '## Environment',
    `- Session Weaver: v${input.version}`,
    ...(input.revision ? [`- Source revision: ${input.revision}`] : []),
    ...(input.mode ? [`- Operating mode: ${input.mode === 'client' ? 'Client Mode' : 'Host Mode'}`] : []),
  ];
  const params = new URLSearchParams({
    body: lines.join('\n'),
  });
  return `${GITHUB_NEW_ISSUE_URL}?${params.toString()}`;
}
