import type { DatabaseSync } from 'node:sqlite';

// Monotonic append-only context event log & per-DB in-process pub/sub bus.
// Every raw/abstracted context change across the three sources appends one `context_events` row whose autoincrement
// `seq` serves as the single unified incremental cursor (`c:<seq>`) for `ctx_overview`, `ctx_search`, and SSE streams.

export const CONTEXT_EVENT_KINDS = [
  'context.turn.completed',
  'context.chapter.updated',
  'context.repo.committed',
  'context.file.changed',
  'context.agent.attention',
] as const;

export type ContextEventKind = (typeof CONTEXT_EVENT_KINDS)[number];

export class ContextCursorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ContextCursorError';
  }
}

export type ContextEventRecord = {
  seq: number;
  cursor: string;
  kind: ContextEventKind;
  scope_repo: string | null;
  scope_session: string | null;
  uri: string;
  payload: Record<string, unknown>;
  ts: string;
};

export type AppendContextEventInput = {
  kind: ContextEventKind;
  uri: string;
  scopeRepo?: string | null;
  scopeSession?: string | null;
  payload?: Record<string, unknown>;
  ts?: string;
};

export type ListContextEventsOptions = {
  sinceCursor?: string | number | null;
  scopeRepo?: string | null;
  scopeSession?: string | null;
  kinds?: readonly ContextEventKind[];
  limit?: number;
};

export type ContextEventListener = (event: ContextEventRecord) => void;

const CURSOR_PREFIX = 'c:';
const DEFAULT_EVENTS_LIMIT = 100;
const MAX_EVENTS_LIMIT = 500;

export function isContextEventKind(value: string): value is ContextEventKind {
  return (CONTEXT_EVENT_KINDS as readonly string[]).includes(value);
}

/** Formats a non-negative monotonic event sequence number into canonical cursor form `c:<seq>`. */
export function formatContextCursor(seq: number): string {
  if (!Number.isSafeInteger(seq) || seq < 0) {
    throw new ContextCursorError(`Invalid cursor sequence: ${seq}`);
  }
  return `${CURSOR_PREFIX}${seq}`;
}

/**
 * Parses a cursor (`"c:<seq>"`, numeric string `"<seq>"`, or non-negative integer) into its numeric `seq`.
 * Empty/null/undefined returns `0` (beginning of log).
 */
export function parseContextCursor(cursor: string | number | null | undefined): number {
  if (cursor === null || cursor === undefined) return 0;
  if (typeof cursor === 'number') {
    if (!Number.isSafeInteger(cursor) || cursor < 0) {
      throw new ContextCursorError(`Invalid numeric cursor: ${cursor}`);
    }
    return cursor;
  }
  const trimmed = cursor.trim();
  if (trimmed === '') return 0;
  const raw = trimmed.startsWith(CURSOR_PREFIX) ? trimmed.slice(CURSOR_PREFIX.length) : trimmed;
  if (!/^(?:0|[1-9]\d*)$/.test(raw)) {
    throw new ContextCursorError(`Malformed context cursor: ${JSON.stringify(cursor)}`);
  }
  const seq = Number(raw);
  if (!Number.isSafeInteger(seq) || seq < 0) {
    throw new ContextCursorError(`Context cursor out of range: ${JSON.stringify(cursor)}`);
  }
  return seq;
}

class ContextEventBus {
  private readonly listeners = new Set<ContextEventListener>();

  subscribe(listener: ContextEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(event: ContextEventRecord): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber errors so one bad stream never breaks event delivery for others.
      }
    }
  }

  get size(): number {
    return this.listeners.size;
  }
}

const buses = new WeakMap<DatabaseSync, ContextEventBus>();

function busFor(db: DatabaseSync): ContextEventBus {
  let bus = buses.get(db);
  if (!bus) {
    bus = new ContextEventBus();
    buses.set(db, bus);
  }
  return bus;
}

/** Subscribes to newly committed `context_events` on `db`. Returns an unsubscribe callback. */
export function subscribeContextEvents(db: DatabaseSync, listener: ContextEventListener): () => void {
  return busFor(db).subscribe(listener);
}

/** Returns the current maximum sequence number in `context_events` (`0` when empty). */
export function latestContextSeq(db: DatabaseSync): number {
  const row = db.prepare('SELECT coalesce(max(seq), 0) AS seq FROM context_events').get() as { seq: number } | undefined;
  return Number(row?.seq ?? 0);
}

/** Returns the current canonical cursor (`c:<latest_seq>`). */
export function latestContextCursor(db: DatabaseSync): string {
  return formatContextCursor(latestContextSeq(db));
}

function rowToRecord(row: {
  seq: number;
  kind: string;
  scope_repo: string | null;
  scope_session: string | null;
  uri: string;
  payload_json: string;
  ts: string;
}): ContextEventRecord {
  let payload: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row.payload_json);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      payload = parsed as Record<string, unknown>;
    }
  } catch {
    payload = {};
  }
  return {
    seq: Number(row.seq),
    cursor: formatContextCursor(Number(row.seq)),
    kind: row.kind as ContextEventKind,
    scope_repo: row.scope_repo,
    scope_session: row.scope_session,
    uri: row.uri,
    payload,
    ts: row.ts,
  };
}

/**
 * Persists a single pure context change event into `context_events` and dispatches it to active subscribers.
 * When invoked inside a SQLite transaction, subscriber delivery is deferred to a microtask and verified against the
 * committed database so rolled-back transactions never leak phantom events.
 */
export function appendContextEvent(db: DatabaseSync, input: AppendContextEventInput): ContextEventRecord {
  const ts = input.ts ?? new Date().toISOString();
  const payload = input.payload ?? {};
  const scopeRepo = input.scopeRepo ?? null;
  const scopeSession = input.scopeSession ?? null;
  const payloadJson = JSON.stringify(payload);
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO context_events (kind, scope_repo, scope_session, uri, payload_json, ts)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(input.kind, scopeRepo, scopeSession, input.uri, payloadJson, ts);

  const seq = Number(lastInsertRowid);
  const record: ContextEventRecord = {
    seq,
    cursor: formatContextCursor(seq),
    kind: input.kind,
    scope_repo: scopeRepo,
    scope_session: scopeSession,
    uri: input.uri,
    payload,
    ts,
  };

  const bus = buses.get(db);
  if (bus && bus.size > 0) {
    if (db.isTransaction) {
      queueMicrotask(() => {
        try {
          // Verify exact row identity (not just `seq`) because a rolled-back transaction also rolls back
          // `sqlite_sequence`, allowing a subsequent committed transaction to reuse the same `seq`.
          const exists = db
            .prepare('SELECT 1 FROM context_events WHERE seq = ? AND kind = ? AND uri = ? AND payload_json = ? AND ts = ?')
            .get(seq, input.kind, input.uri, payloadJson, ts);
          if (exists) bus.emit(record);
        } catch {
          // Database closed before microtask flushed.
        }
      });
    } else {
      bus.emit(record);
    }
  }

  return record;
}

/** Queries `context_events` strictly after `sinceCursor`, optionally filtered by repo/session/kinds, with bounded pagination. */
export function listContextEvents(
  db: DatabaseSync,
  options: ListContextEventsOptions = {},
): { events: ContextEventRecord[]; next_cursor: string; has_more: boolean } {
  const sinceSeq = parseContextCursor(options.sinceCursor);
  const limit = Math.max(1, Math.min(MAX_EVENTS_LIMIT, options.limit ?? DEFAULT_EVENTS_LIMIT));

  const clauses: string[] = ['seq > ?'];
  const params: Array<string | number> = [sinceSeq];

  if (options.scopeRepo) {
    clauses.push('scope_repo = ?');
    params.push(options.scopeRepo);
  }
  if (options.scopeSession) {
    clauses.push('scope_session = ?');
    params.push(options.scopeSession);
  }
  if (options.kinds && options.kinds.length > 0) {
    const placeholders = options.kinds.map(() => '?').join(', ');
    clauses.push(`kind IN (${placeholders})`);
    params.push(...options.kinds);
  }

  const rows = db
    .prepare(
      `SELECT seq, kind, scope_repo, scope_session, uri, payload_json, ts
       FROM context_events
       WHERE ${clauses.join(' AND ')}
       ORDER BY seq ASC
       LIMIT ?`,
    )
    .all(...params, limit + 1) as Array<{
      seq: number;
      kind: string;
      scope_repo: string | null;
      scope_session: string | null;
      uri: string;
      payload_json: string;
      ts: string;
    }>;

  const hasMore = rows.length > limit;
  const page = (hasMore ? rows.slice(0, limit) : rows).map(rowToRecord);
  const lastSeq = page.length > 0 ? page[page.length - 1]!.seq : Math.max(sinceSeq, latestContextSeq(db));

  return {
    events: page,
    next_cursor: formatContextCursor(lastSeq),
    has_more: hasMore,
  };
}
