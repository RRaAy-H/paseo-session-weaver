import type { PluginButton, PluginButtonRegistration, PluginClientContext } from '@getpaseo/plugin/client';

// What the Session map panel and the record viewer compute for display, kept apart from their views so it can be
// tested: how times and turn spans are formatted, how each chapter's Level-2 item-level roadmap nodes are assembled
// for direct jumping inside Paseo's session window, and the composer pill that follows Paseo's agents.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (value: number): string => String(value).padStart(2, '0');

export type MomentKind = 'decision' | 'result' | 'failure' | 'pivot';
export type SessionNodeKind = 'user' | 'output' | 'tool' | 'subagent' | 'question';
export type RoadmapChildKind = SessionNodeKind | 'summary';

/** Minimal key-moment shape used when falling back on maps with no raw turn items stored. */
export type MapMoment = { kind: MomentKind; text: string; turn: string };

/** Minimal chapter shape used by pure Session map display helpers. */
export type MapChapter = {
  position: number;
  tag?: string | null;
  title: string;
  asked: { text: string };
  outcome: { text: string };
  key_moments: readonly MapMoment[];
  first_turn: string;
  last_turn: string;
  closed: boolean;
};

/**
 * Eight high-distinction accent hues assigned in order of first appearance within a session, so the core topics of
 * any session stay visually distinct without hash collisions and stay legible across both light and dark themes.
 */
export const CHAPTER_TAG_PALETTE = [
  '#60a5fa',
  '#34d399',
  '#f59e0b',
  '#a78bfa',
  '#f472b6',
  '#22d3ee',
  '#fb923c',
  '#94a3b8',
] as const;

export type ChapterTopic = {
  key: string;
  label: string;
  color: string;
  count: number;
};

/** Canonical lookup key for a chapter topic tag (`null` when absent or blank). */
export function normalizeTopicKey(tag: string | null | undefined): string | null {
  if (!tag) return null;
  const trimmed = tag.trim();
  return trimmed === '' ? null : trimmed.toLowerCase();
}

/**
 * Collects unique session-scoped chapter topics in order of first appearance, assigning each a distinct color from
 * `CHAPTER_TAG_PALETTE` and counting how many chapters belong to it.
 */
export function collectChapterTopics(chapters: ReadonlyArray<{ tag?: string | null }>): ChapterTopic[] {
  const byKey = new Map<string, ChapterTopic>();
  const ordered: ChapterTopic[] = [];
  for (const chapter of chapters) {
    const key = normalizeTopicKey(chapter.tag);
    if (key === null) continue;
    const existing = byKey.get(key);
    if (existing) {
      existing.count += 1;
      continue;
    }
    const topic: ChapterTopic = {
      key,
      label: chapter.tag!.trim(),
      color: CHAPTER_TAG_PALETTE[ordered.length % CHAPTER_TAG_PALETTE.length]!,
      count: 1,
    };
    byKey.set(key, topic);
    ordered.push(topic);
  }
  return ordered;
}

/** Resolves a chapter's topic metadata (label + session palette color) from the session's collected topics. */
export function chapterTopicOf(tag: string | null | undefined, topics: readonly ChapterTopic[]): ChapterTopic | undefined {
  const key = normalizeTopicKey(tag);
  if (key === null) return undefined;
  return topics.find((topic) => topic.key === key);
}

/** Filters chapter groups to one selected topic key, or returns all groups when `selectedKey` is null. */
export function filterChaptersByTopic<T extends { chapter: { tag?: string | null } }>(
  groups: readonly T[],
  selectedKey: string | null,
): readonly T[] {
  if (selectedKey === null) return groups;
  return groups.filter((group) => normalizeTopicKey(group.chapter.tag) === selectedKey);
}

/** Server-extracted item-level node belonging to a chapter (or live unmapped turn when `chapter === null`). */
export type SessionNode = {
  key: string;
  chapter: number | null;
  kind: SessionNodeKind;
  status?: 'ok' | 'failed';
  text: string;
  turn: number;
  address: string;
  match_texts: readonly string[];
};

/** One Level-3 item anchor inside a Level-2 turn group, jumping directly to its item/turn inside Paseo chat. */
export type RoadmapChild = {
  key: string;
  kind: RoadmapChildKind;
  status?: 'ok' | 'failed';
  text: string;
  turn: number;
  address: string;
  matchTexts: readonly string[];
};

/** One LLM-generated high-level header for a single turn. */
export type TurnHeader = {
  turn: number;
  title: string;
};

/** One Level-2 turn header inside a Level-1 chapter, expanding to show that turn's Level-3 item anchors. */
export type TurnGroup = {
  key: string;
  turn: number;
  title: string;
  items: RoadmapChild[];
};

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

/** Compact turn locator for the roadmap sidebar: `t44`. */
export const shortTurn = (address: string): string => `t${turnOf(address)}`;

/** Compact turn span for a roadmap chapter row: `t40–52`, or `t9` when it is a single turn. */
export function shortTurnSpan(firstTurn: string, lastTurn: string): string {
  const [first, last] = [turnOf(firstTurn), turnOf(lastTurn)];
  return first === last ? `t${first}` : `t${first}–${last}`;
}

/** One-line takeaway for a chapter: prefers the outcome, falling back to what was asked. */
export function chapterSummary(chapter: Pick<MapChapter, 'asked' | 'outcome'>): string {
  const outcome = chapter.outcome.text.trim();
  return outcome !== '' ? outcome : chapter.asked.text.trim();
}

function toChild(node: SessionNode): RoadmapChild {
  return {
    key: node.key,
    kind: node.kind,
    ...(node.status ? { status: node.status } : {}),
    text: node.text,
    turn: node.turn,
    address: node.address,
    matchTexts: node.match_texts,
  };
}

/**
 * Derives the Level-2 child nodes shown under a chapter in the Session map roadmap.
 * Prefers server-extracted item-level nodes (5 structural roles with exact `turn.item` addresses and match needles).
 * Falls back to `key_moments` or `chapterSummary` when a session has no extracted raw item events.
 */
export function roadmapChildren(chapter: MapChapter, sessionNodes: readonly SessionNode[] = []): RoadmapChild[] {
  const extracted = sessionNodes.filter((node) => node.chapter === chapter.position);
  if (extracted.length > 0) return extracted.map(toChild);

  if (chapter.key_moments.length > 0) {
    return chapter.key_moments.flatMap((moment, index) => {
      const text = moment.text.trim();
      if (text === '') return [];
      const isFailure = moment.kind === 'failure';
      return [{
        key: `${chapter.position}/${index}`,
        kind: isFailure ? 'tool' : 'output',
        ...(isFailure ? { status: 'failed' as const } : {}),
        text,
        turn: turnOf(moment.turn),
        address: moment.turn,
        matchTexts: [],
      }];
    });
  }
  const outcome = chapter.outcome.text.trim();
  if (outcome !== '') {
    return [{
      key: `${chapter.position}/summary`,
      kind: 'summary',
      text: outcome,
      turn: turnOf(chapter.last_turn),
      address: chapter.last_turn,
      matchTexts: [],
    }];
  }
  const asked = chapter.asked.text.trim();
  if (asked !== '') {
    return [{
      key: `${chapter.position}/summary`,
      kind: 'summary',
      text: asked,
      turn: turnOf(chapter.first_turn),
      address: chapter.first_turn,
      matchTexts: [],
    }];
  }
  return [];
}

/** Live item-level nodes from recent turns that arrived after the last closed chapter (or before any chapter exists). */
export function liveRoadmapChildren(sessionNodes: readonly SessionNode[] = []): RoadmapChild[] {
  return sessionNodes.filter((node) => node.chapter === null).map(toChild);
}

/**
 * Groups a chapter's Level-3 item anchors into chronological Level-2 turn headers (`t<N>`).
 * Prefers the LLM-synthesized high-level turn header when available, falling back to the turn's
 * user prompt, primary output, or first item while a new turn is still awaiting summarization.
 */
export function groupByTurn(
  children: readonly RoadmapChild[],
  turnHeaders: readonly TurnHeader[] = [],
): TurnGroup[] {
  const headerByTurn = new Map<number, string>();
  for (const entry of turnHeaders) {
    const trimmed = entry.title.trim();
    if (trimmed !== '') headerByTurn.set(entry.turn, trimmed);
  }
  const byTurn = new Map<number, RoadmapChild[]>();
  const order: number[] = [];
  for (const child of children) {
    let bucket = byTurn.get(child.turn);
    if (!bucket) {
      bucket = [];
      byTurn.set(child.turn, bucket);
      order.push(child.turn);
    }
    bucket.push(child);
  }
  return order.map((turn) => {
    const items = byTurn.get(turn)!;
    const lead = items.find((item) => item.kind === 'user')
      ?? items.find((item) => item.kind === 'output')
      ?? items[0]!;
    return {
      key: `turn/${turn}`,
      turn,
      title: headerByTurn.get(turn) ?? lead.text,
      items,
    };
  });
}

/**
 * Computes timeline rail dot opacity by recency (newest = 1.0, fading smoothly from 0.82 for the most recent
 * historical chapter down to 0.20 for the earliest chapter). Works naturally in both light and dark themes.
 */
export function railDotOpacity(index: number, total: number): number {
  if (total <= 1 || index >= total - 1) return 1;
  const historyCount = total - 1;
  if (historyCount === 1) return 0.72;
  const recency = Math.max(0, Math.min(1, index / (historyCount - 1)));
  return Number((0.2 + 0.62 * recency).toFixed(2));
}

/**
 * Computes chapter title opacity by recency to mirror `railDotOpacity` in a readable grayscale curve:
 * newest/current = 1.0, fading smoothly from 0.88 for the most recent historical chapter down to 0.38
 * for the earliest historical chapter. Works naturally in both light and dark themes.
 */
export function railTitleOpacity(index: number, total: number): number {
  if (total <= 1 || index >= total - 1) return 1;
  const historyCount = total - 1;
  if (historyCount === 1) return 0.78;
  const recency = Math.max(0, Math.min(1, index / (historyCount - 1)));
  return Number((0.38 + 0.5 * recency).toFixed(2));
}

type Agent = {
  id: string;
  workspaceId?: string | null;
  background?: boolean;
  lastActivityAt?: string | null;
  updatedAt?: string | null;
};

export type WorkspaceAgentInfo = {
  id: string;
  workspaceId: string;
  background?: boolean;
  activityAt?: string | null;
};

/**
 * Tracks all agents per workspace, mounted composer pill anchors, and the last active agent for each workspace so a
 * single Explorer `Session map` panel cleanly follows whichever agent window is active without duplicating tabs.
 */
export type WorkspaceAgentTracker = {
  setAgents(agents: readonly WorkspaceAgentInfo[]): void;
  upsertAgent(agent: WorkspaceAgentInfo): void;
  removeAgent(agentId: string): void;
  agentsIn(workspaceId: string): readonly string[];
  select(workspaceId: string, agentId: string): void;
  setPillElement(workspaceId: string, agentId: string, element: unknown): void;
  getPillElement(workspaceId: string, agentId: string): unknown;
  pillElementsIn(workspaceId: string): ReadonlyArray<{ agentId: string; element: unknown }>;
  /** Notifies subscribers that a mounted pill's visibility changed without replacing its element ref. */
  ping(): void;
  resolveActive(workspaceId: string, detectedAgentId?: string | null): string | undefined;
  subscribe(listener: () => void): () => void;
  getVersion(): number;
};

function compareActivityDesc(a: WorkspaceAgentInfo, b: WorkspaceAgentInfo): number {
  const ta = a.activityAt ? Date.parse(a.activityAt) : 0;
  const tb = b.activityAt ? Date.parse(b.activityAt) : 0;
  if (tb !== ta) return tb - ta;
  return a.id.localeCompare(b.id);
}

/** Creates an isolated reactive tracker for workspace agents and the active session inside each workspace. */
export function createWorkspaceAgentTracker(): WorkspaceAgentTracker {
  const agents = new Map<string, WorkspaceAgentInfo>();
  const selected = new Map<string, string>();
  const pillElements = new Map<string, { workspaceId: string; element: unknown }>();
  const listeners = new Set<() => void>();
  let version = 0;

  const notify = (): void => {
    version += 1;
    for (const listener of [...listeners]) listener();
  };

  const agentsIn = (workspaceId: string): readonly string[] => {
    const inWorkspace: WorkspaceAgentInfo[] = [];
    for (const info of agents.values()) {
      if (info.workspaceId === workspaceId) inWorkspace.push(info);
    }
    const foreground = inWorkspace.filter((info) => !info.background);
    const ordered = (foreground.length > 0 ? foreground : inWorkspace).sort(compareActivityDesc);
    return ordered.map((info) => info.id);
  };

  const pruneStaleSelections = (): void => {
    for (const [workspaceId, agentId] of [...selected.entries()]) {
      const info = agents.get(agentId);
      if (!info || info.workspaceId !== workspaceId) selected.delete(workspaceId);
    }
  };

  return {
    setAgents(list) {
      agents.clear();
      for (const info of list) agents.set(info.id, info);
      pruneStaleSelections();
      notify();
    },
    upsertAgent(info) {
      const prev = agents.get(info.id);
      if (prev && prev.workspaceId !== info.workspaceId && selected.get(prev.workspaceId) === info.id) {
        selected.delete(prev.workspaceId);
      }
      agents.set(info.id, info);
      notify();
    },
    removeAgent(agentId) {
      const prev = agents.get(agentId);
      agents.delete(agentId);
      pillElements.delete(agentId);
      if (prev && selected.get(prev.workspaceId) === agentId) selected.delete(prev.workspaceId);
      notify();
    },
    agentsIn,
    select(workspaceId, agentId) {
      if (selected.get(workspaceId) === agentId) return;
      selected.set(workspaceId, agentId);
      notify();
    },
    setPillElement(workspaceId, agentId, element) {
      if (element === null || element === undefined) {
        if (pillElements.delete(agentId)) notify();
        return;
      }
      const prev = pillElements.get(agentId);
      if (prev && prev.workspaceId === workspaceId && prev.element === element) return;
      pillElements.set(agentId, { workspaceId, element });
      notify();
    },
    getPillElement(workspaceId, agentId) {
      const entry = pillElements.get(agentId);
      return entry && entry.workspaceId === workspaceId ? entry.element : null;
    },
    pillElementsIn(workspaceId) {
      const result: Array<{ agentId: string; element: unknown }> = [];
      for (const [agentId, entry] of pillElements.entries()) {
        if (entry.workspaceId === workspaceId && entry.element) {
          result.push({ agentId, element: entry.element });
        }
      }
      return result;
    },
    ping() {
      notify();
    },
    resolveActive(workspaceId, detectedAgentId) {
      const known = agentsIn(workspaceId);
      const knownSet = new Set(known);
      if (detectedAgentId && (knownSet.size === 0 || knownSet.has(detectedAgentId))) {
        return detectedAgentId;
      }
      const explicit = selected.get(workspaceId);
      if (explicit && (knownSet.size === 0 || knownSet.has(explicit))) {
        return explicit;
      }
      return known[0];
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getVersion: () => version,
  };
}

/**
 * Puts `button` on the composer of every agent Paseo lists, and keeps it there as agents come, move workspace and go:
 * a pill belongs to one agent in one workspace. Optionally feeds live workspace agent membership into `tracker`.
 * Returns what removes them all and stops following.
 */
export function followAgents(
  client: Pick<PluginClientContext, 'paseo' | 'addComposerPill'>,
  id: string,
  button: (agent: { agentId: string; workspaceId: string }) => PluginButton,
  tracker?: Pick<WorkspaceAgentTracker, 'setAgents' | 'upsertAgent' | 'removeAgent'>,
): () => void {
  const pills = new Map<string, { workspaceId: string; registration: PluginButtonRegistration }>();
  const lifetime = new AbortController();
  const toInfo = (agent: Agent): WorkspaceAgentInfo | null => (
    agent.workspaceId
      ? {
        id: agent.id,
        workspaceId: agent.workspaceId,
        background: agent.background,
        activityAt: agent.lastActivityAt ?? agent.updatedAt ?? null,
      }
      : null
  );
  const remove = (agentId: string): void => {
    pills.get(agentId)?.registration.remove();
    pills.delete(agentId);
  };
  const add = (agent: Agent): void => {
    const { id: agentId, workspaceId } = agent;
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
        const infos: WorkspaceAgentInfo[] = [];
        for (const { agent } of entries) {
          add(agent);
          const info = toInfo(agent);
          if (info) infos.push(info);
        }
        tracker?.setAgents(infos);
      },
      update(message) {
        if (message.type !== 'agent_update') return;
        if (message.payload.kind === 'remove') {
          remove(message.payload.agentId);
          tracker?.removeAgent(message.payload.agentId);
        } else {
          add(message.payload.agent);
          const info = toInfo(message.payload.agent);
          if (info) tracker?.upsertAgent(info);
        }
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
