import type { DatabaseSync } from 'node:sqlite';
import { transaction } from '../server/db.ts';
import { parseContextCursor } from './events.ts';

// Domain-pure FTS5 trigram search index across all three raw/abstracted context sources (`session`, `chapter`, `turn`,
// `git`, `file`). Backed by `context_search_docs` (metadata & B-tree scope/cursor filters) paired 1:1 by `doc_id` with
// `context_search_index` (trigram FTS5). Completely isolated from legacy `pm_*` `search_index`.

export const CONTEXT_SEARCH_KINDS = ['session', 'chapter', 'turn', 'git', 'file'] as const;
export type ContextSearchKind = (typeof CONTEXT_SEARCH_KINDS)[number];

export type UpsertContextSearchDocInput = {
  docKey: string;
  uri: string;
  kind: ContextSearchKind;
  scopeRepo?: string | null;
  scopeSession?: string | null;
  seq?: number;
  ts: string;
  title: string;
  body: string;
};

export type ContextSearchQuery = {
  query: string;
  scopeRepo?: string | null;
  scopeSession?: string | null;
  kinds?: readonly ContextSearchKind[];
  sinceCursor?: string | number | null;
  limit?: number;
};

export type ContextSearchHit = {
  uri: string;
  kind: ContextSearchKind;
  title: string;
  snippet: string;
  score: number;
  ts: string;
  repo_id: string | null;
  session_uri: string | null;
};

/** Max characters indexed per document body to keep the FTS5 index lean and bounded. */
const MAX_INDEXED_BODY_CHARS = 32_768;
const MAX_INDEXED_TITLE_CHARS = 512;
const DEFAULT_SEARCH_LIMIT = 20;
const MAX_SEARCH_LIMIT = 50;

function runInTx<T>(db: DatabaseSync, fn: () => T): T {
  return db.isTransaction ? fn() : transaction(db, fn);
}

/** Inserts or updates one searchable context document in both `context_search_docs` and `context_search_index`. */
export function upsertContextSearchDoc(db: DatabaseSync, doc: UpsertContextSearchDocInput): void {
  const title = doc.title.slice(0, MAX_INDEXED_TITLE_CHARS);
  const body = doc.body.slice(0, MAX_INDEXED_BODY_CHARS);
  const scopeRepo = doc.scopeRepo ?? null;
  const scopeSession = doc.scopeSession ?? null;
  const seq = doc.seq ?? 0;

  runInTx(db, () => {
    const existing = db
      .prepare('SELECT doc_id FROM context_search_docs WHERE doc_key = ?')
      .get(doc.docKey) as { doc_id: number } | undefined;

    let docId: number;
    if (existing) {
      docId = Number(existing.doc_id);
      db.prepare(
        `UPDATE context_search_docs
         SET uri = ?, kind = ?, scope_repo = ?, scope_session = ?, seq = ?, ts = ?, title = ?
         WHERE doc_id = ?`,
      ).run(doc.uri, doc.kind, scopeRepo, scopeSession, seq, doc.ts, title, docId);
      db.prepare('DELETE FROM context_search_index WHERE rowid = ?').run(docId);
    } else {
      const { lastInsertRowid } = db
        .prepare(
          `INSERT INTO context_search_docs (doc_key, uri, kind, scope_repo, scope_session, seq, ts, title)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(doc.docKey, doc.uri, doc.kind, scopeRepo, scopeSession, seq, doc.ts, title);
      docId = Number(lastInsertRowid);
    }

    db.prepare('INSERT INTO context_search_index (rowid, title, body) VALUES (?, ?, ?)').run(docId, title, body);
  });
}

/** Deletes one document by its stable `docKey`. */
export function deleteContextSearchDoc(db: DatabaseSync, docKey: string): void {
  runInTx(db, () => {
    const existing = db
      .prepare('SELECT doc_id FROM context_search_docs WHERE doc_key = ?')
      .get(docKey) as { doc_id: number } | undefined;
    if (!existing) return;
    db.prepare('DELETE FROM context_search_index WHERE rowid = ?').run(existing.doc_id);
    db.prepare('DELETE FROM context_search_docs WHERE doc_id = ?').run(existing.doc_id);
  });
}

/** Deletes all search documents matching a `docKey` prefix (e.g. when re-weaving chapters or removing a repo). */
export function deleteContextSearchDocsByPrefix(db: DatabaseSync, prefix: string): void {
  runInTx(db, () => {
    const rows = db
      .prepare('SELECT doc_id FROM context_search_docs WHERE doc_key >= ? AND doc_key < ?')
      .all(prefix, `${prefix}\uffff`) as Array<{ doc_id: number }>;
    if (rows.length === 0) return;
    const delFts = db.prepare('DELETE FROM context_search_index WHERE rowid = ?');
    const delDoc = db.prepare('DELETE FROM context_search_docs WHERE doc_id = ?');
    for (const row of rows) {
      delFts.run(row.doc_id);
      delDoc.run(row.doc_id);
    }
  });
}

/** Builds a safe FTS5 MATCH expression by quoting each whitespace-separated term (prevents syntax injection). */
function toFtsQuery(raw: string): string {
  const terms = raw
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/"/g, '""'))
    .filter((t) => t.length > 0);
  if (terms.length === 0) return '';
  return terms.map((t) => `"${t}"`).join(' AND ');
}

function clampSnippet(text: string, maxChars = 240): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > maxChars ? `${clean.slice(0, maxChars - 1).trimEnd()}…` : clean;
}

/**
 * Searches across all indexed context sources (`session`, `chapter`, `turn`, `git`, `file`).
 * Falls back to `LIKE` substring matching when the query is shorter than 3 characters (SQLite FTS5 trigram minimum).
 */
export function searchContextIndex(db: DatabaseSync, input: ContextSearchQuery): ContextSearchHit[] {
  const trimmed = input.query.trim();
  if (trimmed === '') return [];
  const limit = Math.max(1, Math.min(MAX_SEARCH_LIMIT, input.limit ?? DEFAULT_SEARCH_LIMIT));
  const sinceSeq = parseContextCursor(input.sinceCursor);

  const filterClauses: string[] = [];
  const filterParams: Array<string | number> = [];

  if (input.scopeRepo) {
    filterClauses.push('d.scope_repo = ?');
    filterParams.push(input.scopeRepo);
  }
  if (input.scopeSession) {
    filterClauses.push('d.scope_session = ?');
    filterParams.push(input.scopeSession);
  }
  if (input.kinds && input.kinds.length > 0) {
    filterClauses.push(`d.kind IN (${input.kinds.map(() => '?').join(', ')})`);
    filterParams.push(...input.kinds);
  }
  if (sinceSeq > 0) {
    filterClauses.push('d.seq > ?');
    filterParams.push(sinceSeq);
  }

  const extraWhere = filterClauses.length > 0 ? ` AND ${filterClauses.join(' AND ')}` : '';
  const terms = trimmed.split(/\s+/).filter(Boolean);
  const canUseTrigram = terms.every((t) => t.length >= 3);

  if (canUseTrigram) {
    const ftsExpr = toFtsQuery(trimmed);
    const rows = db
      .prepare(
        `SELECT d.uri, d.kind, d.title, d.ts, d.scope_repo, d.scope_session,
                snippet(context_search_index, 1, '', '', '…', 24) AS body_snippet,
                snippet(context_search_index, 0, '', '', '…', 12) AS title_snippet,
                bm25(context_search_index, 2.0, 1.0) AS rank
         FROM context_search_index
         JOIN context_search_docs d ON d.doc_id = context_search_index.rowid
         WHERE context_search_index MATCH ?${extraWhere}
         ORDER BY rank ASC, d.ts DESC
         LIMIT ?`,
      )
      .all(ftsExpr, ...filterParams, limit) as Array<{
        uri: string;
        kind: string;
        title: string;
        ts: string;
        scope_repo: string | null;
        scope_session: string | null;
        body_snippet: string | null;
        title_snippet: string | null;
        rank: number;
      }>;

    return rows.map((row) => ({
      uri: row.uri,
      kind: row.kind as ContextSearchKind,
      title: row.title,
      snippet: clampSnippet(row.body_snippet || row.title_snippet || row.title),
      // Convert SQLite bm25 (more negative = better) into a positive relevance score where larger is better.
      score: Math.max(0.001, Math.round((-Number(row.rank || 0) + 1) * 1000) / 1000),
      ts: row.ts,
      repo_id: row.scope_repo,
      session_uri: row.scope_session,
    }));
  }

  // Fallback for 1–2 character queries (e.g. CJK 2-char keywords like "权限" or short identifiers like "db").
  const likeClauses = terms.map(() => '(f.title LIKE ? ESCAPE \'\\\' OR f.body LIKE ? ESCAPE \'\\\')');
  const likeParams: string[] = [];
  for (const t of terms) {
    const escaped = `%${t.replace(/[\\%_]/g, '\\$&')}%`;
    likeParams.push(escaped, escaped);
  }
  const rows = db
    .prepare(
      `SELECT d.uri, d.kind, d.title, d.ts, d.scope_repo, d.scope_session, f.body
       FROM context_search_docs d
       JOIN context_search_index f ON f.rowid = d.doc_id
       WHERE ${likeClauses.join(' AND ')}${extraWhere}
       ORDER BY d.ts DESC
       LIMIT ?`,
    )
    .all(...likeParams, ...filterParams, limit) as Array<{
      uri: string;
      kind: string;
      title: string;
      ts: string;
      scope_repo: string | null;
      scope_session: string | null;
      body: string;
    }>;

  const firstLower = terms[0]!.toLowerCase();
  return rows.map((row) => {
    const idx = row.body.toLowerCase().indexOf(firstLower);
    const slice = idx >= 0
      ? row.body.slice(Math.max(0, idx - 60), idx + 180)
      : row.body.slice(0, 200);
    return {
      uri: row.uri,
      kind: row.kind as ContextSearchKind,
      title: row.title,
      snippet: clampSnippet(slice || row.title),
      score: 1,
      ts: row.ts,
      repo_id: row.scope_repo,
      session_uri: row.scope_session,
    };
  });
}
