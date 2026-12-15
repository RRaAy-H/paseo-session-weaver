import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

import { mergeTarget } from '../server/sessions-repo.ts';
import { assignShortIds, paseoPendingKey, shortIdSource } from '../shared/session-key.ts';
import { appendContextEvent, type ContextEventRecord } from './events.ts';
import { deleteContextSearchDocsByPrefix, upsertContextSearchDoc } from './search-index.ts';
import { sessionUri } from './uri.ts';

// Thin bridge synchronizing Session Layer writes (turns committed by Paseo ingest, chapters woven/regrouped by
// `chapters.ts`) into Layer 1's pure `context_events` log and `context_search_index`.

function resolveSessionShortId(db: DatabaseSync, sessionKey: string): string {
  const keys = (db.prepare('SELECT key FROM sessions').all() as Array<{ key: string }>).map((r) => r.key);
  if (!keys.includes(sessionKey)) keys.push(sessionKey);
  const shortIds = assignShortIds(keys);
  return shortIds.get(sessionKey) ?? shortIdSource(sessionKey).slice(0, 8);
}

function canonicalPath(pathStr: string): string {
  try {
    return realpathSync(pathStr);
  } catch {
    return resolve(pathStr);
  }
}

/** Finds the registered `context_repos.repo_id` matching a session's primary `cwd` (exact or subdirectory match). */
export function resolveSessionRepoId(db: DatabaseSync, sessionKey: string): { repoId: string | null; host: string | null } {
  const session = db
    .prepare(
      `SELECT s.machine,
              (SELECT o.cwd FROM session_sources o
               WHERE o.session_key = s.key AND o.cwd IS NOT NULL AND o.cwd <> ''
               ORDER BY (o.source_id = s.content_owner) DESC, o.last_seen DESC LIMIT 1) AS cwd
       FROM sessions s WHERE s.key = ?`,
    )
    .get(sessionKey) as { machine: string | null; cwd: string | null } | undefined;

  if (!session) return { repoId: null, host: null };
  if (!session.cwd) return { repoId: null, host: session.machine };

  const normalizedCwd = canonicalPath(session.cwd);
  const repos = db
    .prepare('SELECT repo_id, root_path FROM context_repos ORDER BY length(root_path) DESC')
    .all() as Array<{ repo_id: string; root_path: string }>;

  for (const repo of repos) {
    const root = canonicalPath(repo.root_path);
    if (normalizedCwd === root || normalizedCwd.startsWith(`${root}/`)) {
      return { repoId: repo.repo_id, host: session.machine };
    }
  }
  return { repoId: null, host: session.machine };
}

/**
 * Indexes newly touched turns of `sessionKey` into `context_search_index` and emits `context.turn.completed` events
 * for live turns that received an assistant reply (skipping pure backfill bursts).
 */
export function syncSessionTurnsContext(
  db: DatabaseSync,
  sessionKey: string,
  options: {
    insertedEventIds: readonly number[];
    liveAssistantEventIds?: readonly number[];
    nowIso: string;
  },
): void {
  if (options.insertedEventIds.length === 0) return;

  const touchedTurns = db
    .prepare(
      `SELECT DISTINCT i.n, t.ts_start, t.ts_end, t.tool_calls, t.tool_failures
       FROM turn_items i
       JOIN turns t ON t.session_key = i.session_key AND t.n = i.n
       WHERE i.session_key = ?
         AND (i.first_event IN (SELECT value FROM json_each(?)) OR i.latest_event IN (SELECT value FROM json_each(?)))
       ORDER BY i.n ASC`,
    )
    .all(sessionKey, JSON.stringify(options.insertedEventIds), JSON.stringify(options.insertedEventIds)) as Array<{
      n: number;
      ts_start: string | null;
      ts_end: string | null;
      tool_calls: number;
      tool_failures: number;
    }>;

  if (touchedTurns.length === 0) return;

  const completedTurns = new Set<number>();
  if (options.liveAssistantEventIds && options.liveAssistantEventIds.length > 0) {
    const rows = db
      .prepare(
        `SELECT DISTINCT n FROM turn_items
         WHERE session_key = ?
           AND (first_event IN (SELECT value FROM json_each(?)) OR latest_event IN (SELECT value FROM json_each(?)))`,
      )
      .all(
        sessionKey,
        JSON.stringify(options.liveAssistantEventIds),
        JSON.stringify(options.liveAssistantEventIds),
      ) as Array<{ n: number }>;
    for (const row of rows) completedTurns.add(Number(row.n));
  }

  const shortId = resolveSessionShortId(db, sessionKey);
  const sUri = sessionUri(shortId);
  const { repoId, host } = resolveSessionRepoId(db, sessionKey);

  const loadTurnMessages = db.prepare(
    `SELECT e.kind, e.text
     FROM turn_items i
     JOIN source_events e ON e.id = i.latest_event
     WHERE i.session_key = ? AND i.n = ? AND e.kind IN ('user', 'assistant') AND e.text <> ''
     ORDER BY i.first_event ASC`,
  );

  for (const turn of touchedTurns) {
    const turnUri = sessionUri(shortId, { turn: turn.n });
    const ts = turn.ts_end ?? turn.ts_start ?? options.nowIso;
    let seq = 0;

    if (completedTurns.has(turn.n)) {
      const ev = appendContextEvent(db, {
        kind: 'context.turn.completed',
        uri: turnUri,
        scopeRepo: repoId,
        scopeSession: sUri,
        ts: options.nowIso,
        payload: {
          session_uri: sUri,
          turn: turn.n,
          host,
          repo_id: repoId,
          tool_calls: Number(turn.tool_calls),
          tool_failures: Number(turn.tool_failures),
          outcome: 'completed',
        },
      });
      seq = ev.seq;
    }

    const msgs = loadTurnMessages.all(sessionKey, turn.n) as Array<{ kind: string; text: string }>;
    if (msgs.length === 0) continue;
    const firstUser = msgs.find((m) => m.kind === 'user')?.text ?? msgs[0]!.text;
    const title = firstUser.replace(/\s+/g, ' ').trim().slice(0, 120) || `Turn ${turn.n}`;
    const body = msgs.map((m) => `${m.kind}: ${m.text}`).join('\n');

    upsertContextSearchDoc(db, {
      docKey: `turn:${sessionKey}:${turn.n}`,
      uri: turnUri,
      kind: 'turn',
      scopeRepo: repoId,
      scopeSession: sUri,
      seq,
      ts,
      title,
      body,
    });
  }
}

/**
 * Syncs a session's L2 map header and L1 chapters into `context_search_index` and appends `context.chapter.updated`
 * events for the written chapter positions.
 */
export function syncSessionChaptersContext(
  db: DatabaseSync,
  sessionKey: string,
  options: {
    updatedPositions: readonly number[];
    asOfTurn: number;
    nowIso: string;
    regrouped?: boolean;
  },
): void {
  const shortId = resolveSessionShortId(db, sessionKey);
  const sUri = sessionUri(shortId);
  const { repoId } = resolveSessionRepoId(db, sessionKey);

  const mapRow = db
    .prepare(
      `SELECT m.title AS map_title, m.header, m.updated_at, s.title AS session_title
       FROM session_maps m
       LEFT JOIN sessions s ON s.key = m.session_key
       WHERE m.session_key = ?`,
    )
    .get(sessionKey) as
    | { map_title: string | null; header: string | null; updated_at: string; session_title: string | null }
    | undefined;

  const chapterRows = db
    .prepare(
      `SELECT position, tag, title, asked, outcome, key_moments, turn_start, turn_end, updated_at
       FROM session_chapters
       WHERE session_key = ?
       ORDER BY position ASC`,
    )
    .all(sessionKey) as Array<{
      position: number;
      tag: string | null;
      title: string;
      asked: string;
      outcome: string;
      key_moments: string;
      turn_start: number;
      turn_end: number;
      updated_at: string;
    }>;

  const updatedSet = new Set(options.updatedPositions);

  // On regroup, chapter positions may shrink; clear prior chapter docs for this session first.
  if (options.regrouped) {
    deleteContextSearchDocsByPrefix(db, `chapter:${sessionKey}:`);
  }

  let latestSeq = 0;
  for (const ch of chapterRows) {
    const chUri = sessionUri(shortId, { chapter: ch.position });
    let seq = 0;
    if (updatedSet.has(ch.position)) {
      const ev = appendContextEvent(db, {
        kind: 'context.chapter.updated',
        uri: chUri,
        scopeRepo: repoId,
        scopeSession: sUri,
        ts: options.nowIso,
        payload: {
          session_uri: sUri,
          chapter_pos: ch.position,
          tag: ch.tag,
          title: ch.title,
          turn_start: ch.turn_start,
          turn_end: ch.turn_end,
          as_of_turn: options.asOfTurn,
          ...(options.regrouped ? { regrouped: true } : {}),
        },
      });
      seq = ev.seq;
      latestSeq = ev.seq;
    }

    let askedText = '';
    let outcomeText = '';
    let momentsText = '';
    try {
      askedText = (JSON.parse(ch.asked) as { text?: string }).text ?? '';
    } catch {
      askedText = ch.asked;
    }
    try {
      outcomeText = (JSON.parse(ch.outcome) as { text?: string }).text ?? '';
    } catch {
      outcomeText = ch.outcome;
    }
    try {
      const moments = JSON.parse(ch.key_moments) as Array<{ kind?: string; text?: string }>;
      momentsText = moments.map((m) => `${m.kind ?? ''}: ${m.text ?? ''}`).join('\n');
    } catch {
      momentsText = '';
    }

    const displayTitle = ch.tag ? `[${ch.tag}] ${ch.title}` : ch.title;
    upsertContextSearchDoc(db, {
      docKey: `chapter:${sessionKey}:${ch.position}`,
      uri: chUri,
      kind: 'chapter',
      scopeRepo: repoId,
      scopeSession: sUri,
      seq,
      ts: ch.updated_at,
      title: displayTitle,
      body: [displayTitle, askedText, outcomeText, momentsText].filter(Boolean).join('\n'),
    });
  }

  if (mapRow) {
    let headerBody = '';
    if (mapRow.header) {
      try {
        const parsed = JSON.parse(mapRow.header) as {
          goal?: { text?: string };
          state?: { text?: string };
          next?: { text?: string } | null;
        };
        headerBody = [parsed.goal?.text, parsed.state?.text, parsed.next?.text].filter(Boolean).join('\n');
      } catch {
        headerBody = mapRow.header;
      }
    }
    const title = mapRow.map_title || mapRow.session_title || shortId;
    upsertContextSearchDoc(db, {
      docKey: `session:${sessionKey}`,
      uri: sUri,
      kind: 'session',
      scopeRepo: repoId,
      scopeSession: sUri,
      seq: latestSeq,
      ts: mapRow.updated_at,
      title,
      body: [title, headerBody].filter(Boolean).join('\n'),
    });
  }
}

export type AgentHookContextEventInput = {
  kind: 'context.turn.completed' | 'context.agent.attention';
  serverId: string;
  machine: string;
  agentId: string;
  cwd?: string | null;
  turnId?: string | null;
  outcome?: string;
  state?: 'pending' | 'resolved';
  requestKind?: string | null;
  ts: string;
};

function matchRepoByCwd(db: DatabaseSync, cwd: string | null | undefined): string | null {
  if (!cwd) return null;
  const normalizedCwd = canonicalPath(cwd);
  const repos = db
    .prepare('SELECT repo_id, root_path FROM context_repos ORDER BY length(root_path) DESC')
    .all() as Array<{ repo_id: string; root_path: string }>;
  for (const repo of repos) {
    const root = canonicalPath(repo.root_path);
    if (normalizedCwd === root || normalizedCwd.startsWith(`${root}/`)) {
      return repo.repo_id;
    }
  }
  return null;
}

/**
 * Records an immediate Paseo lifecycle hook event (`agent.turn.after`, `agent.permission.before`,
 * `agent.permission.after`) into `context_events`, resolving its session URI and repo scope even before
 * the collector's next snapshot/batch finishes.
 */
export function recordAgentHookContextEvent(
  db: DatabaseSync,
  input: AgentHookContextEventInput,
): ContextEventRecord {
  const obs = db
    .prepare(
      `SELECT o.session_key, o.cwd
       FROM session_sources o
       JOIN ingest_sources s USING(source_id)
       WHERE s.kind = 'paseo' AND s.server_id = ? AND o.external_id = ?
       ORDER BY o.last_seen DESC LIMIT 1`,
    )
    .get(input.serverId, input.agentId) as { session_key: string; cwd: string | null } | undefined;

  const sessionKey = obs ? mergeTarget(db, obs.session_key) : paseoPendingKey(input.serverId, input.agentId);
  const shortId = resolveSessionShortId(db, sessionKey);
  const sUri = sessionUri(shortId);
  const repoId = (obs ? resolveSessionRepoId(db, sessionKey).repoId : null) ?? matchRepoByCwd(db, input.cwd ?? obs?.cwd);

  if (input.kind === 'context.turn.completed') {
    let turnNum: number | null = null;
    if (obs) {
      const turnRow = input.turnId
        ? (db
            .prepare('SELECT n FROM turns WHERE session_key = ? AND turn_id = ? ORDER BY n DESC LIMIT 1')
            .get(sessionKey, input.turnId) as { n: number } | undefined)
        : undefined;
      const latestTurn = turnRow
        ?? (db.prepare('SELECT n FROM turns WHERE session_key = ? ORDER BY n DESC LIMIT 1').get(sessionKey) as { n: number } | undefined);
      if (latestTurn) turnNum = Number(latestTurn.n);
    }

    const uri = turnNum !== null ? sessionUri(shortId, { turn: turnNum }) : sUri;
    return appendContextEvent(db, {
      kind: 'context.turn.completed',
      uri,
      scopeRepo: repoId,
      scopeSession: sUri,
      ts: input.ts,
      payload: {
        session_uri: sUri,
        host: input.machine,
        server_id: input.serverId,
        agent_id: input.agentId,
        repo_id: repoId,
        ...(turnNum !== null ? { turn: turnNum } : {}),
        ...(input.turnId ? { turn_id: input.turnId } : {}),
        outcome: input.outcome ?? 'completed',
        source: 'paseo_hook',
      },
    });
  }

  return appendContextEvent(db, {
    kind: 'context.agent.attention',
    uri: sUri,
    scopeRepo: repoId,
    scopeSession: sUri,
    ts: input.ts,
    payload: {
      session_uri: sUri,
      host: input.machine,
      server_id: input.serverId,
      agent_id: input.agentId,
      repo_id: repoId,
      state: input.state ?? 'pending',
      kind: input.requestKind ?? 'permission',
      source: 'paseo_hook',
    },
  });
}
