import type { DatabaseSync } from 'node:sqlite';

import type { PluginServerContext } from '@getpaseo/plugin/server';

import { ContextAddressError, parseAddress, parseChapterAddress } from '../../src/context/address.ts';
import { markOverviewRead, resolveSession } from '../../src/context/read.ts';
import { getSessionMap, readChapter } from '../../src/context/session-map.ts';
import { explicitItem, type Upstream } from '../../src/context/upstream.ts';
import { executeUserOperation } from '../../src/domain/execute.ts';
import { briefing, homeLines, USER_READER } from '../../src/domain/modules/home.ts';
import { readAreas, writeAreas } from '../../src/domain/modules/ops.ts';
import { getModuleItems, getProjectBoard, listBoardSessions } from '../../src/domain/modules/read.ts';
import { OpRejected, type DomainDeps } from '../../src/domain/types.ts';
import type { ChangeFeed } from '../../src/server/change-feed.ts';
import { assignShortIds } from '../../src/shared/session-key.ts';
import type { StreamMessage } from '../../src/shared/stream-protocol.ts';
import {
  baseAreas, baseAreasWrite, baseBriefing, baseChanges, baseHome, baseModule, baseOperate, baseProject, baseRecord, baseSeen, baseSessionMap, baseSessions,
} from '../shared/base.ts';

import { readBoardSource } from './board-source.ts';

type Available = { db: DatabaseSync; feed: ChangeFeed; sources: { upstream?: Upstream } };
type BaseOptions = {
  center(): Promise<Available | { reason: string }>;
  /** The center for a write; rejects while there is none. */
  writer(): Promise<{ db: DatabaseSync; deps: DomainDeps }>;
  now(): Date;
  whenReady(listen: () => void): () => void;
};
type Change = { home: boolean; projects: string[]; sessions: string[] };

/** The columns of a project an event of the base may hold: the three settings, and what the user's write of one carries along. */
const PROJECT_SETTINGS = ['template', 'area', 'priority', 'locks', 'user_touched'];

// The same lookup the board uses to open a session's agent in Paseo.
const agentObservation = `SELECT o.external_id AS agentId, s.server_id AS serverId FROM session_sources o
  JOIN ingest_sources s USING(source_id) JOIN sessions session ON session.key=o.session_key
  WHERE s.kind='paseo' AND s.server_id IS NOT NULL AND o.session_key=?
  ORDER BY (o.source_id=session.content_owner) DESC, o.last_seen DESC, o.external_id LIMIT 1`;

/** What a feed message means for the base's reads; `null` when it touches none of them (questions, scheduler status). */
function changeOf(db: DatabaseSync, message: StreamMessage, sessionKeys: string[]): Change | null {
  if (message.type === 'events') {
    const projects = new Set(message.events.flatMap((event) => event.project_id ?? []));
    if (message.more) {
      const unlisted = db.prepare('SELECT DISTINCT project_id FROM events WHERE id > ? AND project_id IS NOT NULL').all(message.events.at(-1)!.id);
      for (const event of unlisted) projects.add(String(event.project_id));
    }
    return { home: true, projects: [...projects], sessions: [] };
  }
  if (message.type !== 'sessions') return null;
  // A session's state counts on the pages of the projects it is linked to.
  const projects = db
    .prepare('SELECT DISTINCT project_id FROM contributions WHERE deleted_at IS NULL AND session_key IN (SELECT value FROM json_each(?))')
    .all(JSON.stringify(sessionKeys))
    .map((link) => String(link.project_id));
  const shortIds = assignShortIds(db.prepare('SELECT key FROM sessions').all().map((session) => String(session.key)));
  // A session that is gone has no address left to read.
  return { home: true, projects, sessions: sessionKeys.flatMap((key) => (shortIds.has(key) ? ['s:' + shortIds.get(key)] : [])) };
}

export function registerBase(server: Pick<PluginServerContext, 'handle'>, options: BaseOptions): void {
  async function read<V>(query: (center: Available, now: Date) => V | Promise<V>): Promise<{ value: V } | { reason: string }> {
    const center = await options.center();
    if ('reason' in center) return center;
    return { value: await query(center, options.now()) };
  }
  // The areas and the user's last visit are written with no event and no session change, so the feed never sees them.
  const homeListeners = new Set<() => void>();
  const homeChanged = (): void => {
    for (const notify of homeListeners) notify();
  };

  server.handle(baseHome, ({ area, language }) => read(({ db }, now) => homeLines(db, now, { area }, language)));
  server.handle(baseProject, ({ id, language }) => read(({ db }, now) => getProjectBoard(db, now, id, language)));
  server.handle(baseSessions, ({ project }) => read(({ db }, now) => {
    const agent = db.prepare(agentObservation);
    return listBoardSessions(db, now, project ?? null).map(({ key, ...session }) => ({
      ...session, agent: (agent.get(key) as { agentId: string; serverId: string } | undefined) ?? null,
    }));
  }));
  server.handle(baseModule, ({ project, module }) => read(({ db }) =>
    db.prepare('SELECT 1 FROM projects WHERE id=? AND deleted_at IS NULL').get(project) ? getModuleItems(db, project, module) : null));
  server.handle(baseSessionMap, ({ session }) => read(({ db }, now) => {
    const parsed = parseAddress(session);
    if (parsed.kind !== 'session') throw new ContextAddressError('Expected a session address');
    return getSessionMap(db, now, resolveSession(db, parsed.session).key);
  }));
  server.handle(baseBriefing, ({ area, language }) => read(({ db }, now) => briefing(db, now, { area, reader: USER_READER }, language)));
  server.handle(baseAreas, () => read(({ db }) => readAreas(db)));
  server.handle(baseRecord, ({ address, offset }) => read(async ({ db, sources }, now) => {
    const chapter = parseChapterAddress(address);
    const parsed = chapter === null && address.startsWith('s:') ? parseAddress(address) : null;
    if (parsed?.kind === 'session') throw new ContextAddressError('Expected a turn, turn item or chapter address');
    if (chapter === null && parsed === null && !/^(?:event|question|chunk|digest):/.test(address)) throw new ContextAddressError('Expected an evidence address');
    try {
      if (chapter) {
        const found = readChapter(db, now, chapter.session, chapter.chapter);
        return found && { kind: 'chapter' as const, address, ...found };
      }
      if (parsed?.kind === 'item') return { kind: 'item' as const, ...(await explicitItem(db, parsed.session, parsed.turn, parsed.item, offset ?? 0, sources.upstream)) };
    } catch (error) {
      // A citation outlives what it points at: its session or item may be gone, which is "nothing there", not a fault.
      if (error instanceof ContextAddressError) return null;
      throw error;
    }
    const source = readBoardSource(db, now, address);
    if (source === null) return null;
    if (source.kind === 'event' || source.kind === 'question') return { ...source, kind: source.kind, address };
    // The prefixes above leave only conversation evidence: a turn, a chunk or a digest.
    if (!('chunks' in source) || source.missing) return null;
    const located = { address, session: source.session && { short_id: source.session.short_id, title: source.session.title }, ts_start: source.ts_start, ts_end: source.ts_end };
    if (source.kind === 'turn') return { kind: 'turn' as const, ...located, refusal_note: source.refusal_note ?? null, items: source.turn!.items };
    return {
      kind: source.kind, ...located, cited_lines: 'cited_lines' in source && typeof source.cited_lines === 'string' ? source.cited_lines : null,
      digest: source.digest, chunks: source.chunks.map(({ id, kind, text, truncated }) => ({ id, kind, text, truncated })),
    };
  }));

  server.handle(baseOperate, async ({ op, args }) => {
    const { db, deps } = await options.writer();
    if (op === 'revert_event') {
      // Undo reaches as far as this surface writes; an event of the old ledger is undone where that is shown. An event
      // that does not exist is left to the operation to refuse.
      const event = db.prepare('SELECT after FROM events WHERE id = ?').get(args.event_id) as { after: string } | undefined;
      const changed = Object.entries(JSON.parse(event?.after ?? '{}') as Record<string, Record<string, unknown>>);
      const isOfBase = changed.every(([entity, columns]) =>
        entity.startsWith('module_items:') || (entity.startsWith('projects:') && Object.keys(columns).every((column) => PROJECT_SETTINGS.includes(column))));
      if (!isOfBase) {
        return { status: 'rejected' as const, code: 'not_allowed', message: `event ${args.event_id} changed more than module items and a project's template, area and priority` };
      }
    }
    return executeUserOperation(db, deps, op, args);
  });
  server.handle(baseAreasWrite, async ({ areas }) => {
    const { db, deps } = await options.writer();
    try {
      const saved = writeAreas(db, areas, deps.now());
      homeChanged();
      return { areas: saved };
    } catch (error) {
      if (error instanceof OpRejected) return { status: 'rejected' as const, code: error.code, message: error.message };
      throw error;
    }
  });
  server.handle(baseSeen, async ({ through }) => {
    const { db, deps } = await options.writer();
    // A cursor past the newest event would hide changes that have not happened yet.
    const { newest } = db.prepare('SELECT coalesce(max(id), 0) AS newest FROM events').get() as { newest: number };
    markOverviewRead(db, USER_READER, deps.now(), Math.min(through, newest));
    homeChanged();
    return { ok: true as const };
  });

  server.handle(baseChanges, (_, { push, signal }) => {
    let unsubscribe: (() => void) | undefined;
    const emit = (change: 'ready' | Change): void =>
      void push(change).catch((error) => { if (!signal.aborted) console.error('Base notification failed', error); });
    const notifyHome = (): void => emit({ home: true, projects: [], sessions: [] });
    async function connect(): Promise<void> {
      const center = await options.center();
      if (signal.aborted || unsubscribe) return;
      if (!('reason' in center)) {
        unsubscribe = center.feed.subscribeWithSessions((message, sessionKeys) => {
          const change = changeOf(center.db, message, sessionKeys);
          if (change) emit(change);
        });
      }
      emit('ready');
    }
    homeListeners.add(notifyHome);
    const untilReady = options.whenReady(() => void connect());
    signal.addEventListener('abort', () => { untilReady(); unsubscribe?.(); homeListeners.delete(notifyHome); }, { once: true });
    void connect();
  });
}
