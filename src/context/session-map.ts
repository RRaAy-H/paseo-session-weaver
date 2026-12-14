import type { DatabaseSync } from 'node:sqlite';

import type { SessionBucket } from '../server/session-bucket.ts';
import { getSession } from '../server/sessions-repo.ts';
import { readSession, resolveSession } from './read.ts';
import type { SessionContext } from './read.ts';

// Layer 1 of the memory: a session as a header plus chapters. Written by understand/chapters.ts; read here by the
// session panel and the MCP session tool. Every statement names the turns it rests on, so a reader goes one layer
// down (to a turn) from any line.

export type MomentKind = 'decision' | 'result' | 'failure' | 'pivot';
export const CHAPTER_RELATIONS = ['branch', 'follow_up', 'fix'] as const;
export type ChapterRelation = (typeof CHAPTER_RELATIONS)[number];

/** Normalizes a stored chapter relation, returning `null` when absent or invalid. */
export function parseChapterRelation(raw: string | null | undefined): ChapterRelation | null {
  if (!raw) return null;
  return (CHAPTER_RELATIONS as readonly string[]).includes(raw) ? (raw as ChapterRelation) : null;
}

/** How a statement is stored: its text and the numbers of the turns it rests on. */
export type StoredStatement = { text: string; turns: number[] };
export type StoredHeader = { goal: StoredStatement; state: StoredStatement; next: StoredStatement | null };
export type StoredMoment = { kind: MomentKind; text: string; turn: number };

/** A statement as it is read: `sources` are turn addresses (`s:<short>#<n>`), as many as it has. */
export type Sourced = { text: string; sources: string[] };

export type Chapter = {
  position: number;
  tag: string | null;
  /** Earlier chapter position (`1 <= parent_chapter < position`) this chapter branches from or follows up on, or null. */
  parent_chapter: number | null;
  /** Semantic causal link to `parent_chapter` (`branch`, `follow_up`, `fix`), always null when `parent_chapter` is null. */
  relation: ChapterRelation | null;
  title: string;
  asked: Sourced;
  outcome: Sourced;
  /** At most three: a decision, a result, a failure or a turn of direction (`pivot`), with the turn it happened in. */
  key_moments: Array<{ kind: MomentKind; text: string; turn: string }>;
  first_turn: string;
  last_turn: string;
  started_at: string | null;
  ended_at: string | null;
  /** A closed chapter is frozen. Only the last chapter can be open, and only while the session has not ended. */
  closed: boolean;
};

export type SessionMap = {
  /** The session's address, `s:<short>`. */
  session: string;
  title: string;
  bucket: SessionBucket;
  bucket_reason: string | null;
  bucket_since: string | null;
  /** Null until the first chapters were written. */
  header: { goal: Sourced; state: Sourced; next: Sourced | null } | null;
  chapters: Chapter[];
  /** The header and chapters cover turns up to this one; of the session's `turns`, `turns_behind` came after it. */
  as_of_turn: number;
  turns: number;
  turns_behind: number;
};

type ChapterRow = {
  position: number;
  tag: string | null;
  parent_chapter: number | null;
  relation: string | null;
  title: string;
  asked: string;
  outcome: string;
  key_moments: string;
  turn_start: number;
  turn_end: number;
  closed: number;
  started_at: string | null;
  ended_at: string | null;
};

/** The map of one session, by its key. A session nothing was written for yet has no header and no chapters. */
export function getSessionMap(db: DatabaseSync, now: Date, sessionKey: string): SessionMap {
  const session = getSession(db, sessionKey, now)!;
  const address = 's:' + session.short_id;
  const sourced = (statement: StoredStatement): Sourced => ({ text: statement.text, sources: statement.turns.map((n) => `${address}#${n}`) });
  const map = db.prepare('SELECT header, as_of_turn FROM session_maps WHERE session_key=?').get(session.key) as
    | { header: string | null; as_of_turn: number }
    | undefined;
  const header = map?.header ? (JSON.parse(map.header) as StoredHeader) : null;
  const asOfTurn = map?.as_of_turn ?? 0;
  // Turn numbers can have gaps, so how far the map lags is counted, not subtracted.
  const counts = db.prepare('SELECT count(*) AS turns, coalesce(sum(n>?), 0) AS behind FROM turns WHERE session_key=?').get(asOfTurn, session.key)!;
  const chapters = db
    .prepare(
      `SELECT c.position, c.tag, c.parent_chapter, c.relation, c.title, c.asked, c.outcome, c.key_moments, c.turn_start, c.turn_end, c.closed,
         (SELECT ts_start FROM turns WHERE session_key=c.session_key AND n=c.turn_start) AS started_at,
         (SELECT ts_end FROM turns WHERE session_key=c.session_key AND n=c.turn_end) AS ended_at
       FROM session_chapters c WHERE c.session_key=? ORDER BY c.position`,
    )
    .all(session.key) as ChapterRow[];
  return {
    session: address,
    title: session.title,
    bucket: session.bucket,
    bucket_reason: session.bucket_reason,
    bucket_since: session.bucket_since,
    header: header && { goal: sourced(header.goal), state: sourced(header.state), next: header.next && sourced(header.next) },
    chapters: chapters.map((row) => {
      const parentChapter = typeof row.parent_chapter === 'number' && row.parent_chapter >= 1 && row.parent_chapter < row.position
        ? row.parent_chapter
        : null;
      const relation = parentChapter !== null ? (parseChapterRelation(row.relation) ?? 'follow_up') : null;
      return {
        position: row.position,
        tag: row.tag,
        parent_chapter: parentChapter,
        relation,
        title: row.title,
        asked: sourced(JSON.parse(row.asked) as StoredStatement),
        outcome: sourced(JSON.parse(row.outcome) as StoredStatement),
        key_moments: (JSON.parse(row.key_moments) as StoredMoment[]).map((moment) => ({ kind: moment.kind, text: moment.text, turn: `${address}#${moment.turn}` })),
        first_turn: `${address}#${row.turn_start}`,
        last_turn: `${address}#${row.turn_end}`,
        started_at: row.started_at,
        ended_at: row.ended_at,
        closed: row.closed === 1 || session.lifecycle !== 'live',
      };
    }),
    as_of_turn: asOfTurn,
    turns: Number(counts.turns),
    turns_behind: Number(counts.behind),
  };
}

/** Most turns a chapter's outline lists: a longer chapter shows its last ones. */
export const CHAPTER_OUTLINE_TURNS = 100;

export type ChapterRecord = {
  /** The session's address, `s:<short>`. */
  session: string;
  session_title: string;
  chapter: Chapter;
  /** The outline of the chapter's turns, oldest first, as the session page lists them. */
  turns: SessionContext['turns'];
  /** Turns of the chapter before the listed ones. */
  earlier: number;
};

/**
 * One chapter with the outline of its turns, which is what a chapter address opens: the layer below a chapter is its
 * turns. `null` when the session has no such chapter; an unknown session throws as every address read does.
 * `background` hides refused text the way `readSession` does.
 */
export function readChapter(db: DatabaseSync, now: Date, shortId: string, position: number, background = false): ChapterRecord | null {
  const { key } = resolveSession(db, shortId);
  const map = getSessionMap(db, now, key);
  const chapter = map.chapters.find((candidate) => candidate.position === position);
  if (!chapter) return null;
  const first = Number(chapter.first_turn.split('#')[1]);
  const last = Number(chapter.last_turn.split('#')[1]);
  const turns = readSession(db, now, shortId, { before: last + 1, limit: CHAPTER_OUTLINE_TURNS }, background).turns.filter((turn) => turn.n >= first);
  const { total } = db.prepare('SELECT count(*) AS total FROM turns WHERE session_key=? AND n BETWEEN ? AND ?').get(key, first, last) as { total: number };
  return { session: map.session, session_title: map.title, chapter, turns, earlier: total - turns.length };
}
