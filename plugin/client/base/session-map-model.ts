import type { PluginButton, PluginButtonRegistration, PluginClientContext } from '@getpaseo/plugin/client';

// What the Session map panel and the record viewer compute for display, kept apart from their views so it can be
// tested: how a time and a stretch of turns are written, how key moments are grouped and folded by category for fast
// navigation, and the composer pill that follows Paseo's agents.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (value: number): string => String(value).padStart(2, '0');

/** Canonical display order of key-moment categories in the Session map sidebar. */
export const MOMENT_KINDS = ['decision', 'result', 'failure', 'pivot'] as const;
export type MomentKind = (typeof MOMENT_KINDS)[number];

/** The two Level-2 navigation modes of the Session map sidebar. */
export type MapView = 'by_type' | 'chapters';

/** Minimal key-moment shape used by pure Session map display helpers. */
export type MapMoment = { kind: MomentKind; text: string; turn: string };

/** Minimal chapter shape used by pure Session map display helpers. */
export type MapChapter = {
  position: number;
  title: string;
  asked: { text: string };
  outcome: { text: string };
  key_moments: readonly MapMoment[];
  first_turn: string;
  last_turn: string;
  closed: boolean;
};

/** A key moment anchored to its chapter, for category-first browsing and direct jump navigation. */
export type CategorizedMoment = {
  key: string;
  moment: MapMoment;
  turn: number;
  chapterPosition: number;
  chapterTitle: string;
};

export type MomentGroup = {
  kind: MomentKind;
  items: CategorizedMoment[];
};

export type MomentKindCount = {
  kind: MomentKind;
  count: number;
};

/** Default visible items per category before folding earlier items in the combined category view. */
export const CATEGORY_VISIBLE_LIMIT = 5;

/** A moment in the reader's time zone, as the mockups write it: `28 Nov 09:15`, with the year when it is not this one. */
export function stamp(at: string, now: number): string {
  const date = new Date(at);
  const year = date.getFullYear() === new Date(now).getFullYear() ? '' : ' ' + date.getFullYear();
  return `${date.getDate()} ${MONTHS[date.getMonth()]}${year} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * When a chapter ran: `28 Nov 09:15–17:30`, `22 Nov 11:05–24 Nov 16:20` across days, `30 Nov 09:40–now` while it is
 * open. `null` when its first turn has no time.
 */
export function timeSpan(startedAt: string | null, endedAt: string | null, isOpen: boolean, now: number): string | null {
  if (startedAt === null) return null;
  const start = stamp(startedAt, now);
  if (isOpen) return start + '–now';
  const end = endedAt === null ? start : stamp(endedAt, now);
  if (end === start) return start;
  const day = (text: string): string => text.slice(0, text.lastIndexOf(' '));
  return start + '–' + (day(end) === day(start) ? end.slice(end.lastIndexOf(' ') + 1) : end);
}

/** The number of the turn an address names: `44` for `s:9e3779b1#44` or `s:9e3779b1@studio#44.2`. */
export const turnOf = (address: string): number => Number.parseInt(address.split('#')[1], 10);

/** The turns a chapter covers: `turns 40–52`, or `turn 9` when it is one. */
export function turnSpan(firstTurn: string, lastTurn: string): string {
  const [first, last] = [turnOf(firstTurn), turnOf(lastTurn)];
  return first === last ? `turn ${first}` : `turns ${first}–${last}`;
}

/**
 * Groups every chapter's key moments by kind in canonical order, keeping chronological order inside each group and
 * omitting kinds with no moments.
 */
export function groupMomentsByKind(chapters: readonly MapChapter[]): MomentGroup[] {
  const buckets = new Map<MomentKind, CategorizedMoment[]>(MOMENT_KINDS.map((kind) => [kind, []]));
  for (const chapter of chapters) {
    chapter.key_moments.forEach((moment, index) => {
      buckets.get(moment.kind)?.push({
        key: `${chapter.position}/${index}`,
        moment,
        turn: turnOf(moment.turn),
        chapterPosition: chapter.position,
        chapterTitle: chapter.title,
      });
    });
  }
  return MOMENT_KINDS.map((kind) => ({ kind, items: buckets.get(kind)! })).filter((group) => group.items.length > 0);
}

/** Total number of key moments across all category groups. */
export function totalMomentCount(groups: readonly MomentGroup[]): number {
  return groups.reduce((sum, group) => sum + group.items.length, 0);
}

/**
 * Picks which Level-2 view to render: defaults to `by_type` whenever key moments exist, and falls back to `chapters`
 * when a session has chapters but no key moments yet.
 */
export function resolveMapView(selected: MapView | undefined, momentCount: number): MapView {
  if (momentCount === 0) return 'chapters';
  return selected ?? 'by_type';
}

/** Clears a selected category filter if a live update removed the last moment of that kind. */
export function resolveKindFilter(selected: MomentKind | undefined, groups: readonly MomentGroup[]): MomentKind | undefined {
  if (selected === undefined) return undefined;
  return groups.some((group) => group.kind === selected) ? selected : undefined;
}

/**
 * Slices a category's items for the combined `by_type` view: keeps the latest `limit` items in chronological order once
 * at least two earlier items would be folded (never hides a single item behind a fold row).
 */
export function visibleGroupItems(
  items: readonly CategorizedMoment[],
  isExpanded: boolean,
  limit = CATEGORY_VISIBLE_LIMIT,
): { items: readonly CategorizedMoment[]; hiddenEarlier: number } {
  if (isExpanded || items.length <= limit + 1) return { items, hiddenEarlier: 0 };
  return { items: items.slice(-limit), hiddenEarlier: items.length - limit };
}

/** Non-zero counts of a single chapter's key moments in canonical category order, for compact chapter badges. */
export function chapterMomentCounts(moments: readonly MapMoment[]): MomentKindCount[] {
  const counts = new Map<MomentKind, number>();
  for (const moment of moments) counts.set(moment.kind, (counts.get(moment.kind) ?? 0) + 1);
  return MOMENT_KINDS.flatMap((kind) => {
    const count = counts.get(kind) ?? 0;
    return count > 0 ? [{ kind, count }] : [];
  });
}

/** One-line takeaway shown on a collapsed chapter row: prefers the outcome, falling back to what was asked. */
export function chapterSummary(chapter: Pick<MapChapter, 'asked' | 'outcome'>): string {
  const outcome = chapter.outcome.text.trim();
  return outcome !== '' ? outcome : chapter.asked.text.trim();
}

type Agent = { id: string; workspaceId?: string | null };

/**
 * Puts `button` on the composer of every agent Paseo lists, and keeps it there as agents come, move workspace and go:
 * a pill belongs to one agent in one workspace. Returns what removes them all and stops following.
 */
export function followAgents(
  client: Pick<PluginClientContext, 'paseo' | 'addComposerPill'>, id: string, button: (agent: { agentId: string; workspaceId: string }) => PluginButton,
): () => void {
  const pills = new Map<string, { workspaceId: string; registration: PluginButtonRegistration }>();
  const lifetime = new AbortController();
  const remove = (agentId: string): void => {
    pills.get(agentId)?.registration.remove();
    pills.delete(agentId);
  };
  const add = ({ id: agentId, workspaceId }: Agent): void => {
    // An agent still being created has no workspace yet, and an update can arrive after the cleanup.
    if (!workspaceId || lifetime.signal.aborted || pills.get(agentId)?.workspaceId === workspaceId) return;
    remove(agentId);
    pills.set(agentId, { workspaceId, registration: client.addComposerPill({ id, workspaceId, agentId, button: button({ agentId, workspaceId }) }) });
  };
  void client.paseo.agents.list({ subscribe: {}, signal: lifetime.signal }).then(({ subscription }) => {
    subscription.subscribe({
      snapshot({ entries }) {
        const listed = new Set(entries.map(({ agent }) => agent.id));
        for (const agentId of [...pills.keys()]) if (!listed.has(agentId)) remove(agentId);
        for (const { agent } of entries) add(agent);
      },
      update(message) {
        if (message.type !== 'agent_update') return;
        if (message.payload.kind === 'remove') remove(message.payload.agentId);
        else add(message.payload.agent);
      },
    });
  }).catch((error: unknown) => {
    // The host went away or the plugin stopped; the pills come back with the next start.
    if (!lifetime.signal.aborted) console.error('Task Manager could not follow the agent list', error);
  });
  return () => {
    lifetime.abort();
    for (const agentId of [...pills.keys()]) remove(agentId);
  };
}
