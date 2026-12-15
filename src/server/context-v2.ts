import type { DatabaseSync } from 'node:sqlite';
import type { Context, Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';

import {
  ContextCursorError,
  isContextEventKind,
  latestContextCursor,
  listContextEvents,
  parseContextCursor,
  subscribeContextEvents,
  type ContextEventKind,
  type ContextEventRecord,
} from '../context/events.ts';
import { ContextIgnoreCache } from '../context/ignore.ts';
import { CONTEXT_SEARCH_KINDS, type ContextSearchKind } from '../context/search-index.ts';
import type { Upstream } from '../context/upstream.ts';
import { ContextUriError } from '../context/uri.ts';
import {
  ContextIgnoredError,
  ContextNotFoundError,
  ctxJump,
  ctxMap,
  ctxOverview,
  ctxResolve,
  ctxSearch,
  ctxSlice,
  type CtxJumpDispatcher,
} from '../context/v2-read.ts';
import type { ServerConfig } from './config.ts';
import { isContextReader, requireScope } from './keys.ts';

// Layer 1 REST & SSE Progressive Disclosure API (`/api/v2/context/*`).
// Authenticated with either `mcp` or `admin` Bearer Tokens so external project update pipelines and custom Dashboards
// can use least-privilege read-only MCP keys without requiring admin credentials.

const SSE_HEARTBEAT_MS = 25_000;
const SSE_REPLAY_BATCH = 200;

export type ContextV2MountOptions = {
  upstream?: Upstream;
  jumpDispatcher?: CtxJumpDispatcher;
  ignoreCache?: ContextIgnoreCache;
  sseHeartbeatMs?: number;
};

function parseOptionalInt(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.trunc(n) : undefined;
}

function parseOptionalBool(raw: string | undefined): boolean | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  return undefined;
}

function handleContextError(c: Context, err: unknown): Response {
  if (err instanceof ContextIgnoredError) {
    return c.json({ error: err.code, message: err.message, uri: err.uri }, 403);
  }
  if (err instanceof ContextNotFoundError) {
    return c.json({ error: err.code, message: err.message }, 404);
  }
  if (err instanceof ContextUriError || err instanceof ContextCursorError) {
    return c.json({ error: 'invalid', message: err.message }, 400);
  }
  throw err;
}

function matchesSseFilter(
  ev: ContextEventRecord,
  filter: {
    scopeRepo?: string;
    scopeSession?: string;
    kinds?: ReadonlySet<ContextEventKind>;
  },
): boolean {
  if (filter.scopeRepo && ev.scope_repo !== filter.scopeRepo) return false;
  if (filter.scopeSession && ev.scope_session !== filter.scopeSession) return false;
  if (filter.kinds && !filter.kinds.has(ev.kind)) return false;
  return true;
}

const JumpBody = z.object({ uri: z.string().min(1) });

export function mountContextV2(
  app: Hono,
  db: DatabaseSync,
  config: ServerConfig,
  clock: () => Date,
  options: ContextV2MountOptions = {},
): void {
  const ignoreCache = options.ignoreCache ?? new ContextIgnoreCache();
  const auth = requireScope(db, config, clock, isContextReader, 'missing or invalid context bearer token (mcp or admin required)');
  const heartbeatMs = options.sseHeartbeatMs ?? SSE_HEARTBEAT_MS;

  app.get('/api/v2/context/overview', auth, (c) => {
    try {
      const result = ctxOverview(db, {
        scope: {
          repo: c.req.query('repo') || undefined,
          host: c.req.query('host') || undefined,
          session: c.req.query('session') || undefined,
        },
        sinceCursor: c.req.query('since_cursor') || undefined,
        limit: parseOptionalInt(c.req.query('limit')),
        now: clock(),
      });
      return c.json(result);
    } catch (err) {
      return handleContextError(c, err);
    }
  });

  app.get('/api/v2/context/map', auth, (c) => {
    const ref = c.req.query('ref');
    if (!ref) return c.json({ error: 'invalid', message: 'query parameter "ref" is required' }, 400);
    const depthRaw = parseOptionalInt(c.req.query('depth'));
    const depth = depthRaw === 2 ? 2 : 1;
    try {
      const result = ctxMap(db, ref, {
        depth,
        limit: parseOptionalInt(c.req.query('limit')),
        now: clock(),
        ignoreCache,
      });
      return c.json(result);
    } catch (err) {
      return handleContextError(c, err);
    }
  });

  app.get('/api/v2/context/slice', auth, async (c) => {
    const uri = c.req.query('uri');
    if (!uri) return c.json({ error: 'invalid', message: 'query parameter "uri" is required' }, 400);
    try {
      const result = await ctxSlice(db, uri, {
        offset: parseOptionalInt(c.req.query('offset')),
        maxBytes: parseOptionalInt(c.req.query('max_bytes')),
        lineStart: parseOptionalInt(c.req.query('line_start')),
        lineEnd: parseOptionalInt(c.req.query('line_end')),
        includeDiff: parseOptionalBool(c.req.query('include_diff')),
        upstream: options.upstream,
        now: clock(),
        ignoreCache,
      });
      return c.json(result);
    } catch (err) {
      return handleContextError(c, err);
    }
  });

  app.get('/api/v2/context/search', auth, (c) => {
    const query = c.req.query('query') ?? c.req.query('q');
    if (!query || query.trim() === '') {
      return c.json({ error: 'invalid', message: 'query parameter "query" is required' }, 400);
    }
    const kindsParam = c.req.query('kinds');
    let kinds: ContextSearchKind[] | undefined;
    if (kindsParam && kindsParam.trim() !== '') {
      const parsedKinds = kindsParam.split(',').map((k) => k.trim()).filter(Boolean);
      const invalid = parsedKinds.filter((k) => !(CONTEXT_SEARCH_KINDS as readonly string[]).includes(k));
      if (invalid.length > 0) {
        return c.json({ error: 'invalid', message: `unsupported search kind(s): ${invalid.join(', ')}` }, 400);
      }
      kinds = parsedKinds as ContextSearchKind[];
    }
    try {
      const result = ctxSearch(db, {
        query,
        scope: {
          repo: c.req.query('repo') || undefined,
          session: c.req.query('session') || undefined,
        },
        kinds,
        sinceCursor: c.req.query('since_cursor') || undefined,
        limit: parseOptionalInt(c.req.query('limit')),
        ignoreCache,
      });
      return c.json(result);
    } catch (err) {
      return handleContextError(c, err);
    }
  });

  app.get('/api/v2/context/resolve', auth, (c) => {
    const uri = c.req.query('uri');
    if (!uri) return c.json({ error: 'invalid', message: 'query parameter "uri" is required' }, 400);
    try {
      return c.json(ctxResolve(db, uri, { ignoreCache, now: clock() }));
    } catch (err) {
      return handleContextError(c, err);
    }
  });

  app.post('/api/v2/context/jump', auth, async (c) => {
    const raw = await c.req.json().catch(() => undefined);
    const parsed = JumpBody.safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: 'invalid', message: 'JSON body with non-empty "uri" is required' }, 400);
    }
    try {
      const result = await ctxJump(db, parsed.data.uri, {
        dispatcher: options.jumpDispatcher,
        ignoreCache,
        now: clock(),
      });
      return c.json(result, result.ok ? 200 : 404);
    } catch (err) {
      return handleContextError(c, err);
    }
  });

  // SSE event stream: supports both `?since_cursor=c:<seq>` and HTTP `Last-Event-ID`, zero-gap replay-to-live handoff,
  // and periodic keepalive comments.
  app.get('/api/v2/context/events', auth, (c) => {
    const rawCursor = c.req.header('Last-Event-ID') || c.req.query('since_cursor') || undefined;
    let sinceSeq: number;
    try {
      sinceSeq = parseContextCursor(rawCursor);
    } catch (err) {
      return handleContextError(c, err);
    }

    const scopeRepo = c.req.query('scope_repo') || c.req.query('repo') || undefined;
    const scopeSession = c.req.query('scope_session') || c.req.query('session') || undefined;
    const kindsParam = c.req.query('kinds');
    let kindsArr: ContextEventKind[] | undefined;
    if (kindsParam && kindsParam.trim() !== '') {
      const rawKinds = kindsParam.split(',').map((k) => k.trim()).filter(Boolean);
      const invalid = rawKinds.filter((k) => !isContextEventKind(k));
      if (invalid.length > 0) {
        return c.json({ error: 'invalid', message: `unsupported event kind(s): ${invalid.join(', ')}` }, 400);
      }
      kindsArr = rawKinds as ContextEventKind[];
    }
    const kindsSet = kindsArr ? new Set<ContextEventKind>(kindsArr) : undefined;
    const filter = { scopeRepo, scopeSession, kinds: kindsSet };

    c.header('Cache-Control', 'no-cache, no-transform');
    c.header('X-Accel-Buffering', 'no');

    return streamSSE(c, async (stream) => {
      let closed = false;
      let replaying = true;
      let lastSentSeq = sinceSeq;
      const buffered: ContextEventRecord[] = [];
      let writeQueue: Promise<void> = Promise.resolve();

      const enqueueWrite = (fn: () => Promise<unknown>): void => {
        writeQueue = writeQueue.then(async () => {
          if (closed) return;
          try {
            await fn();
          } catch {
            closed = true;
          }
        });
      };

      const sendEvent = (ev: ContextEventRecord): void => {
        if (closed || ev.seq <= lastSentSeq) return;
        if (!matchesSseFilter(ev, filter)) return;
        lastSentSeq = ev.seq;
        enqueueWrite(() =>
          stream.writeSSE({
            id: ev.cursor,
            event: ev.kind,
            data: JSON.stringify(ev),
          }),
        );
      };

      // Subscribe BEFORE replaying DB so events committed during replay are buffered without gaps.
      const unsubscribe = subscribeContextEvents(db, (ev) => {
        if (closed) return;
        if (replaying) {
          buffered.push(ev);
          return;
        }
        sendEvent(ev);
      });

      const done = Promise.withResolvers<void>();
      const heartbeat = setInterval(() => {
        if (closed) return;
        enqueueWrite(() => stream.write(`: ping ${clock().toISOString()}\n\n`));
      }, heartbeatMs);
      heartbeat.unref?.();

      stream.onAbort(() => {
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
        done.resolve();
      });

      try {
        // Flush response headers immediately with current server cursor comment.
        await stream.write(`: connected cursor=${latestContextCursor(db)}\n\n`);

        // Replay persisted events strictly after `sinceSeq` (only when caller passed a cursor or explicit replay=all).
        const replayAll = c.req.query('replay') === 'all';
        if (rawCursor !== undefined || replayAll) {
          let cursorSeq = sinceSeq;
          while (!closed) {
            const page = listContextEvents(db, {
              sinceCursor: cursorSeq,
              scopeRepo,
              scopeSession,
              kinds: kindsArr,
              limit: SSE_REPLAY_BATCH,
            });
            for (const ev of page.events) {
              if (closed) break;
              if (ev.seq <= lastSentSeq) continue;
              lastSentSeq = ev.seq;
              await stream.writeSSE({
                id: ev.cursor,
                event: ev.kind,
                data: JSON.stringify(ev),
              });
            }
            if (!page.has_more || page.events.length === 0) break;
            cursorSeq = page.events[page.events.length - 1]!.seq;
          }
        } else {
          // Tail mode (no cursor): advance watermark to latest seq so only new live events stream.
          lastSentSeq = parseContextCursor(latestContextCursor(db));
        }

        // Hand off seamlessly from replay to live events.
        replaying = false;
        for (const ev of buffered) sendEvent(ev);
        buffered.length = 0;
        await writeQueue;

        await done.promise;
      } finally {
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
      }
    });
  });
}
