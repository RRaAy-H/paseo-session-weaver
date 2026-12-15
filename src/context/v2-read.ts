import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { assignShortIds, shortIdSource } from '../shared/session-key.ts';
import { latestContextCursor, listContextEvents, parseContextCursor } from './events.ts';
import { BINARY_PROBE_BYTES, classifyFile, looksBinarySample } from './file-classifier.ts';
import { getContextFile } from './file-indexer.ts';
import { ContextIgnoreCache } from './ignore.ts';
import { readTurn, resolveSession } from './read.ts';
import { getContextRepo, listContextRepos, readGitCommitDiff, type ContextRepoRow } from './repo-indexer.ts';
import { searchContextIndex, type ContextSearchHit, type ContextSearchKind } from './search-index.ts';
import { resolveSessionRepoId } from './session-context-sync.ts';
import { getSessionMap, readChapter } from './session-map.ts';
import { extractSessionExtras, needlesFromText } from './session-nodes.ts';
import { explicitItem, explicitTurn, type Upstream } from './upstream.ts';
import {
  contextUriToLegacySessionAddress,
  ContextUriError,
  fileUri,
  formatContextUri,
  gitUri,
  parseContextUri,
  sessionUri,
  type LineRange,
} from './uri.ts';

// Layer 1 Progressive Disclosure Query Engine (L2 -> L1 -> L0 + Cross-Source Search + Resolve/Jump).
// 100% domain-agnostic: operates strictly over raw/abstracted sessions, Git repositories, and project files.
// Enforces byte/item caps, `metadata_only` protection for binary/SQLite artifacts, and runtime `.contextignore` checks.

const execFileAsync = promisify(execFile);

export const DEFAULT_OVERVIEW_LIMIT = 30;
export const MAX_OVERVIEW_LIMIT = 100;
export const DEFAULT_MAP_LIMIT = 50;
export const MAX_MAP_LIMIT = 200;
export const DEFAULT_SLICE_MAX_BYTES = 4096;
export const MAX_SLICE_MAX_BYTES = 16384;
export const DEFAULT_SEARCH_LIMIT = 20;
export const MAX_SEARCH_LIMIT = 50;

const GIT_SHOW_TIMEOUT_MS = 10_000;
const GIT_SHOW_MAX_BUFFER = 2 * 1024 * 1024;
const STREAM_READ_CHUNK = 32 * 1024;
const MAX_LINE_SCAN_BYTES = 4 * 1024 * 1024;

export class ContextIgnoredError extends Error {
  readonly code = 'ignored_by_contextignore';
  readonly status = 403;
  readonly uri: string;

  constructor(uri: string, message = `Access blocked by .contextignore: ${uri}`) {
    super(message);
    this.name = 'ContextIgnoredError';
    this.uri = uri;
  }
}

export class ContextNotFoundError extends Error {
  readonly code = 'not_found';
  readonly status = 404;

  constructor(message: string) {
    super(message);
    this.name = 'ContextNotFoundError';
  }
}

// ---- shared helpers ----------------------------------------------------------------------------------------------

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function canonicalFsPath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

function sessionShortIdMap(db: DatabaseSync): Map<string, string> {
  const keys = (db.prepare('SELECT key FROM sessions').all() as Array<{ key: string }>).map((r) => r.key);
  return assignShortIds(keys);
}

function shortIdForKey(shortIds: Map<string, string>, sessionKey: string): string {
  return shortIds.get(sessionKey) ?? shortIdSource(sessionKey).slice(0, 8);
}

function normalizeScopeSession(scopeSession: string | undefined): string | undefined {
  if (!scopeSession) return undefined;
  const trimmed = scopeSession.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('ctx://session/')) {
    const parsed = parseContextUri(trimmed);
    return parsed.kind === 'session' ? sessionUri(parsed.session) : trimmed;
  }
  if (trimmed.startsWith('s:')) {
    const parsed = parseContextUri(trimmed);
    return parsed.kind === 'session' ? sessionUri(parsed.session) : trimmed;
  }
  return sessionUri(trimmed);
}

function legacyTurnRefToCtx(ref: string, short: string): string {
  const m = /^s:[^#]+#(\d+)(?:\.(\d+))?$/.exec(ref);
  if (!m) return ref;
  return sessionUri(short, { turn: Number(m[1]), ...(m[2] ? { item: Number(m[2]) } : {}) });
}

function parseOptionalJson<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function sliceUtf8Bytes(text: string, offset: number, maxBytes: number): {
  content: string;
  total_bytes: number;
  truncated: boolean;
  next_offset: number | null;
} {
  const buf = Buffer.from(text, 'utf8');
  const totalBytes = buf.byteLength;
  const start = Math.max(0, Math.min(totalBytes, offset));
  const end = Math.min(totalBytes, start + maxBytes);
  const content = buf.subarray(start, end).toString('utf8');
  const truncated = end < totalBytes;
  return {
    content,
    total_bytes: totalBytes,
    truncated,
    next_offset: truncated ? end : null,
  };
}

function sliceLinesFromText(
  text: string,
  lines: LineRange,
  offset: number,
  maxBytes: number,
): {
  content: string;
  total_bytes: number;
  truncated: boolean;
  next_offset: number | null;
  line_range: LineRange;
} {
  const all = text.split(/\r?\n/);
  const startIdx = Math.max(0, lines.start - 1);
  const endIdx = Math.min(all.length, lines.end);
  const selected = all.slice(startIdx, endIdx).join('\n');
  const paged = sliceUtf8Bytes(selected, offset, maxBytes);
  return {
    ...paged,
    line_range: { start: lines.start, end: Math.max(lines.start, endIdx) },
  };
}

function hashFileQuick(absPath: string): { sha256: string; sample: Uint8Array } {
  const hash = createHash('sha256');
  const buf = Buffer.allocUnsafe(STREAM_READ_CHUNK);
  const sampleParts: Buffer[] = [];
  let sampleLen = 0;
  const fd = openSync(absPath, 'r');
  try {
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      const view = buf.subarray(0, n);
      hash.update(view);
      if (sampleLen < BINARY_PROBE_BYTES) {
        const take = Math.min(n, BINARY_PROBE_BYTES - sampleLen);
        sampleParts.push(Buffer.from(view.subarray(0, take)));
        sampleLen += take;
      }
    }
  } finally {
    closeSync(fd);
  }
  return {
    sha256: hash.digest('hex'),
    sample: sampleParts.length === 1 ? sampleParts[0]! : Buffer.concat(sampleParts, sampleLen),
  };
}

/** Reads a bounded byte range directly from `absPath` using constant memory (never loads gigabyte files into RAM). */
function readBoundedDiskSlice(absPath: string, offset: number, maxBytes: number): {
  content: string;
  total_bytes: number;
  truncated: boolean;
  next_offset: number | null;
  sample: Uint8Array;
} {
  const st = statSync(absPath);
  const totalBytes = Number(st.size);
  const start = Math.max(0, Math.min(totalBytes, offset));
  const length = Math.min(maxBytes, Math.max(0, totalBytes - start));
  const fd = openSync(absPath, 'r');
  try {
    const sampleBuf = Buffer.allocUnsafe(Math.min(BINARY_PROBE_BYTES, totalBytes));
    const sampleRead = sampleBuf.length > 0 ? readSync(fd, sampleBuf, 0, sampleBuf.length, 0) : 0;
    const outBuf = Buffer.allocUnsafe(length);
    const outRead = length > 0 ? readSync(fd, outBuf, 0, length, start) : 0;
    const end = start + outRead;
    const truncated = end < totalBytes;
    return {
      content: outBuf.subarray(0, outRead).toString('utf8'),
      total_bytes: totalBytes,
      truncated,
      next_offset: truncated ? end : null,
      sample: sampleBuf.subarray(0, sampleRead),
    };
  } finally {
    closeSync(fd);
  }
}

/** Reads a bounded line range from a UTF-8 file using streaming chunks (stops as soon as `lineRange.end` is passed). */
function readBoundedDiskLines(
  absPath: string,
  lineRange: LineRange,
  offset: number,
  maxBytes: number,
): {
  content: string;
  total_bytes: number;
  truncated: boolean;
  next_offset: number | null;
  line_range: LineRange;
  sample: Uint8Array;
} {
  const st = statSync(absPath);
  const totalBytes = Number(st.size);
  const fd = openSync(absPath, 'r');
  try {
    const sampleBuf = Buffer.allocUnsafe(Math.min(BINARY_PROBE_BYTES, totalBytes));
    const sampleRead = sampleBuf.length > 0 ? readSync(fd, sampleBuf, 0, sampleBuf.length, 0) : 0;
    const sample = sampleBuf.subarray(0, sampleRead);

    // Stream lines up to `lineRange.end` (capped at MAX_LINE_SCAN_BYTES to protect memory on giant single-line files).
    const chunk = Buffer.allocUnsafe(STREAM_READ_CHUNK);
    let scannedBytes = 0;
    let currentLine = 1;
    let carry = '';
    const collected: string[] = [];

    while (scannedBytes < MAX_LINE_SCAN_BYTES && currentLine <= lineRange.end) {
      const toRead = Math.min(chunk.length, MAX_LINE_SCAN_BYTES - scannedBytes);
      const n = readSync(fd, chunk, 0, toRead, scannedBytes);
      if (n <= 0) break;
      scannedBytes += n;
      const piece = carry + chunk.subarray(0, n).toString('utf8');
      const parts = piece.split(/\r?\n/);
      carry = parts.pop() ?? '';
      for (const line of parts) {
        if (currentLine >= lineRange.start && currentLine <= lineRange.end) {
          collected.push(line);
        }
        currentLine += 1;
        if (currentLine > lineRange.end) break;
      }
    }
    if (carry && currentLine >= lineRange.start && currentLine <= lineRange.end) {
      collected.push(carry);
      currentLine += 1;
    }

    const joined = collected.join('\n');
    const paged = sliceUtf8Bytes(joined, offset, maxBytes);
    return {
      ...paged,
      line_range: { start: lineRange.start, end: Math.max(lineRange.start, Math.min(lineRange.end, currentLine - 1)) },
      sample,
    };
  } finally {
    closeSync(fd);
  }
}

function isOpaqueMetadataOnly(kind: string, mimeHint: string | null): boolean {
  if (kind === 'binary') return true;
  if (kind === 'structured') {
    // Allow bounded text slicing of UTF-8 semi-structured formats (JSON/CSV/YAML/XML) while NEVER dumping SQLite/Parquet/etc.
    if (!mimeHint) return true;
    return !(
      mimeHint === 'application/json'
      || mimeHint === 'application/x-ndjson'
      || mimeHint === 'text/csv'
      || mimeHint === 'text/tab-separated-values'
      || mimeHint === 'application/xml'
      || mimeHint === 'application/yaml'
    );
  }
  return false;
}

// ---- 1. ctx_overview (L2) ----------------------------------------------------------------------------------------

export type CtxOverviewScope = {
  repo?: string;
  host?: string;
  session?: string;
};

export type CtxOverviewOptions = {
  scope?: CtxOverviewScope;
  sinceCursor?: string | number | null;
  limit?: number;
  now?: Date;
};

export type CtxOverviewSession = {
  uri: string;
  title: string;
  state: string;
  host: string | null;
  repo_id: string | null;
  goal: string | null;
  next: string | null;
  turns: number;
  chapters_count: number;
  as_of_turn: number;
  updated_at: string;
};

export type CtxOverviewRepo = {
  uri: string;
  repo_id: string;
  host_id: string;
  branch: string | null;
  head_sha: string | null;
  dirty_count: number;
  recent_commits_count: number;
  indexed_files: number;
  metadata_only_files: number;
  last_scanned_at: string | null;
};

export type CtxOverviewChangedFile = {
  uri: string;
  repo_id: string;
  rel_path: string;
  change: string;
  kind: string;
  index_mode: string;
  sha256: string | null;
  size_bytes: number | null;
  ts: string;
};

export type CtxOverviewAttention = {
  uri: string;
  session_uri: string | null;
  host: string | null;
  agent_id: string | null;
  state: string;
  kind: string | null;
  ts: string;
};

export type CtxOverviewResult = {
  cursor: string;
  next_cursor: string;
  has_more: boolean;
  incremental: boolean;
  events_count: number;
  sessions: CtxOverviewSession[];
  repos: CtxOverviewRepo[];
  changed_files: CtxOverviewChangedFile[];
  attention: CtxOverviewAttention[];
};

function loadRepoOverview(db: DatabaseSync, repo: ContextRepoRow): CtxOverviewRepo {
  const counts = db
    .prepare(
      `SELECT
         (SELECT count(*) FROM context_git_commits WHERE repo_id = ?) AS commits,
         (SELECT count(*) FROM context_files WHERE repo_id = ? AND deleted_at IS NULL) AS files,
         (SELECT count(*) FROM context_files WHERE repo_id = ? AND deleted_at IS NULL AND index_mode = 'metadata_only') AS meta_files`,
    )
    .get(repo.repo_id, repo.repo_id, repo.repo_id) as { commits: number; files: number; meta_files: number };
  return {
    uri: gitUri(repo.repo_id),
    repo_id: repo.repo_id,
    host_id: repo.host_id,
    branch: repo.branch,
    head_sha: repo.head_sha,
    dirty_count: repo.dirty_count,
    recent_commits_count: Number(counts.commits),
    indexed_files: Number(counts.files),
    metadata_only_files: Number(counts.meta_files),
    last_scanned_at: repo.last_scanned_at,
  };
}

function loadSessionOverviewRow(
  db: DatabaseSync,
  shortIds: Map<string, string>,
  sessionKey: string,
): CtxOverviewSession | null {
  const row = db
    .prepare(
      `SELECT s.key, s.title AS session_title, s.machine, s.live_status, s.lifecycle, s.last_seen,
              m.title AS map_title, m.header, m.as_of_turn, m.updated_at AS map_updated_at,
              (SELECT count(*) FROM turns t WHERE t.session_key = s.key) AS turns,
              (SELECT count(*) FROM session_chapters c WHERE c.session_key = s.key) AS chapters_count
       FROM sessions s
       LEFT JOIN session_maps m ON m.session_key = s.key
       WHERE s.key = ?`,
    )
    .get(sessionKey) as
    | {
        key: string;
        session_title: string | null;
        machine: string | null;
        live_status: string | null;
        lifecycle: string | null;
        last_seen: string | null;
        map_title: string | null;
        header: string | null;
        as_of_turn: number | null;
        map_updated_at: string | null;
        turns: number;
        chapters_count: number;
      }
    | undefined;
  if (!row) return null;

  const short = shortIdForKey(shortIds, row.key);
  const header = parseOptionalJson<{
    goal?: { text?: string };
    state?: { text?: string };
    next?: { text?: string } | null;
  }>(row.header);
  const { repoId } = resolveSessionRepoId(db, row.key);

  return {
    uri: sessionUri(short),
    title: row.map_title || row.session_title || short,
    state: header?.state?.text || row.live_status || row.lifecycle || 'unknown',
    host: row.machine,
    repo_id: repoId,
    goal: header?.goal?.text ?? null,
    next: header?.next?.text ?? null,
    turns: Number(row.turns),
    chapters_count: Number(row.chapters_count),
    as_of_turn: Number(row.as_of_turn ?? 0),
    updated_at: row.map_updated_at || row.last_seen || new Date(0).toISOString(),
  };
}

/** L2 progressive disclosure overview across sessions, repos, changed files, and pending attention. */
export function ctxOverview(db: DatabaseSync, options: CtxOverviewOptions = {}): CtxOverviewResult {
  const limit = clampInt(options.limit, DEFAULT_OVERVIEW_LIMIT, 1, MAX_OVERVIEW_LIMIT);
  const sinceSeq = parseContextCursor(options.sinceCursor);
  const currentCursor = latestContextCursor(db);
  const scopeRepo = options.scope?.repo?.trim() || undefined;
  const scopeHost = options.scope?.host?.trim() || undefined;
  const scopeSession = normalizeScopeSession(options.scope?.session);
  const shortIds = sessionShortIdMap(db);

  if (sinceSeq > 0) {
    const feed = listContextEvents(db, {
      sinceCursor: sinceSeq,
      scopeRepo,
      scopeSession,
      limit: Math.min(500, limit * 5),
    });

    const touchedSessionUris = new Set<string>();
    const touchedRepoIds = new Set<string>();
    const changedFilesMap = new Map<string, CtxOverviewChangedFile>();
    const attentionMap = new Map<string, CtxOverviewAttention>();

    for (const ev of feed.events) {
      if (ev.scope_repo) touchedRepoIds.add(ev.scope_repo);
      if (ev.scope_session) touchedSessionUris.add(ev.scope_session);

      if (ev.kind === 'context.file.changed') {
        const repoId = String(ev.payload.repo_id ?? ev.scope_repo ?? '');
        const relPath = String(ev.payload.rel_path ?? '');
        const key = `${repoId}:${relPath}`;
        changedFilesMap.set(key, {
          uri: ev.uri,
          repo_id: repoId,
          rel_path: relPath,
          change: String(ev.payload.change ?? 'modified'),
          kind: String(ev.payload.kind ?? 'text'),
          index_mode: String(ev.payload.index_mode ?? 'abstracted'),
          sha256: typeof ev.payload.sha256 === 'string' ? ev.payload.sha256 : null,
          size_bytes: typeof ev.payload.size_bytes === 'number' ? ev.payload.size_bytes : null,
          ts: ev.ts,
        });
      } else if (ev.kind === 'context.agent.attention') {
        const key = String(ev.payload.agent_id ?? ev.scope_session ?? ev.uri);
        attentionMap.set(key, {
          uri: ev.uri,
          session_uri: ev.scope_session,
          host: typeof ev.payload.host === 'string' ? ev.payload.host : null,
          agent_id: typeof ev.payload.agent_id === 'string' ? ev.payload.agent_id : null,
          state: String(ev.payload.state ?? 'pending'),
          kind: typeof ev.payload.kind === 'string' ? ev.payload.kind : null,
          ts: ev.ts,
        });
      }
    }

    const sessions: CtxOverviewSession[] = [];
    for (const sUri of touchedSessionUris) {
      if (sessions.length >= limit) break;
      try {
        const parsed = parseContextUri(sUri);
        if (parsed.kind !== 'session') continue;
        const resolved = resolveSession(db, parsed.session);
        const item = loadSessionOverviewRow(db, shortIds, resolved.key);
        if (!item) continue;
        if (scopeHost && item.host !== scopeHost) continue;
        sessions.push(item);
      } catch {
        // Session may have been pruned or unmapped.
      }
    }

    const repos: CtxOverviewRepo[] = [];
    for (const repoId of touchedRepoIds) {
      if (repos.length >= limit) break;
      const repo = getContextRepo(db, repoId);
      if (!repo) continue;
      if (scopeHost && repo.host_id !== scopeHost) continue;
      repos.push(loadRepoOverview(db, repo));
    }

    return {
      cursor: currentCursor,
      next_cursor: feed.next_cursor,
      has_more: feed.has_more,
      incremental: true,
      events_count: feed.events.length,
      sessions,
      repos,
      changed_files: [...changedFilesMap.values()].slice(-limit),
      attention: [...attentionMap.values()].slice(-limit),
    };
  }

  // Full L2 snapshot (cold read without `since_cursor`).
  const allRepos = listContextRepos(db, { hostId: scopeHost, onlyEnabled: true }).filter(
    (r) => !scopeRepo || r.repo_id === scopeRepo,
  );
  const repos = allRepos.slice(0, limit).map((r) => loadRepoOverview(db, r));

  const sessionClauses: string[] = ['merged_into IS NULL'];
  const sessionParams: Array<string | number> = [];
  if (scopeHost) {
    sessionClauses.push('machine = ?');
    sessionParams.push(scopeHost);
  }
  const sessionRows = db
    .prepare(
      `SELECT key FROM sessions
       WHERE ${sessionClauses.join(' AND ')}
       ORDER BY coalesce(last_seen, '') DESC
       LIMIT ?`,
    )
    .all(...sessionParams, limit * 3) as Array<{ key: string }>;

  const sessions: CtxOverviewSession[] = [];
  for (const row of sessionRows) {
    if (sessions.length >= limit) break;
    const item = loadSessionOverviewRow(db, shortIds, row.key);
    if (!item) continue;
    if (scopeRepo && item.repo_id !== scopeRepo) continue;
    if (scopeSession && item.uri !== scopeSession) continue;
    sessions.push(item);
  }

  const fileClauses: string[] = ['deleted_at IS NULL'];
  const fileParams: Array<string | number> = [];
  if (scopeRepo) {
    fileClauses.push('repo_id = ?');
    fileParams.push(scopeRepo);
  }
  const fileRows = db
    .prepare(
      `SELECT repo_id, rel_path, kind, index_mode, sha256, size_bytes, indexed_at
       FROM context_files
       WHERE ${fileClauses.join(' AND ')}
       ORDER BY indexed_at DESC
       LIMIT ?`,
    )
    .all(...fileParams, limit) as Array<{
      repo_id: string;
      rel_path: string;
      kind: string;
      index_mode: string;
      sha256: string;
      size_bytes: number;
      indexed_at: string;
    }>;

  const changed_files: CtxOverviewChangedFile[] = fileRows.map((f) => ({
    uri: fileUri(f.repo_id, f.rel_path, { hash: f.sha256.slice(0, 12) }),
    repo_id: f.repo_id,
    rel_path: f.rel_path,
    change: 'indexed',
    kind: f.kind,
    index_mode: f.index_mode,
    sha256: f.sha256,
    size_bytes: Number(f.size_bytes),
    ts: f.indexed_at,
  }));

  // Active attention from recent `context.agent.attention` events whose latest state is `pending`.
  const recentAttention = db
    .prepare(
      `SELECT seq, uri, scope_session, payload_json, ts
       FROM context_events
       WHERE kind = 'context.agent.attention'
         ${scopeRepo ? 'AND scope_repo = ?' : ''}
         ${scopeSession ? 'AND scope_session = ?' : ''}
       ORDER BY seq DESC
       LIMIT 100`,
    )
    .all(...(scopeRepo ? [scopeRepo] : []), ...(scopeSession ? [scopeSession] : [])) as Array<{
      seq: number;
      uri: string;
      scope_session: string | null;
      payload_json: string;
      ts: string;
    }>;

  const seenAttentionKey = new Set<string>();
  const attention: CtxOverviewAttention[] = [];
  for (const row of recentAttention) {
    const payload = parseOptionalJson<Record<string, unknown>>(row.payload_json) ?? {};
    const key = String(payload.agent_id ?? row.scope_session ?? row.uri);
    if (seenAttentionKey.has(key)) continue;
    seenAttentionKey.add(key);
    const state = String(payload.state ?? 'pending');
    if (state !== 'pending') continue;
    if (scopeHost && payload.host !== scopeHost) continue;
    attention.push({
      uri: row.uri,
      session_uri: row.scope_session,
      host: typeof payload.host === 'string' ? payload.host : null,
      agent_id: typeof payload.agent_id === 'string' ? payload.agent_id : null,
      state,
      kind: typeof payload.kind === 'string' ? payload.kind : null,
      ts: row.ts,
    });
    if (attention.length >= limit) break;
  }

  return {
    cursor: currentCursor,
    next_cursor: currentCursor,
    has_more: allRepos.length > limit || sessionRows.length > limit,
    incremental: false,
    events_count: 0,
    sessions,
    repos,
    changed_files,
    attention,
  };
}

// ---- 2. ctx_map (L2 -> L1) ---------------------------------------------------------------------------------------

export type CtxMapOptions = {
  depth?: 1 | 2;
  limit?: number;
  now?: Date;
  ignoreCache?: ContextIgnoreCache;
};

export type CtxSessionMapResult = {
  uri: string;
  kind: 'session';
  title: string;
  host: string | null;
  repo_id: string | null;
  turns: number;
  as_of_turn: number;
  turns_behind: number;
  header: {
    title: string | null;
    goal: { text: string; turns: string[] };
    state: { text: string; turns: string[] };
    next: { text: string; turns: string[] } | null;
  } | null;
  chapters: Array<{
    uri: string;
    position: number;
    tag: string | null;
    parent_chapter: number | null;
    relation: string | null;
    title: string;
    asked: { text: string; turns: string[] };
    outcome: { text: string; turns: string[] };
    key_moments: Array<{ kind: string; text: string; turn_uri: string }>;
    first_turn_uri: string;
    last_turn_uri: string;
    closed: boolean;
    started_at: string | null;
    ended_at: string | null;
  }>;
  resources: Array<{
    kind: string;
    role: string;
    title: string;
    subtitle: string;
    path?: string;
    url?: string;
    turn_uri: string;
    chapter: number | null;
  }>;
};

export type CtxGitMapResult = {
  uri: string;
  kind: 'git';
  repo_id: string;
  host_id: string;
  branch: string | null;
  default_branch: string | null;
  head_sha: string | null;
  ahead: number | null;
  behind: number | null;
  dirty_count: number;
  remote_url: string | null;
  commits: Array<{
    uri: string;
    sha: string;
    parent_sha: string | null;
    author: string;
    authored_at: string;
    subject: string;
    summary_l1: string | null;
    files_changed: number;
    redacted_files_count: number;
    files?: Array<{
      uri: string;
      rel_path: string;
      status: string;
      additions: number | null;
      deletions: number | null;
      index_mode: string;
    }>;
  }>;
};

export type CtxFileMapResult = {
  uri: string;
  kind: 'file_map';
  repo_id: string;
  prefix: string;
  directories: Array<{
    uri: string;
    path: string;
    total_files: number;
    abstracted_files: number;
    metadata_only_files: number;
  }>;
  files: Array<{
    uri: string;
    rel_path: string;
    kind: string;
    index_mode: string;
    sha256: string;
    size_bytes: number;
    mtime_ms: number;
    mime_hint: string | null;
    summary_l1: string | null;
  }>;
  truncated: boolean;
};

export type CtxMapResult = CtxSessionMapResult | CtxGitMapResult | CtxFileMapResult;

/** L2 -> L1 structural map for any `ctx://session/...`, `ctx://git/...`, or `ctx://file/...` reference. */
export function ctxMap(db: DatabaseSync, ref: string, options: CtxMapOptions = {}): CtxMapResult {
  const parsed = parseContextUri(ref);
  const depth = options.depth === 2 ? 2 : 1;
  const limit = clampInt(options.limit, DEFAULT_MAP_LIMIT, 1, MAX_MAP_LIMIT);
  const now = options.now ?? new Date();
  const ignoreCache = options.ignoreCache ?? new ContextIgnoreCache();

  if (parsed.kind === 'session') {
    let resolved;
    try {
      resolved = resolveSession(db, parsed.session);
    } catch (err) {
      throw new ContextNotFoundError((err as Error).message);
    }
    const short = resolved.short;
    const map = getSessionMap(db, now, resolved.key);
    const extras = extractSessionExtras(db, resolved.key, map);
    const { repoId, host } = resolveSessionRepoId(db, resolved.key);

    const chaptersRaw = parsed.chapter !== undefined
      ? map.chapters.filter((c) => c.position === parsed.chapter)
      : map.chapters.slice(0, limit);

    const sessionRow = db.prepare('SELECT title FROM sessions WHERE key = ?').get(resolved.key) as { title: string | null } | undefined;

    return {
      uri: sessionUri(short),
      kind: 'session',
      title: map.title || sessionRow?.title || short,
      host,
      repo_id: repoId,
      turns: map.turns,
      as_of_turn: map.as_of_turn,
      turns_behind: map.turns_behind,
      header: map.header
        ? {
            title: map.title,
            goal: { text: map.header.goal.text, turns: map.header.goal.sources.map((s) => legacyTurnRefToCtx(s, short)) },
            state: { text: map.header.state.text, turns: map.header.state.sources.map((s) => legacyTurnRefToCtx(s, short)) },
            next: map.header.next
              ? { text: map.header.next.text, turns: map.header.next.sources.map((s) => legacyTurnRefToCtx(s, short)) }
              : null,
          }
        : null,
      chapters: chaptersRaw.map((c) => ({
        uri: sessionUri(short, { chapter: c.position }),
        position: c.position,
        tag: c.tag,
        parent_chapter: c.parent_chapter,
        relation: c.relation,
        title: c.title,
        asked: { text: c.asked.text, turns: c.asked.sources.map((s) => legacyTurnRefToCtx(s, short)) },
        outcome: { text: c.outcome.text, turns: c.outcome.sources.map((s) => legacyTurnRefToCtx(s, short)) },
        key_moments: c.key_moments.map((m) => ({
          kind: m.kind,
          text: m.text,
          turn_uri: legacyTurnRefToCtx(m.turn, short),
        })),
        first_turn_uri: legacyTurnRefToCtx(c.first_turn, short),
        last_turn_uri: legacyTurnRefToCtx(c.last_turn, short),
        closed: c.closed,
        started_at: c.started_at,
        ended_at: c.ended_at,
      })),
      resources: extras.resources.slice(0, limit).map((r) => ({
        kind: r.kind,
        role: r.role,
        title: r.title,
        subtitle: r.subtitle,
        ...(r.path ? { path: r.path } : {}),
        ...(r.url ? { url: r.url } : {}),
        turn_uri: legacyTurnRefToCtx(r.address, short),
        chapter: r.chapter,
      })),
    };
  }

  if (parsed.kind === 'git') {
    const repo = getContextRepo(db, parsed.repo);
    if (!repo) throw new ContextNotFoundError(`Unknown git repository: ${parsed.repo}`);
    const ignore = ignoreCache.get(repo.root_path);

    const commitRows = parsed.sha
      ? (db
          .prepare(
            `SELECT sha, parent_sha, author, authored_at, subject, summary_l1, files_changed, redacted_files_count
             FROM context_git_commits
             WHERE repo_id = ? AND sha LIKE ?
             ORDER BY authored_at DESC
             LIMIT 1`,
          )
          .all(repo.repo_id, `${parsed.sha}%`) as Array<{
            sha: string;
            parent_sha: string | null;
            author: string;
            authored_at: string;
            subject: string;
            summary_l1: string | null;
            files_changed: number;
            redacted_files_count: number;
          }>)
      : (db
          .prepare(
            `SELECT sha, parent_sha, author, authored_at, subject, summary_l1, files_changed, redacted_files_count
             FROM context_git_commits
             WHERE repo_id = ?
             ORDER BY authored_at DESC
             LIMIT ?`,
          )
          .all(repo.repo_id, limit) as Array<{
            sha: string;
            parent_sha: string | null;
            author: string;
            authored_at: string;
            subject: string;
            summary_l1: string | null;
            files_changed: number;
            redacted_files_count: number;
          }>);

    const includeFiles = depth === 2 || Boolean(parsed.sha);
    const loadFiles = includeFiles
      ? db.prepare(
          `SELECT rel_path, status, additions, deletions, index_mode
           FROM context_git_commit_files
           WHERE repo_id = ? AND sha = ?
           ORDER BY rel_path ASC
           LIMIT ?`,
        )
      : null;

    return {
      uri: parsed.sha && commitRows[0] ? gitUri(repo.repo_id, { sha: commitRows[0].sha }) : gitUri(repo.repo_id),
      kind: 'git',
      repo_id: repo.repo_id,
      host_id: repo.host_id,
      branch: repo.branch,
      default_branch: repo.default_branch,
      head_sha: repo.head_sha,
      ahead: repo.ahead,
      behind: repo.behind,
      dirty_count: repo.dirty_count,
      remote_url: repo.remote_url,
      commits: commitRows.map((c) => {
        const files = loadFiles
          ? (
              loadFiles.all(repo.repo_id, c.sha, limit) as Array<{
                rel_path: string;
                status: string;
                additions: number | null;
                deletions: number | null;
                index_mode: string;
              }>
            )
              .filter((f) => !ignore.isIgnored(f.rel_path, false))
              .map((f) => ({
                uri: gitUri(repo.repo_id, { sha: c.sha, path: f.rel_path }),
                rel_path: f.rel_path,
                status: f.status,
                additions: f.additions,
                deletions: f.deletions,
                index_mode: f.index_mode,
              }))
          : undefined;
        return {
          uri: gitUri(repo.repo_id, { sha: c.sha }),
          sha: c.sha,
          parent_sha: c.parent_sha,
          author: c.author,
          authored_at: c.authored_at,
          subject: c.subject,
          summary_l1: c.summary_l1,
          files_changed: Number(c.files_changed),
          redacted_files_count: Number(c.redacted_files_count),
          ...(files ? { files } : {}),
        };
      }),
    };
  }

  // File / directory map (`ctx://file/<repo>[/<prefix>]`).
  const repo = getContextRepo(db, parsed.repo);
  if (!repo) throw new ContextNotFoundError(`Unknown repository: ${parsed.repo}`);
  const ignore = ignoreCache.get(repo.root_path);
  const prefix = parsed.path ?? '';

  if (prefix && (ignore.isIgnored(prefix, true) || ignore.isIgnored(prefix, false))) {
    throw new ContextIgnoredError(formatContextUri(parsed));
  }

  const allFiles = (
    prefix
      ? (db
          .prepare(
            `SELECT rel_path, kind, index_mode, sha256, size_bytes, mtime_ms, mime_hint, summary_l1
             FROM context_files
             WHERE repo_id = ? AND deleted_at IS NULL AND (rel_path = ? OR rel_path LIKE ?)
             ORDER BY rel_path ASC`,
          )
          .all(repo.repo_id, prefix, `${prefix}/%`) as Array<{
            rel_path: string;
            kind: string;
            index_mode: string;
            sha256: string;
            size_bytes: number;
            mtime_ms: number;
            mime_hint: string | null;
            summary_l1: string | null;
          }>)
      : (db
          .prepare(
            `SELECT rel_path, kind, index_mode, sha256, size_bytes, mtime_ms, mime_hint, summary_l1
             FROM context_files
             WHERE repo_id = ? AND deleted_at IS NULL
             ORDER BY rel_path ASC`,
          )
          .all(repo.repo_id) as Array<{
            rel_path: string;
            kind: string;
            index_mode: string;
            sha256: string;
            size_bytes: number;
            mtime_ms: number;
            mime_hint: string | null;
            summary_l1: string | null;
          }>)
  ).filter((f) => !ignore.isIgnored(f.rel_path, false));

  const dirStats = new Map<string, { total: number; abstracted: number; meta: number }>();
  const directFiles: typeof allFiles = [];

  for (const f of allFiles) {
    const rest = prefix ? (f.rel_path === prefix ? '' : f.rel_path.slice(prefix.length + 1)) : f.rel_path;
    const slash = rest.indexOf('/');
    if (slash === -1) {
      directFiles.push(f);
    } else {
      const subDir = prefix ? `${prefix}/${rest.slice(0, slash)}` : rest.slice(0, slash);
      const cur = dirStats.get(subDir) ?? { total: 0, abstracted: 0, meta: 0 };
      cur.total += 1;
      if (f.index_mode === 'metadata_only') cur.meta += 1;
      else cur.abstracted += 1;
      dirStats.set(subDir, cur);
    }
  }

  const shownFiles = depth === 2 ? allFiles : directFiles;
  const truncated = shownFiles.length > limit;

  return {
    uri: fileUri(repo.repo_id, prefix || undefined),
    kind: 'file_map',
    repo_id: repo.repo_id,
    prefix,
    directories: [...dirStats.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(0, limit)
      .map(([path, stats]) => ({
        uri: fileUri(repo.repo_id, path),
        path,
        total_files: stats.total,
        abstracted_files: stats.abstracted,
        metadata_only_files: stats.meta,
      })),
    files: shownFiles.slice(0, limit).map((f) => ({
      uri: fileUri(repo.repo_id, f.rel_path, { hash: f.sha256.slice(0, 12) }),
      rel_path: f.rel_path,
      kind: f.kind,
      index_mode: f.index_mode,
      sha256: f.sha256,
      size_bytes: Number(f.size_bytes),
      mtime_ms: Number(f.mtime_ms),
      mime_hint: f.mime_hint,
      summary_l1: f.summary_l1,
    })),
    truncated,
  };
}

// ---- 3. ctx_slice (L1 -> L0 bounded slice) -----------------------------------------------------------------------

export type CtxSliceOptions = {
  offset?: number;
  maxBytes?: number;
  lineStart?: number;
  lineEnd?: number;
  includeDiff?: boolean;
  upstream?: Upstream;
  now?: Date;
  ignoreCache?: ContextIgnoreCache;
};

export type CtxSliceResult = {
  uri: string;
  kind: 'session_item' | 'session_turn' | 'session_chapter' | 'git_commit' | 'git_file' | 'file';
  content: string;
  truncated: boolean;
  total_bytes: number;
  next_offset: number | null;
  line_range?: LineRange;
  metadata_only?: boolean;
  file_kind?: string;
  mime_hint?: string | null;
  size_bytes?: number;
  pinned_hash?: string | null;
  current_hash?: string | null;
  stale?: boolean;
  redacted_files_count?: number;
  local_path?: string;
  note?: string;
};

function resolveLineRange(uriLines: LineRange | undefined, lineStart: number | undefined, lineEnd: number | undefined): LineRange | undefined {
  if (lineStart !== undefined || lineEnd !== undefined) {
    const start = clampInt(lineStart, 1, 1, 1_000_000);
    const end = clampInt(lineEnd, start + 199, start, 1_000_000);
    return { start, end };
  }
  return uriLines;
}

/** L1 -> L0 bounded raw content/diff/turn reader with mandatory byte caps and physical `.contextignore` guard. */
export async function ctxSlice(db: DatabaseSync, rawUri: string, options: CtxSliceOptions = {}): Promise<CtxSliceResult> {
  const parsed = parseContextUri(rawUri);
  const canonicalUri = formatContextUri(parsed);
  const offset = clampInt(options.offset, 0, 0, 100_000_000);
  const maxBytes = clampInt(options.maxBytes, DEFAULT_SLICE_MAX_BYTES, 256, MAX_SLICE_MAX_BYTES);
  const ignoreCache = options.ignoreCache ?? new ContextIgnoreCache();

  if (parsed.kind === 'session') {
    let resolved;
    try {
      resolved = resolveSession(db, parsed.session);
    } catch (err) {
      throw new ContextNotFoundError((err as Error).message);
    }
    const short = resolved.short;

    if (parsed.turn !== undefined && parsed.item !== undefined) {
      let item;
      try {
        item = await explicitItem(db, short, parsed.turn, parsed.item, offset, options.upstream);
      } catch (err) {
        throw new ContextNotFoundError((err as Error).message);
      }
      const paged = sliceUtf8Bytes(item.text, 0, maxBytes);
      return {
        uri: sessionUri(short, { turn: parsed.turn, item: parsed.item }),
        kind: 'session_item',
        content: paged.content,
        truncated: paged.truncated || item.next_offset !== null,
        total_bytes: Math.max(paged.total_bytes, item.total),
        next_offset: item.next_offset !== null ? item.next_offset : paged.next_offset,
      };
    }

    if (parsed.turn !== undefined) {
      let turn;
      try {
        turn = readTurn(db, short, parsed.turn, false);
        await explicitTurn(db, short, parsed.turn, turn, options.upstream);
      } catch (err) {
        throw new ContextNotFoundError((err as Error).message);
      }
      const rendered = turn.items
        .map((it, idx) => {
          const itemUri = sessionUri(short, { turn: parsed.turn!, item: idx + 1 });
          const head = it.tool
            ? `[${it.kind}:${it.tool.name} status=${it.tool.status}${it.tool.exit_code !== null ? ` exit=${it.tool.exit_code}` : ''}] ${itemUri}`
            : `[${it.kind}] ${itemUri}`;
          const body = it.tool ? [it.tool.input, it.detail].filter(Boolean).join('\n') : it.text;
          return `${head}\n${body}`;
        })
        .join('\n\n---\n\n');
      const paged = sliceUtf8Bytes(rendered, offset, maxBytes);
      return {
        uri: sessionUri(short, { turn: parsed.turn }),
        kind: 'session_turn',
        ...paged,
      };
    }

    if (parsed.chapter !== undefined) {
      const ch = readChapter(db, options.now ?? new Date(), short, parsed.chapter, false);
      if (!ch) throw new ContextNotFoundError(`Chapter not found: ${canonicalUri}`);
      const rendered = [
        `# Chapter ${ch.chapter.position}: ${ch.chapter.title}`,
        `Asked: ${ch.chapter.asked.text}`,
        `Outcome: ${ch.chapter.outcome.text}`,
        ...(ch.chapter.key_moments.length > 0
          ? ['Key Moments:', ...ch.chapter.key_moments.map((m) => `- [${m.kind}] ${m.text} (${legacyTurnRefToCtx(m.turn, short)})`)]
          : []),
        '',
        'Turns:',
        ...ch.turns.map((t) => `- ${sessionUri(short, { turn: t.n })} | user: ${t.user} -> assistant: ${t.assistant || '—'}`),
      ].join('\n');
      const paged = sliceUtf8Bytes(rendered, offset, maxBytes);
      return {
        uri: sessionUri(short, { chapter: parsed.chapter }),
        kind: 'session_chapter',
        ...paged,
      };
    }

    throw new ContextUriError(`ctx_slice on a bare session URI requires #chapter/<pos> or #turn/<n>[.<item>]; use ctx_map for ${canonicalUri}`);
  }

  if (parsed.kind === 'git') {
    if (!parsed.sha) {
      throw new ContextUriError(`ctx_slice on git URI requires @<sha>; use ctx_map for ${canonicalUri}`);
    }
    const repo = getContextRepo(db, parsed.repo);
    if (!repo) throw new ContextNotFoundError(`Unknown git repository: ${parsed.repo}`);
    const ignore = ignoreCache.get(repo.root_path);

    const commitRow = db
      .prepare(
        `SELECT sha, author, authored_at, subject, body, summary_l1, files_changed, redacted_files_count
         FROM context_git_commits
         WHERE repo_id = ? AND sha LIKE ?
         ORDER BY authored_at DESC LIMIT 1`,
      )
      .get(repo.repo_id, `${parsed.sha}%`) as
      | {
          sha: string;
          author: string;
          authored_at: string;
          subject: string;
          body: string;
          summary_l1: string | null;
          files_changed: number;
          redacted_files_count: number;
        }
      | undefined;

    const fullSha = commitRow?.sha ?? parsed.sha;
    if (parsed.path) {
      if (ignore.isIgnored(parsed.path, false)) {
        throw new ContextIgnoredError(canonicalUri);
      }
      if (options.includeDiff) {
        const diffRes = await readGitCommitDiff(repo, fullSha, { relPath: parsed.path, ignore, maxBytes: MAX_SLICE_MAX_BYTES });
        if (diffRes.ignored) throw new ContextIgnoredError(canonicalUri);
        const paged = sliceUtf8Bytes(diffRes.diff, offset, maxBytes);
        return {
          uri: gitUri(repo.repo_id, { sha: fullSha, path: parsed.path }),
          kind: 'git_file',
          ...paged,
          truncated: paged.truncated || diffRes.truncated,
        };
      }

      if (!existsSync(repo.root_path)) {
        throw new ContextNotFoundError(`Repository root unavailable on this host: ${repo.repo_id}`);
      }
      let rawBuf: Buffer;
      try {
        const { stdout } = await execFileAsync('git', ['-C', repo.root_path, 'show', `${fullSha}:${parsed.path}`], {
          encoding: 'buffer',
          timeout: GIT_SHOW_TIMEOUT_MS,
          maxBuffer: GIT_SHOW_MAX_BUFFER,
          env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
        });
        rawBuf = stdout;
      } catch {
        throw new ContextNotFoundError(`Git object not found: ${canonicalUri}`);
      }

      const cls = classifyFile(parsed.path, rawBuf.byteLength, rawBuf.subarray(0, BINARY_PROBE_BYTES));
      if (isOpaqueMetadataOnly(cls.kind, cls.mime_hint)) {
        return {
          uri: gitUri(repo.repo_id, { sha: fullSha, path: parsed.path }),
          kind: 'git_file',
          content: '',
          truncated: false,
          total_bytes: rawBuf.byteLength,
          next_offset: null,
          metadata_only: true,
          file_kind: cls.kind,
          mime_hint: cls.mime_hint,
          size_bytes: rawBuf.byteLength,
          note: 'metadata_only binary/structured file: inspect directly with deterministic tools rather than LLM slicing',
        };
      }

      const text = rawBuf.toString('utf8');
      const lines = resolveLineRange(parsed.lines, options.lineStart, options.lineEnd);
      const paged = lines ? sliceLinesFromText(text, lines, offset, maxBytes) : sliceUtf8Bytes(text, offset, maxBytes);
      return {
        uri: gitUri(repo.repo_id, { sha: fullSha, path: parsed.path, ...(lines ? { lines } : {}) }),
        kind: 'git_file',
        file_kind: cls.kind,
        mime_hint: cls.mime_hint,
        size_bytes: rawBuf.byteLength,
        ...paged,
      };
    }

    // Commit-level slice: metadata + non-ignored file list + optional bounded diff.
    if (!commitRow) throw new ContextNotFoundError(`Git commit not indexed: ${canonicalUri}`);
    const fileRows = (
      db
        .prepare('SELECT rel_path, status, additions, deletions, index_mode FROM context_git_commit_files WHERE repo_id = ? AND sha = ? ORDER BY rel_path')
        .all(repo.repo_id, fullSha) as Array<{
          rel_path: string;
          status: string;
          additions: number | null;
          deletions: number | null;
          index_mode: string;
        }>
    ).filter((f) => !ignore.isIgnored(f.rel_path, false));

    const headerLines = [
      `Commit: ${fullSha}`,
      `Author: ${commitRow.author} (${commitRow.authored_at})`,
      `Subject: ${commitRow.subject}`,
      ...(commitRow.summary_l1 ? [`Summary: ${commitRow.summary_l1}`] : []),
      ...(commitRow.body ? ['', commitRow.body] : []),
      ...(commitRow.redacted_files_count > 0 ? [`Redacted by .contextignore: ${commitRow.redacted_files_count} file(s)`] : []),
      '',
      `Files (${fileRows.length}):`,
      ...fileRows.map(
        (f) => `- [${f.status}] ${f.rel_path} (${f.index_mode}${f.additions !== null ? `, +${f.additions}/-${f.deletions}` : ''})`,
      ),
    ];

    let diffBlock = '';
    if (options.includeDiff !== false && existsSync(repo.root_path)) {
      const diffRes = await readGitCommitDiff(repo, fullSha, { ignore, maxBytes: MAX_SLICE_MAX_BYTES });
      if (diffRes.diff) diffBlock = `\n\n${diffRes.diff}`;
    }

    const paged = sliceUtf8Bytes(headerLines.join('\n') + diffBlock, offset, maxBytes);
    return {
      uri: gitUri(repo.repo_id, { sha: fullSha }),
      kind: 'git_commit',
      redacted_files_count: Number(commitRow.redacted_files_count),
      ...paged,
    };
  }

  // Project file slice (`ctx://file/<repo>/<rel_path>[@<hash>][#L<a>-L<b>]`).
  if (!parsed.path) {
    throw new ContextUriError(`ctx_slice on file URI requires a file path; use ctx_map for ${canonicalUri}`);
  }
  const repo = getContextRepo(db, parsed.repo);
  if (!repo) throw new ContextNotFoundError(`Unknown repository: ${parsed.repo}`);
  const ignore = ignoreCache.get(repo.root_path);

  // Physical L0 runtime guard #4: refuse `.contextignore`-blocked paths before ever touching disk.
  if (ignore.isIgnored(parsed.path, false)) {
    throw new ContextIgnoredError(canonicalUri);
  }

  const rootCanon = canonicalFsPath(repo.root_path);
  const absPath = join(repo.root_path, parsed.path);
  if (!existsSync(absPath)) {
    throw new ContextNotFoundError(`File not found on disk: ${canonicalUri}`);
  }
  const fileCanon = canonicalFsPath(absPath);
  if (fileCanon !== rootCanon && !fileCanon.startsWith(`${rootCanon}/`)) {
    throw new ContextIgnoredError(canonicalUri, `Symlink escapes repository root: ${canonicalUri}`);
  }

  const st = statSync(absPath);
  if (!st.isFile()) {
    throw new ContextUriError(`Target is not a regular file; use ctx_map for directories: ${canonicalUri}`);
  }

  const indexed = getContextFile(db, repo.repo_id, parsed.path);
  const sizeBytes = Number(st.size);
  const mtimeMs = Math.trunc(st.mtimeMs);
  let currentHash: string;
  let sample: Uint8Array | undefined;

  if (indexed && indexed.size_bytes === sizeBytes && indexed.mtime_ms === mtimeMs) {
    currentHash = indexed.sha256;
  } else {
    const hashed = hashFileQuick(absPath);
    currentHash = hashed.sha256;
    sample = hashed.sample;
  }

  const pinnedHash = parsed.hash ?? null;
  const stale = Boolean(pinnedHash && !currentHash.startsWith(pinnedHash));
  const preliminary = classifyFile(parsed.path, sizeBytes, sample);

  // Never dump binary/SQLite/Parquet bytes into LLM context; return metadata + deterministic local path hint.
  if (isOpaqueMetadataOnly(preliminary.kind, preliminary.mime_hint)) {
    return {
      uri: fileUri(repo.repo_id, parsed.path, { hash: currentHash.slice(0, 12) }),
      kind: 'file',
      content: '',
      truncated: false,
      total_bytes: sizeBytes,
      next_offset: null,
      metadata_only: true,
      file_kind: preliminary.kind,
      mime_hint: preliminary.mime_hint,
      size_bytes: sizeBytes,
      pinned_hash: pinnedHash,
      current_hash: currentHash,
      stale,
      local_path: absPath,
      note: 'metadata_only binary/structured file: read directly with deterministic local scripts instead of LLM slicing',
    };
  }

  const lines = resolveLineRange(parsed.lines, options.lineStart, options.lineEnd);
  let disk: {
    content: string;
    total_bytes: number;
    truncated: boolean;
    next_offset: number | null;
    sample: Uint8Array;
  };
  let resolvedLineRange: LineRange | undefined;
  if (lines) {
    const lineDisk = readBoundedDiskLines(absPath, lines, offset, maxBytes);
    disk = lineDisk;
    resolvedLineRange = lineDisk.line_range;
  } else {
    disk = readBoundedDiskSlice(absPath, offset, maxBytes);
  }

  if (looksBinarySample(disk.sample)) {
    return {
      uri: fileUri(repo.repo_id, parsed.path, { hash: currentHash.slice(0, 12) }),
      kind: 'file',
      content: '',
      truncated: false,
      total_bytes: sizeBytes,
      next_offset: null,
      metadata_only: true,
      file_kind: 'binary',
      mime_hint: 'application/octet-stream',
      size_bytes: sizeBytes,
      pinned_hash: pinnedHash,
      current_hash: currentHash,
      stale,
      local_path: absPath,
      note: 'metadata_only binary file: read directly with deterministic tooling instead of LLM slicing',
    };
  }

  return {
    uri: fileUri(repo.repo_id, parsed.path, { hash: currentHash.slice(0, 12), ...(lines ? { lines } : {}) }),
    kind: 'file',
    content: disk.content,
    truncated: disk.truncated,
    total_bytes: disk.total_bytes,
    next_offset: disk.next_offset,
    ...(resolvedLineRange ? { line_range: resolvedLineRange } : {}),
    metadata_only: preliminary.index_mode === 'metadata_only',
    file_kind: preliminary.kind,
    mime_hint: preliminary.mime_hint,
    size_bytes: sizeBytes,
    pinned_hash: pinnedHash,
    current_hash: currentHash,
    stale,
    local_path: absPath,
  };
}

// ---- 4. ctx_search (cross-source) --------------------------------------------------------------------------------

export type CtxSearchOptions = {
  query: string;
  scope?: { repo?: string; session?: string };
  kinds?: readonly ContextSearchKind[];
  sinceCursor?: string | number | null;
  limit?: number;
  ignoreCache?: ContextIgnoreCache;
};

export type CtxSearchResult = {
  cursor: string;
  hits: ContextSearchHit[];
};

/** Unified cross-source search across sessions, chapters, turns, git commits, and project files. */
export function ctxSearch(db: DatabaseSync, options: CtxSearchOptions): CtxSearchResult {
  const limit = clampInt(options.limit, DEFAULT_SEARCH_LIMIT, 1, MAX_SEARCH_LIMIT);
  const scopeSession = normalizeScopeSession(options.scope?.session);
  const ignoreCache = options.ignoreCache ?? new ContextIgnoreCache();

  const rawHits = searchContextIndex(db, {
    query: options.query,
    scopeRepo: options.scope?.repo?.trim() || undefined,
    scopeSession,
    kinds: options.kinds,
    sinceCursor: options.sinceCursor,
    limit: Math.min(MAX_SEARCH_LIMIT, limit + 10),
  });

  // Defense-in-depth runtime `.contextignore` filter on file hits.
  const hits: ContextSearchHit[] = [];
  for (const hit of rawHits) {
    if (hits.length >= limit) break;
    if (hit.kind === 'file' && hit.repo_id) {
      const repo = getContextRepo(db, hit.repo_id);
      if (repo && ignoreCache.get(repo.root_path).isIgnored(hit.title, false)) continue;
    }
    hits.push(hit);
  }

  return {
    cursor: latestContextCursor(db),
    hits,
  };
}

// ---- 5. ctx_resolve & ctx_jump -----------------------------------------------------------------------------------

export type CtxJumpTarget =
  | {
      type: 'paseo_agent_turn';
      server_id: string | null;
      agent_id: string | null;
      workspace_id: string | null;
      session_key: string;
      session_uri: string;
      legacy_address: string;
      turn?: number;
      item?: number;
      chapter?: number;
      match_texts: string[];
    }
  | {
      type: 'workspace_file';
      host_id: string;
      repo_id: string;
      root_path: string;
      rel_path: string;
      abs_path: string;
      file_url: string;
      lines?: LineRange;
      pinned_hash: string | null;
      current_hash: string | null;
      stale: boolean;
      file_kind: string | null;
      index_mode: string | null;
    }
  | {
      type: 'git_commit';
      host_id: string;
      repo_id: string;
      root_path: string;
      sha: string | null;
      rel_path?: string;
      abs_path?: string;
      file_url?: string;
      lines?: LineRange;
      subject: string | null;
      authored_at: string | null;
    };

export type CtxResolveResult = {
  uri: string;
  kind: 'session' | 'git' | 'file';
  exists: boolean;
  ignored?: boolean;
  stale?: boolean;
  target: CtxJumpTarget | null;
};

export type CtxJumpDispatcher = (resolved: CtxResolveResult) => boolean | Promise<boolean>;

export type CtxJumpResult = {
  ok: boolean;
  dispatched: boolean;
  resolved: CtxResolveResult;
};

const AGENT_OBSERVATION_SQL = `SELECT o.external_id AS agentId, s.server_id AS serverId, o.workspace_id AS workspaceId
  FROM session_sources o
  JOIN ingest_sources s USING(source_id)
  JOIN sessions session ON session.key = o.session_key
  WHERE s.kind = 'paseo' AND s.server_id IS NOT NULL AND o.session_key = ?
  ORDER BY (o.source_id = session.content_owner) DESC, o.last_seen DESC, o.external_id
  LIMIT 1`;

/** Pure read-only provenance resolver translating any `ctx://` URI into an actionable Paseo / local jump target. */
export function ctxResolve(
  db: DatabaseSync,
  rawUri: string,
  options?: { ignoreCache?: ContextIgnoreCache; now?: Date },
): CtxResolveResult {
  const parsed = parseContextUri(rawUri);
  const canonicalUri = formatContextUri(parsed);
  const ignoreCache = options?.ignoreCache ?? new ContextIgnoreCache();

  if (parsed.kind === 'session') {
    let resolved;
    try {
      resolved = resolveSession(db, parsed.session);
    } catch {
      return { uri: canonicalUri, kind: 'session', exists: false, target: null };
    }
    const short = resolved.short;
    const obs = db.prepare(AGENT_OBSERVATION_SQL).get(resolved.key) as
      | { agentId: string; serverId: string; workspaceId: string | null }
      | undefined;

    let turn = parsed.turn;
    const matchTexts: string[] = [];

    if (parsed.chapter !== undefined) {
      const ch = db
        .prepare('SELECT turn_start, outcome FROM session_chapters WHERE session_key = ? AND position = ?')
        .get(resolved.key, parsed.chapter) as { turn_start: number; outcome: string } | undefined;
      if (!ch) return { uri: canonicalUri, kind: 'session', exists: false, target: null };
      turn = Number(ch.turn_start);
      const outcome = parseOptionalJson<{ text?: string }>(ch.outcome);
      if (outcome?.text) matchTexts.push(...needlesFromText(outcome.text, 2));
    }

    if (turn !== undefined) {
      const turnExists = db.prepare('SELECT 1 FROM turns WHERE session_key = ? AND n = ?').get(resolved.key, turn);
      if (!turnExists) return { uri: canonicalUri, kind: 'session', exists: false, target: null };

      const itemRows = db
        .prepare(
          `SELECT e.kind, e.text FROM turn_items i
           JOIN source_events e ON e.id = i.latest_event
           WHERE i.session_key = ? AND i.n = ?
           ORDER BY i.first_event ASC`,
        )
        .all(resolved.key, turn) as Array<{ kind: string; text: string | null }>;

      if (parsed.item !== undefined) {
        const picked = itemRows[parsed.item - 1];
        if (!picked) return { uri: canonicalUri, kind: 'session', exists: false, target: null };
        if (picked.text) matchTexts.push(...needlesFromText(picked.text, 3));
      } else {
        const firstMsg = itemRows.find((r) => (r.kind === 'user' || r.kind === 'assistant') && r.text);
        if (firstMsg?.text) matchTexts.push(...needlesFromText(firstMsg.text, 3));
      }
    }

    const normalizedParsed = { ...parsed, session: short };
    const legacy = contextUriToLegacySessionAddress(normalizedParsed) ?? `s:${short}`;
    return {
      uri: formatContextUri(normalizedParsed),
      kind: 'session',
      exists: true,
      target: {
        type: 'paseo_agent_turn',
        server_id: obs?.serverId ?? null,
        agent_id: obs?.agentId ?? null,
        workspace_id: obs?.workspaceId ?? null,
        session_key: resolved.key,
        session_uri: sessionUri(short),
        legacy_address: legacy,
        ...(turn !== undefined ? { turn } : {}),
        ...(parsed.item !== undefined ? { item: parsed.item } : {}),
        ...(parsed.chapter !== undefined ? { chapter: parsed.chapter } : {}),
        match_texts: matchTexts.slice(0, 3),
      },
    };
  }

  if (parsed.kind === 'git') {
    const repo = getContextRepo(db, parsed.repo);
    if (!repo) return { uri: canonicalUri, kind: 'git', exists: false, target: null };
    const ignore = ignoreCache.get(repo.root_path);

    if (parsed.path && ignore.isIgnored(parsed.path, false)) {
      return { uri: canonicalUri, kind: 'git', exists: false, ignored: true, target: null };
    }

    const commit = parsed.sha
      ? (db
          .prepare('SELECT sha, subject, authored_at FROM context_git_commits WHERE repo_id = ? AND sha LIKE ? ORDER BY authored_at DESC LIMIT 1')
          .get(repo.repo_id, `${parsed.sha}%`) as { sha: string; subject: string; authored_at: string } | undefined)
      : undefined;

    if (parsed.sha && !commit) {
      return { uri: canonicalUri, kind: 'git', exists: false, target: null };
    }

    const absPath = parsed.path ? join(repo.root_path, parsed.path) : undefined;
    return {
      uri: commit
        ? gitUri(repo.repo_id, { sha: commit.sha, ...(parsed.path ? { path: parsed.path } : {}), ...(parsed.lines ? { lines: parsed.lines } : {}) })
        : gitUri(repo.repo_id),
      kind: 'git',
      exists: true,
      target: {
        type: 'git_commit',
        host_id: repo.host_id,
        repo_id: repo.repo_id,
        root_path: repo.root_path,
        sha: commit?.sha ?? null,
        ...(parsed.path ? { rel_path: parsed.path } : {}),
        ...(absPath ? { abs_path: absPath, file_url: pathToFileURL(absPath).toString() } : {}),
        ...(parsed.lines ? { lines: parsed.lines } : {}),
        subject: commit?.subject ?? null,
        authored_at: commit?.authored_at ?? null,
      },
    };
  }

  // File target
  const repo = getContextRepo(db, parsed.repo);
  if (!repo) return { uri: canonicalUri, kind: 'file', exists: false, target: null };
  const ignore = ignoreCache.get(repo.root_path);

  if (parsed.path && (ignore.isIgnored(parsed.path, false) || ignore.isIgnored(parsed.path, true))) {
    return { uri: canonicalUri, kind: 'file', exists: false, ignored: true, target: null };
  }

  const relPath = parsed.path ?? '';
  const absPath = relPath ? join(repo.root_path, relPath) : repo.root_path;
  const onDisk = existsSync(absPath);
  const indexed = relPath ? getContextFile(db, repo.repo_id, relPath) : null;
  if (!onDisk && !indexed) {
    return { uri: canonicalUri, kind: 'file', exists: false, target: null };
  }

  let currentHash = indexed?.sha256 ?? null;
  if (onDisk && relPath) {
    try {
      const st = statSync(absPath);
      if (st.isFile() && (!indexed || indexed.size_bytes !== Number(st.size) || indexed.mtime_ms !== Math.trunc(st.mtimeMs))) {
        currentHash = hashFileQuick(absPath).sha256;
      }
    } catch {
      // Keep indexed hash if stat fails.
    }
  }

  const pinnedHash = parsed.hash ?? null;
  const stale = Boolean(pinnedHash && currentHash && !currentHash.startsWith(pinnedHash));

  return {
    uri: relPath
      ? fileUri(repo.repo_id, relPath, {
          ...(currentHash ? { hash: currentHash.slice(0, 12) } : {}),
          ...(parsed.lines ? { lines: parsed.lines } : {}),
        })
      : fileUri(repo.repo_id),
    kind: 'file',
    exists: onDisk,
    stale,
    target: {
      type: 'workspace_file',
      host_id: repo.host_id,
      repo_id: repo.repo_id,
      root_path: repo.root_path,
      rel_path: relPath,
      abs_path: absPath,
      file_url: pathToFileURL(absPath).toString(),
      ...(parsed.lines ? { lines: parsed.lines } : {}),
      pinned_hash: pinnedHash,
      current_hash: currentHash,
      stale,
      file_kind: indexed?.kind ?? null,
      index_mode: indexed?.index_mode ?? null,
    },
  };
}

/** Resolves `rawUri` and, when a Paseo UI jump dispatcher is attached, dispatches an immediate in-app navigation event. */
export async function ctxJump(
  db: DatabaseSync,
  rawUri: string,
  options?: { dispatcher?: CtxJumpDispatcher; ignoreCache?: ContextIgnoreCache; now?: Date },
): Promise<CtxJumpResult> {
  const resolved = ctxResolve(db, rawUri, options);
  if (resolved.ignored) {
    throw new ContextIgnoredError(resolved.uri);
  }
  if (!resolved.exists || !resolved.target) {
    return { ok: false, dispatched: false, resolved };
  }
  const dispatched = options?.dispatcher ? Boolean(await options.dispatcher(resolved)) : false;
  return { ok: true, dispatched, resolved };
}
