import type { DatabaseSync } from 'node:sqlite';

import { parseEntityKey } from '../changes.ts';
import { CLOSED } from '../stage.ts';
import { PRIORITIES } from '../types.ts';
import type { Priority, Stage } from '../types.ts';
import { elapsed } from './definition.ts';
import type { LineContent, ModuleItem } from './definition.ts';
import { compareText, healthOf, ITEM_COLUMNS, itemsByList, later, noSessions, summarizeSessions } from './read.ts';
import type { Health, ItemRow, SessionCounts, SessionSummary, WaitingBucket } from './read.ts';
import { positionOf } from './templates.ts';
import type { TemplateId } from './templates.ts';

/** One project on the home page: the six things a line shows, and what sorts and filters the lines. */
export type HomeLine = {
  project_id: string;
  title: string;
  /** Focus: P0 or P1 and not parked. Later: every other open project. */
  tier: 'focus' | 'later';
  priority: Priority | null;
  stage: Stage;
  template: TemplateId | null;
  area: string | null;
  health: Health;
  /** Where it stands, from the progress module of its template. */
  position: string | null;
  /** The sentence of its Status module. */
  sentence: string | null;
  /** The first item of Next. */
  next_step: string | null;
  sessions: SessionCounts;
  /** When the project's record last changed; a line unchanged for a week is shown greyed. */
  updated_at: string;
  last_activity_at: string;
};

export type HomeLines = {
  /** Focus before Later; within a tier by priority, then needs you before moving before quiet, then latest activity. */
  lines: HomeLine[];
  /** The sessions linked to no project. `null` when the lines are limited to an area: such sessions have none. */
  no_project: { health: Health; sessions: SessionCounts; last_activity_at: string | null } | null;
  /** Projects that are done, abandoned or merged: counted, not listed. */
  closed: number;
};

type Surveyed = { line: HomeLine; isClosed: boolean; rows: ItemRow[]; waiting: SessionSummary['waiting'] };

const HEALTH_ORDER: Record<Health, number> = { needs_you: 0, moving: 1, quiet: 2 };

function priorityRank(priority: Priority | null): number {
  return priority === null ? PRIORITIES.length : PRIORITIES.indexOf(priority);
}

/** Every live project of the area (all areas without one) with what its line and the briefing are built from. */
function survey(db: DatabaseSync, now: Date, area: string | undefined): { projects: Surveyed[]; unlinked: SessionSummary } {
  const projects = db
    .prepare(
      // The newest event by id is the last recorded one, and finding it reads one row per project, not every event.
      `SELECT id, title, stage, priority, template, area, created_at,
              (SELECT recorded_at FROM events e WHERE e.project_id = p.id ORDER BY e.id DESC LIMIT 1) AS changed
       FROM projects p WHERE deleted_at IS NULL AND (:area IS NULL OR area = :area) ORDER BY rowid`,
    )
    .all({ area: area ?? null }) as Array<{
      id: string; title: string; stage: Stage; priority: Priority | null; template: TemplateId | null; area: string | null; created_at: string; changed: string | null;
    }>;
  const rowsOf = Map.groupBy(db.prepare(`SELECT ${ITEM_COLUMNS} FROM module_items`).all() as ItemRow[], (row) => row.project_id);
  const { byProject, unlinked } = summarizeSessions(db, now);

  return {
    unlinked,
    projects: projects.map((project) => {
      const rows = rowsOf.get(project.id) ?? [];
      const itemsOf = itemsByList(rows);
      const sessions = byProject.get(project.id) ?? noSessions();
      const lastActivityAt = later(project.created_at, sessions.last_activity_at)!;
      const firstActive = (module: 'status' | 'now_next', slot: string): string | null =>
        (itemsOf(module, slot) as ModuleItem<LineContent>[]).find((item) => item.state === 'active')?.content.text ?? null;
      return {
        line: {
          project_id: project.id,
          title: project.title,
          tier: (project.priority === 'P0' || project.priority === 'P1') && project.stage !== 'parked' ? 'focus' : 'later',
          priority: project.priority,
          stage: project.stage,
          template: project.template,
          area: project.area,
          health: healthOf(sessions.counts, lastActivityAt, now),
          position: positionOf(project.template, itemsOf, now),
          sentence: firstActive('status', 'sentence'),
          next_step: firstActive('now_next', 'next'),
          sessions: sessions.counts,
          updated_at: project.changed ?? project.created_at,
          last_activity_at: lastActivityAt,
        },
        isClosed: CLOSED.includes(project.stage),
        rows,
        waiting: sessions.waiting,
      };
    }),
  };
}

/** The home page: one line per open project, the sessions of no project, and how many projects are closed. Nothing is written. */
export function homeLines(db: DatabaseSync, now: Date, scope: { area?: string }): HomeLines {
  const { projects, unlinked } = survey(db, now, scope.area);
  return {
    lines: projects
      .filter((project) => !project.isClosed)
      .map((project) => project.line)
      .sort(
        (a, b) =>
          Number(a.tier === 'later') - Number(b.tier === 'later') ||
          priorityRank(a.priority) - priorityRank(b.priority) ||
          HEALTH_ORDER[a.health] - HEALTH_ORDER[b.health] ||
          compareText(b.last_activity_at, a.last_activity_at),
      ),
    no_project:
      scope.area === undefined
        ? { health: healthOf(unlinked.counts, unlinked.last_activity_at, now), sessions: unlinked.counts, last_activity_at: unlinked.last_activity_at }
        : null,
    closed: projects.filter((project) => project.isClosed).length,
  };
}

/** A briefing is read aloud: more than this many sentences is no longer brief. */
export const BRIEFING_LIMIT = 7;
/** A reader with no earlier visit is told about the positions that changed in the last day. */
const FIRST_VISIT_WINDOW_MS = 86_400_000;

const BRIEFING_KINDS = ['needs_you', 'position_changed', 'quiet'] as const;

export type BriefingItem = {
  kind: (typeof BRIEFING_KINDS)[number];
  /** `null` for sessions linked to no project. */
  project_id: string | null;
  /** One sentence, written to be spoken. */
  sentence: string;
  /** What orders items of one kind: waiting since, position changed at, quiet since. */
  at: string;
};

export type Briefing = {
  /** The few things most worth knowing now, most important first. */
  items: BriefingItem[];
  /** How many more there were past `BRIEFING_LIMIT`. */
  omitted: number;
  /** The newest event this briefing covers: marking the reader's visit through it makes the next one start after it. */
  through_event_id: number;
};

const WAITING_STATE: Record<WaitingBucket, string> = { needs_input: '在等你输入', failed: '失败了', review: '跑完了还没看' };
const WAITING_COUNT: Array<[WaitingBucket, string]> = [['needs_input', '等输入'], ['failed', '失败'], ['review', '待查看']];

/** `owner` is the project's title; `null` for sessions of no project. */
function waitingSentence(owner: string | null, waiting: SessionSummary['waiting'], now: Date): string {
  const longest = elapsed(now.getTime() - Date.parse(waiting[0].since));
  if (waiting.length === 1) {
    return `${owner === null ? '没有归入项目的会话' : `「${owner}」的会话`}「${waiting[0].title}」${WAITING_STATE[waiting[0].bucket]}，已经 ${longest}`;
  }
  const counts = WAITING_COUNT.flatMap(([bucket, label]) => {
    const count = waiting.filter((session) => session.bucket === bucket).length;
    return count === 0 ? [] : [`${count} 个${label}`];
  });
  const subject = owner === null ? `没有归入项目的会话里有 ${waiting.length} 个` : `「${owner}」有 ${waiting.length} 个会话`;
  return `${subject}在等你：${counts.join('、')}，最久的等了 ${longest}`;
}

/** The project's item rows as they were before `events` (newest first), by writing each event's `before` back. */
function rowsBefore(rows: ItemRow[], events: Array<{ before: string }>): ItemRow[] {
  const byId = new Map(rows.map((row) => [row.id, { ...row }]));
  for (const event of events) {
    for (const [key, was] of Object.entries(JSON.parse(event.before) as Record<string, Partial<ItemRow> | null>)) {
      const { table, id } = parseEntityKey(key);
      if (table !== 'module_items') continue;
      if (was === null) byId.delete(id);
      else Object.assign(byId.get(id)!, was);
    }
  }
  return [...byId.values()];
}

/**
 * The few things most worth knowing now, one sentence each. The ranking, in order:
 * 1. by kind: sessions that need the user (one item per project), then positions that changed since the reader's last
 *    visit, then Focus projects gone quiet. Only the first kind holds work up until the user acts; the second is news;
 *    the third is the absence of news.
 * 2. within a kind, by the project's priority, P0 first; no priority and "no project" last.
 * 3. then the longest wait, the most recent change, the longest silence.
 * The first `BRIEFING_LIMIT` are returned. Closed projects appear only when a session of theirs needs the user.
 * `reader` names whose last visit counts (see `markOverviewRead`); nothing is written here.
 */
export function briefing(db: DatabaseSync, now: Date, scope: { area?: string; reader?: string }): Briefing {
  const { projects, unlinked } = survey(db, now, scope.area);
  const ranked: Array<BriefingItem & { priority: Priority | null }> = [];

  for (const { line, waiting } of projects) {
    if (waiting.length === 0) continue;
    ranked.push({ kind: 'needs_you', project_id: line.project_id, priority: line.priority, sentence: waitingSentence(line.title, waiting, now), at: waiting[0].since });
  }
  if (scope.area === undefined && unlinked.waiting.length > 0) {
    ranked.push({ kind: 'needs_you', project_id: null, priority: null, sentence: waitingSentence(null, unlinked.waiting, now), at: unlinked.waiting[0].since });
  }

  const visit = db.prepare('SELECT last_event_id FROM reader_cursors WHERE reader = ?').get(scope.reader ?? 'local') as { last_event_id: number } | undefined;
  const windowStart = new Date(now.getTime() - FIRST_VISIT_WINDOW_MS).toISOString();
  const since = new Map<string, Array<{ recorded_at: string; before: string }>>();
  // Events are recorded in id order, so the walk back from the newest can stop at the first one outside the window.
  const newestFirst = db.prepare('SELECT project_id, recorded_at, before FROM events WHERE id > ? ORDER BY id DESC').iterate(visit?.last_event_id ?? 0);
  for (const event of newestFirst as Iterable<{ project_id: string | null; recorded_at: string; before: string }>) {
    if (!visit && event.recorded_at < windowStart) break;
    if (event.project_id === null || !event.before.includes('"module_items:')) continue;
    const events = since.get(event.project_id);
    if (events) events.push(event);
    else since.set(event.project_id, [event]);
  }
  for (const { line, isClosed, rows } of projects) {
    const events = since.get(line.project_id);
    if (isClosed || line.position === null || events === undefined) continue;
    // Both positions are taken at the same `now`, so a part that only counts time ("9 天") is not a change.
    const was = positionOf(line.template, itemsByList(rowsBefore(rows, events)), now);
    if (was === line.position) continue;
    const sentence = was === null ? `「${line.title}」现在是：${line.position}` : `「${line.title}」从“${was}”变成了“${line.position}”`;
    ranked.push({ kind: 'position_changed', project_id: line.project_id, priority: line.priority, sentence, at: events[0].recorded_at });
  }

  for (const { line, isClosed } of projects) {
    if (isClosed || line.tier !== 'focus' || line.health !== 'quiet') continue;
    const silence = elapsed(now.getTime() - Date.parse(line.last_activity_at));
    ranked.push({ kind: 'quiet', project_id: line.project_id, priority: line.priority, sentence: `「${line.title}」已经 ${silence}没有动静`, at: line.last_activity_at });
  }

  ranked.sort(
    (a, b) =>
      BRIEFING_KINDS.indexOf(a.kind) - BRIEFING_KINDS.indexOf(b.kind) ||
      priorityRank(a.priority) - priorityRank(b.priority) ||
      (a.kind === 'position_changed' ? compareText(b.at, a.at) : compareText(a.at, b.at)),
  );
  const { newest } = db.prepare('SELECT coalesce(max(id), 0) AS newest FROM events').get() as { newest: number };
  return {
    items: ranked.slice(0, BRIEFING_LIMIT).map(({ kind, project_id, sentence, at }) => ({ kind, project_id, sentence, at })),
    omitted: Math.max(0, ranked.length - BRIEFING_LIMIT),
    through_event_id: newest,
  };
}
