import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';

import { ContextCursorError } from '../context/events.ts';
import type { ContextIgnoreCache } from '../context/ignore.ts';
import { CONTEXT_SEARCH_KINDS } from '../context/search-index.ts';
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
import type { DomainDeps } from '../domain/types.ts';
import type { ToolDef, ToolOutput } from '../understand/tool-def.ts';
import { defineTool } from './define-tool.ts';

// Layer 1 Progressive Disclosure MCP Tools (`ctx_*`).
// Mounted alongside legacy `pm_*` tools on `/mcp` for 100% backwards compatibility.
// Strictly domain-agnostic: exposes only L2 -> L1 -> L0 context over sessions, Git repos, and project files.

export type CtxToolOptions = {
  upstream?: Upstream;
  jumpDispatcher?: CtxJumpDispatcher;
  ignoreCache?: ContextIgnoreCache;
};

function formatCtxError(err: unknown): ToolOutput {
  if (err instanceof ContextIgnoredError) {
    return { text: JSON.stringify({ error: err.code, message: err.message, uri: err.uri }), isError: true };
  }
  if (err instanceof ContextNotFoundError) {
    return { text: JSON.stringify({ error: err.code, message: err.message }), isError: true };
  }
  if (err instanceof ContextUriError || err instanceof ContextCursorError) {
    return { text: JSON.stringify({ error: 'invalid_argument', message: err.message }), isError: true };
  }
  throw err;
}

export function ctxTools(db: DatabaseSync, deps: DomainDeps, options: CtxToolOptions = {}): ToolDef[] {
  return [
    defineTool(
      {
        name: 'ctx_overview',
        description:
          'L2 progressive disclosure overview across Agent sessions, Git repositories, recent file changes (including metadata_only hard data), and pending attention. Pass `since_cursor` (e.g. `c:42`) for incremental updates and save `next_cursor` for the next poll.',
        input: {
          scope: z
            .object({
              repo: z.string().optional().describe('Filter by repository id (e.g. "paseo-task-manager")'),
              host: z.string().optional().describe('Filter by host/machine name'),
              session: z.string().optional().describe('Filter by session URI or short id'),
            })
            .optional(),
          since_cursor: z.string().optional().describe('Monotonic cursor from a previous call (e.g. "c:42")'),
          limit: z.number().int().min(1).max(100).optional().describe('Max items per section (default 30, max 100)'),
        },
      },
      (args) => {
        try {
          const result = ctxOverview(db, {
            scope: args.scope,
            sinceCursor: args.since_cursor,
            limit: args.limit,
            now: deps.now(),
          });
          return { text: JSON.stringify(result, null, 2) };
        } catch (err) {
          return formatCtxError(err);
        }
      },
    ),

    defineTool(
      {
        name: 'ctx_map',
        description:
          'L2 -> L1 structural map for one target reference (`ctx://session/<id>`, `ctx://git/<repo>[@<sha>]`, or `ctx://file/<repo>[/<dir>]`). Returns session chapters/key moments/resources, git commit summaries, or directory trees distinguishing `abstracted` vs `metadata_only` files.',
        input: {
          ref: z.string().min(1).describe('Target URI: ctx://session/<id>, ctx://git/<repo>, ctx://file/<repo>[/<dir>], or legacy s:<id>'),
          depth: z.union([z.literal(1), z.literal(2)]).optional().describe('1 = shallow (default), 2 = include commit files / nested files'),
          limit: z.number().int().min(1).max(200).optional().describe('Max items returned (default 50, max 200)'),
        },
      },
      (args) => {
        try {
          const result = ctxMap(db, args.ref, {
            depth: args.depth,
            limit: args.limit,
            now: deps.now(),
            ignoreCache: options.ignoreCache,
          });
          return { text: JSON.stringify(result, null, 2) };
        } catch (err) {
          return formatCtxError(err);
        }
      },
    ),

    defineTool(
      {
        name: 'ctx_slice',
        description:
          'L1 -> L0 bounded raw reader for a specific `ctx://` URI (session turn/item/chapter, git commit/file/diff, or project file). Enforces byte caps (max 16 KB) and `.contextignore`; never dumps binary/SQLite payloads (returns metadata + local path hint instead).',
        input: {
          uri: z.string().min(1).describe('Provenance URI to slice (e.g. ctx://session/<id>#turn/3, ctx://git/<repo>@<sha>:<path>#L1-L40, ctx://file/<repo>/<path>@<hash>#L1-L40)'),
          offset: z.number().int().min(0).optional().describe('Byte offset (or char offset for session items); default 0'),
          max_bytes: z.number().int().min(256).max(16384).optional().describe('Maximum bytes returned (default 4096, max 16384)'),
          line_start: z.number().int().positive().optional().describe('1-based inclusive start line (overrides URI fragment)'),
          line_end: z.number().int().positive().optional().describe('1-based inclusive end line'),
          include_diff: z.boolean().optional().describe('For git URIs: include unified diff (default true on commit, false on commit:path)'),
        },
      },
      async (args) => {
        try {
          const result = await ctxSlice(db, args.uri, {
            offset: args.offset,
            maxBytes: args.max_bytes,
            lineStart: args.line_start,
            lineEnd: args.line_end,
            includeDiff: args.include_diff,
            upstream: options.upstream,
            now: deps.now(),
            ignoreCache: options.ignoreCache,
          });
          return { text: JSON.stringify(result, null, 2) };
        } catch (err) {
          return formatCtxError(err);
        }
      },
    ),

    defineTool(
      {
        name: 'ctx_search',
        description:
          'Cross-source search across Agent sessions, chapters, turns, Git commits, and project files. Returns compact snippets with canonical `ctx://` URIs for progressive drill-down via `ctx_map` or `ctx_slice`.',
        input: {
          query: z.string().trim().min(1).describe('Search terms'),
          scope: z
            .object({
              repo: z.string().optional().describe('Restrict to one repository id'),
              session: z.string().optional().describe('Restrict to one session URI or short id'),
            })
            .optional(),
          kinds: z.array(z.enum(CONTEXT_SEARCH_KINDS)).optional().describe('Subset of kinds: session, chapter, turn, git, file'),
          since_cursor: z.string().optional().describe('Only match documents indexed after this cursor (e.g. "c:10")'),
          limit: z.number().int().min(1).max(50).optional().describe('Max hits (default 20, max 50)'),
        },
      },
      (args) => {
        try {
          const result = ctxSearch(db, {
            query: args.query,
            scope: args.scope,
            kinds: args.kinds,
            sinceCursor: args.since_cursor,
            limit: args.limit,
            ignoreCache: options.ignoreCache,
          });
          return { text: JSON.stringify(result, null, 2) };
        } catch (err) {
          return formatCtxError(err);
        }
      },
    ),

    defineTool(
      {
        name: 'ctx_resolve',
        description:
          'Resolves any `ctx://` URI into its canonical Paseo agent/turn target or workspace file/git location (including staleness check for hash-pinned file URIs). Read-only.',
        input: {
          uri: z.string().min(1).describe('Any ctx:// URI or legacy s:<id> address'),
        },
      },
      (args) => {
        try {
          const result = ctxResolve(db, args.uri, { ignoreCache: options.ignoreCache, now: deps.now() });
          return { text: JSON.stringify(result, null, 2) };
        } catch (err) {
          return formatCtxError(err);
        }
      },
    ),

    defineTool(
      {
        name: 'ctx_jump',
        description:
          'Resolves a `ctx://` URI and, when connected to a Paseo UI client, navigates directly to the exact Agent turn or native file view. Returns the resolved target and whether live UI navigation was dispatched.',
        input: {
          uri: z.string().min(1).describe('Any ctx:// URI or legacy s:<id> address'),
        },
      },
      async (args) => {
        try {
          const result = await ctxJump(db, args.uri, {
            dispatcher: options.jumpDispatcher,
            ignoreCache: options.ignoreCache,
            now: deps.now(),
          });
          return { text: JSON.stringify(result, null, 2) };
        } catch (err) {
          return formatCtxError(err);
        }
      },
    ),
  ];
}
