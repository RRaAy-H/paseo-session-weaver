import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync, watch, type FSWatcher } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

import { transaction } from '../server/db.ts';
import { appendContextEvent } from './events.ts';
import {
  BINARY_PROBE_BYTES,
  classifyFile,
  type ContextFileIndexMode,
  type ContextFileKind,
} from './file-classifier.ts';
import { CONTEXT_IGNORE_FILENAME, ContextIgnoreCache, type ContextIgnoreMatcher } from './ignore.ts';
import { enforceIgnoreOnIndexedCommits, indexRepoGit, type ContextRepoRow } from './repo-indexer.ts';
import { deleteContextSearchDoc, upsertContextSearchDoc } from './search-index.ts';
import { fileUri } from './uri.ts';

// Project files & artifacts indexer (Source ③) for Session Weaver Layer 1.
// Enforces two non-negotiable guardrails at L0:
//   1. Physical `.contextignore` zero-leakage: blocked directories are pruned before readdir; blocked files are never
//      opened, hashed, stored, or broadcast. Newly-ignored previously-indexed files are hard-deleted immediately.
//   2. Smart abstraction boundary: large structured files (e.g. SQLite, Parquet, >64 KB JSON/CSV) and binaries are
//      stream-hashed with constant memory (64 KB chunks), indexed as `metadata_only` (NEVER read into FTS body or LLM),
//      and still broadcast `context.file.changed` so project-layer deterministic scripts react immediately.

const HASH_CHUNK_BYTES = 64 * 1024;
const MAX_FTS_FILE_BYTES = 32 * 1024;
const DEFAULT_MAX_FILES_PER_REPO = 20_000;
const DEFAULT_WATCH_DEBOUNCE_MS = 1_500;

export type ContextFileRow = {
  repo_id: string;
  rel_path: string;
  kind: ContextFileKind;
  index_mode: ContextFileIndexMode;
  sha256: string;
  size_bytes: number;
  mtime_ms: number;
  mime_hint: string | null;
  summary_l1: string | null;
  summary_hash: string | null;
  indexed_at: string;
  deleted_at: string | null;
};

export type ScanRepoFilesOptions = {
  ignoreCache?: ContextIgnoreCache;
  extraIgnorePatterns?: readonly string[];
  structuredThresholdBytes?: number;
  textMaxBytes?: number;
  maxFiles?: number;
  now?: Date;
  /** Emit `context.file.changed` events (defaults to `true`; can be set `false` for silent cold bootstrap if desired). */
  emitEvents?: boolean;
};

export type ScanRepoFilesResult = {
  repo_id: string;
  scanned: number;
  created: number;
  modified: number;
  deleted: number;
  purged_ignored: number;
  metadata_only: number;
  abstracted: number;
  skipped?: 'disabled' | 'missing_root';
};

type ExistingFileRecord = {
  rel_path: string;
  kind: ContextFileKind;
  index_mode: ContextFileIndexMode;
  sha256: string;
  size_bytes: number;
  mtime_ms: number;
  deleted_at: string | null;
};

/**
 * Computes SHA-256 of a file using fixed 64 KB chunks (constant RAM even on gigabyte SQLite databases) while capturing
 * a small leading sample for binary detection and optional UTF-8 text preview for FTS5 indexing.
 */
function hashAndSampleFile(
  absPath: string,
  captureTextBytes: number,
): { sha256: string; sample: Uint8Array; textBytes: Buffer } {
  const hash = createHash('sha256');
  const chunk = Buffer.allocUnsafe(HASH_CHUNK_BYTES);
  const sampleChunks: Buffer[] = [];
  let sampleLen = 0;
  const textChunks: Buffer[] = [];
  let textLen = 0;

  const fd = openSync(absPath, 'r');
  try {
    for (;;) {
      const read = readSync(fd, chunk, 0, chunk.length, null);
      if (read <= 0) break;
      const view = chunk.subarray(0, read);
      hash.update(view);

      if (sampleLen < BINARY_PROBE_BYTES) {
        const take = Math.min(read, BINARY_PROBE_BYTES - sampleLen);
        sampleChunks.push(Buffer.from(view.subarray(0, take)));
        sampleLen += take;
      }
      if (captureTextBytes > 0 && textLen < captureTextBytes) {
        const take = Math.min(read, captureTextBytes - textLen);
        textChunks.push(Buffer.from(view.subarray(0, take)));
        textLen += take;
      }
    }
  } finally {
    closeSync(fd);
  }

  return {
    sha256: hash.digest('hex'),
    sample: sampleChunks.length === 1 ? sampleChunks[0]! : Buffer.concat(sampleChunks, sampleLen),
    textBytes: textChunks.length === 1 ? textChunks[0]! : Buffer.concat(textChunks, textLen),
  };
}

/**
 * Incrementally scans a repository's files into `context_files`, `context_search_index`, and `context_events`.
 * Never follows symlinks (prevents escaping repository root).
 */
export function scanRepoFiles(
  db: DatabaseSync,
  repo: ContextRepoRow,
  options: ScanRepoFilesOptions = {},
): ScanRepoFilesResult {
  if (!repo.enabled) {
    return {
      repo_id: repo.repo_id,
      scanned: 0,
      created: 0,
      modified: 0,
      deleted: 0,
      purged_ignored: 0,
      metadata_only: 0,
      abstracted: 0,
      skipped: 'disabled',
    };
  }
  if (!existsSync(repo.root_path)) {
    return {
      repo_id: repo.repo_id,
      scanned: 0,
      created: 0,
      modified: 0,
      deleted: 0,
      purged_ignored: 0,
      metadata_only: 0,
      abstracted: 0,
      skipped: 'missing_root',
    };
  }

  const nowIso = (options.now ?? new Date()).toISOString();
  const ignoreCache = options.ignoreCache ?? new ContextIgnoreCache();
  const ignore = ignoreCache.get(repo.root_path, options.extraIgnorePatterns);
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES_PER_REPO;
  const emitEvents = options.emitEvents ?? true;

  const existingRows = db
    .prepare(
      `SELECT rel_path, kind, index_mode, sha256, size_bytes, mtime_ms, deleted_at
       FROM context_files WHERE repo_id = ?`,
    )
    .all(repo.repo_id) as ExistingFileRecord[];
  const existingMap = new Map<string, ExistingFileRecord>(existingRows.map((r) => [r.rel_path, r]));

  const seenPaths = new Set<string>();
  const pendingWrites: Array<{
    relPath: string;
    kind: ContextFileKind;
    indexMode: ContextFileIndexMode;
    sha256: string;
    sizeBytes: number;
    mtimeMs: number;
    mimeHint: string;
    change: 'created' | 'modified';
    searchBody: string;
  }> = [];

  let scanned = 0;
  let metadataOnlyCount = 0;
  let abstractedCount = 0;

  const walk = (absDir: string, relPrefix: string): void => {
    if (scanned >= maxFiles) return;
    let entries;
    try {
      entries = readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (scanned >= maxFiles) return;
      if (entry.isSymbolicLink()) continue;
      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const absPath = join(absDir, entry.name);

      if (entry.isDirectory()) {
        // Physical L0 prune: never descend into `.contextignore`-blocked directories.
        if (ignore.isIgnored(relPath, true)) continue;
        walk(absPath, relPath);
        continue;
      }

      if (!entry.isFile()) continue;
      // Physical L0 guard: never stat, open, or hash ignored files.
      if (ignore.isIgnored(relPath, false)) continue;

      let st;
      try {
        st = statSync(absPath);
      } catch {
        continue;
      }
      if (!st.isFile()) continue;

      seenPaths.add(relPath);
      scanned += 1;
      const mtimeMs = Math.trunc(st.mtimeMs);
      const sizeBytes = Number(st.size);
      const prior = existingMap.get(relPath);

      if (prior && prior.deleted_at === null && prior.mtime_ms === mtimeMs && prior.size_bytes === sizeBytes) {
        if (prior.index_mode === 'metadata_only') metadataOnlyCount += 1;
        else abstractedCount += 1;
        continue;
      }

      // Pre-classify by extension & size so huge structured/binary files never capture UTF-8 FTS text buffers.
      const preliminary = classifyFile(relPath, sizeBytes, undefined, {
        structuredThresholdBytes: options.structuredThresholdBytes,
        textMaxBytes: options.textMaxBytes,
      });
      const captureBytes = preliminary.index_mode === 'abstracted' ? Math.min(sizeBytes, MAX_FTS_FILE_BYTES) : 0;

      let hashed;
      try {
        hashed = hashAndSampleFile(absPath, captureBytes);
      } catch {
        continue;
      }

      const finalClass = classifyFile(relPath, sizeBytes, hashed.sample, {
        structuredThresholdBytes: options.structuredThresholdBytes,
        textMaxBytes: options.textMaxBytes,
      });

      if (finalClass.index_mode === 'metadata_only') metadataOnlyCount += 1;
      else abstractedCount += 1;

      // If mtime changed (e.g. `touch`) but content hash & classification are identical, refresh mtime quietly without event noise.
      if (
        prior
        && prior.deleted_at === null
        && prior.sha256 === hashed.sha256
        && prior.index_mode === finalClass.index_mode
        && prior.kind === finalClass.kind
      ) {
        db.prepare('UPDATE context_files SET mtime_ms = ?, indexed_at = ? WHERE repo_id = ? AND rel_path = ?')
          .run(mtimeMs, nowIso, repo.repo_id, relPath);
        continue;
      }

      const searchBody = finalClass.index_mode === 'abstracted'
        ? hashed.textBytes.toString('utf8')
        : `metadata_only ${finalClass.kind} ${finalClass.mime_hint} ${relPath}`;

      pendingWrites.push({
        relPath,
        kind: finalClass.kind,
        indexMode: finalClass.index_mode,
        sha256: hashed.sha256,
        sizeBytes,
        mtimeMs,
        mimeHint: finalClass.mime_hint,
        change: !prior || prior.deleted_at !== null ? 'created' : 'modified',
        searchBody,
      });
    }
  };

  walk(repo.root_path, '');

  const toPurgeIgnored: string[] = [];
  const toMarkDeleted: ExistingFileRecord[] = [];

  for (const row of existingRows) {
    if (seenPaths.has(row.rel_path)) continue;
    if (ignore.isIgnored(row.rel_path, false)) {
      toPurgeIgnored.push(row.rel_path);
    } else if (row.deleted_at === null) {
      toMarkDeleted.push(row);
    }
  }

  let created = 0;
  let modified = 0;

  transaction(db, () => {
    const upsertFile = db.prepare(
      `INSERT INTO context_files
         (repo_id, rel_path, kind, index_mode, sha256, size_bytes, mtime_ms, mime_hint, summary_l1, summary_hash, indexed_at, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL)
       ON CONFLICT(repo_id, rel_path) DO UPDATE SET
         kind = excluded.kind,
         index_mode = excluded.index_mode,
         sha256 = excluded.sha256,
         size_bytes = excluded.size_bytes,
         mtime_ms = excluded.mtime_ms,
         mime_hint = excluded.mime_hint,
         summary_l1 = CASE WHEN context_files.summary_hash = excluded.sha256 THEN context_files.summary_l1 ELSE NULL END,
         summary_hash = CASE WHEN context_files.summary_hash = excluded.sha256 THEN context_files.summary_hash ELSE NULL END,
         indexed_at = excluded.indexed_at,
         deleted_at = NULL`,
    );

    for (const item of pendingWrites) {
      upsertFile.run(
        repo.repo_id,
        item.relPath,
        item.kind,
        item.indexMode,
        item.sha256,
        item.sizeBytes,
        item.mtimeMs,
        item.mimeHint,
        nowIso,
      );

      if (item.change === 'created') created += 1;
      else modified += 1;

      const shortHash = item.sha256.slice(0, 12);
      const uri = fileUri(repo.repo_id, item.relPath, { hash: shortHash });
      let seq = 0;
      if (emitEvents) {
        const ev = appendContextEvent(db, {
          kind: 'context.file.changed',
          uri,
          scopeRepo: repo.repo_id,
          ts: nowIso,
          payload: {
            repo_id: repo.repo_id,
            rel_path: item.relPath,
            change: item.change,
            kind: item.kind,
            index_mode: item.indexMode,
            sha256: item.sha256,
            size_bytes: item.sizeBytes,
            mtime_ms: item.mtimeMs,
          },
        });
        seq = ev.seq;
      }

      upsertContextSearchDoc(db, {
        docKey: `file:${repo.repo_id}:${item.relPath}`,
        uri,
        kind: 'file',
        scopeRepo: repo.repo_id,
        seq,
        ts: nowIso,
        title: item.relPath,
        body: item.searchBody,
      });
    }

    // Hard-delete newly `.contextignore`-blocked rows so zero blocked metadata or text remains in SQLite/FTS5.
    const hardDelete = db.prepare('DELETE FROM context_files WHERE repo_id = ? AND rel_path = ?');
    for (const relPath of toPurgeIgnored) {
      hardDelete.run(repo.repo_id, relPath);
      deleteContextSearchDoc(db, `file:${repo.repo_id}:${relPath}`);
    }

    const markDeleted = db.prepare('UPDATE context_files SET deleted_at = ?, indexed_at = ? WHERE repo_id = ? AND rel_path = ?');
    for (const prior of toMarkDeleted) {
      markDeleted.run(nowIso, nowIso, repo.repo_id, prior.rel_path);
      deleteContextSearchDoc(db, `file:${repo.repo_id}:${prior.rel_path}`);
      if (emitEvents) {
        appendContextEvent(db, {
          kind: 'context.file.changed',
          uri: fileUri(repo.repo_id, prior.rel_path),
          scopeRepo: repo.repo_id,
          ts: nowIso,
          payload: {
            repo_id: repo.repo_id,
            rel_path: prior.rel_path,
            change: 'deleted',
            kind: prior.kind,
            index_mode: prior.index_mode,
            sha256: prior.sha256,
            size_bytes: prior.size_bytes,
            mtime_ms: prior.mtime_ms,
          },
        });
      }
    }

    db.prepare('UPDATE context_repos SET last_scanned_at = ?, updated_at = ? WHERE repo_id = ?')
      .run(nowIso, nowIso, repo.repo_id);
  });

  // Also purge any previously indexed git commit file references matching newly updated `.contextignore` rules.
  if (toPurgeIgnored.length > 0) {
    enforceIgnoreOnIndexedCommits(db, repo, ignore);
  }

  return {
    repo_id: repo.repo_id,
    scanned,
    created,
    modified,
    deleted: toMarkDeleted.length,
    purged_ignored: toPurgeIgnored.length,
    metadata_only: metadataOnlyCount,
    abstracted: abstractedCount,
  };
}

/**
 * Watches a local repository directory with debounced incremental file & git reconciliation.
 * Automatically handles `.contextignore` edits by invalidating the ignore cache and purging newly blocked paths.
 */
export class ContextRepoWatcher {
  private readonly db: DatabaseSync;
  private readonly repo: ContextRepoRow;
  private readonly ignoreCache: ContextIgnoreCache;
  private readonly debounceMs: number;
  private readonly log?: (line: string) => void;
  private watcher: FSWatcher | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private dirtyGit = false;
  private dirtyFiles = false;
  private running = false;
  private stopped = false;

  constructor(
    db: DatabaseSync,
    repo: ContextRepoRow,
    options?: {
      ignoreCache?: ContextIgnoreCache;
      debounceMs?: number;
      log?: (line: string) => void;
    },
  ) {
    this.db = db;
    this.repo = repo;
    this.ignoreCache = options?.ignoreCache ?? new ContextIgnoreCache();
    this.debounceMs = options?.debounceMs ?? DEFAULT_WATCH_DEBOUNCE_MS;
    this.log = options?.log;
  }

  start(): boolean {
    if (this.watcher || this.stopped || !this.repo.enabled || !existsSync(this.repo.root_path)) return false;
    try {
      this.watcher = watch(this.repo.root_path, { recursive: true }, (_eventType, filename) => {
        if (this.stopped) return;
        const name = typeof filename === 'string' ? filename.replace(/\\/g, '/') : '';
        if (name === CONTEXT_IGNORE_FILENAME) {
          this.ignoreCache.invalidate(this.repo.root_path);
          this.dirtyFiles = true;
          this.dirtyGit = true;
          this.schedule();
          return;
        }
        if (name === '.git' || name.startsWith('.git/')) {
          // Only react to HEAD/refs/index transitions, not ephemeral `.git/objects/` lock noise.
          if (/^\.git\/(?:HEAD|index|refs\/|COMMIT_EDITMSG|MERGE_HEAD)/.test(name)) {
            this.dirtyGit = true;
            this.schedule();
          }
          return;
        }
        const ignore = this.ignoreCache.get(this.repo.root_path);
        if (name && ignore.isIgnored(name, false)) return;
        this.dirtyFiles = true;
        this.schedule();
      });
      this.watcher.on('error', (err) => {
        this.log?.(`context-watcher [${this.repo.repo_id}]: ${(err as Error).message}`);
      });
      return true;
    } catch (err) {
      this.log?.(`context-watcher [${this.repo.repo_id}] unavailable (falling back to polling): ${(err as Error).message}`);
      return false;
    }
  }

  private schedule(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, this.debounceMs);
  }

  async flush(): Promise<void> {
    if (this.stopped || this.running) return;
    const runFiles = this.dirtyFiles;
    const runGit = this.dirtyGit;
    this.dirtyFiles = false;
    this.dirtyGit = false;
    if (!runFiles && !runGit) return;

    this.running = true;
    try {
      if (runFiles) {
        scanRepoFiles(this.db, this.repo, { ignoreCache: this.ignoreCache });
      }
      if (runGit) {
        await indexRepoGit(this.db, this.repo, { ignoreCache: this.ignoreCache });
      }
    } catch (err) {
      this.log?.(`context-watcher [${this.repo.repo_id}] reconcile failed: ${(err as Error).message}`);
    } finally {
      this.running = false;
      if (!this.stopped && (this.dirtyFiles || this.dirtyGit)) {
        this.schedule();
      }
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
    }
  }
}

/** Looks up one file's indexed row (`null` when missing or deleted unless `includeDeleted` is true). */
export function getContextFile(
  db: DatabaseSync,
  repoId: string,
  relPath: string,
  options?: { includeDeleted?: boolean },
): ContextFileRow | null {
  const row = db
    .prepare(
      `SELECT repo_id, rel_path, kind, index_mode, sha256, size_bytes, mtime_ms, mime_hint,
              summary_l1, summary_hash, indexed_at, deleted_at
       FROM context_files
       WHERE repo_id = ? AND rel_path = ?${options?.includeDeleted ? '' : ' AND deleted_at IS NULL'}`,
    )
    .get(repoId, relPath) as ContextFileRow | undefined;
  return row ?? null;
}

/** Evaluates `.contextignore` for `repo` (helper shared by `ctx_slice`/`ctx_resolve` runtime guard). */
export function repoIgnoreMatcher(
  repo: Pick<ContextRepoRow, 'root_path'>,
  cache?: ContextIgnoreCache,
): ContextIgnoreMatcher {
  return (cache ?? new ContextIgnoreCache()).get(repo.root_path);
}
