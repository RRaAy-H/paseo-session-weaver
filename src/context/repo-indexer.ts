import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';

import type { DomainDeps } from '../domain/types.ts';
import { transaction } from '../server/db.ts';
import { parseBranchLine } from '../shared/workspace.ts';
import { recordRun, type LlmCall, type LlmRunner } from '../understand/llm.ts';
import { appendContextEvent } from './events.ts';
import { classifyFile } from './file-classifier.ts';
import { ContextIgnoreCache, type ContextIgnoreMatcher } from './ignore.ts';
import { deleteContextSearchDocsByPrefix, upsertContextSearchDoc } from './search-index.ts';
import { gitUri, normalizeRelativeContextPath } from './uri.ts';

// Strictly read-only Git repository indexer (Source ②) for Session Weaver Layer 1.
// Uses `execFile('git', ...)` with `GIT_OPTIONAL_LOCKS=0` (never mutates the working tree or index, never invokes a
// shell). Physically strips `.contextignore`-blocked paths before storing commit files, indexing search terms, or
// requesting optional L1 semantic commit summaries.

const execFileAsync = promisify(execFile);

const GIT_TIMEOUT_MS = 10_000;
const GIT_MAX_BUFFER = 4 * 1024 * 1024;
const DEFAULT_MAX_COMMITS = 50;
const MAX_COMMIT_SUMMARY_DIFF_BYTES = 12_000;
const COMMIT_SUMMARY_TIMEOUT_MS = 30_000;

export type ContextRepoRow = {
  repo_id: string;
  host_id: string;
  root_path: string;
  remote_url: string | null;
  default_branch: string | null;
  branch: string | null;
  head_sha: string | null;
  ahead: number | null;
  behind: number | null;
  dirty_count: number;
  enabled: boolean;
  last_scanned_at: string | null;
  updated_at: string;
};

export type IndexedCommitFile = {
  rel_path: string;
  status: string;
  additions: number | null;
  deletions: number | null;
  index_mode: 'abstracted' | 'metadata_only';
};

export type IndexRepoGitResult = {
  repo: ContextRepoRow;
  new_commits: number;
  redacted_files: number;
  skipped?: 'disabled' | 'missing_root';
};

export type CommitSummaryResult =
  | { status: 'summarized'; summary: string }
  | { status: 'skipped'; reason: string }
  | { status: 'failed'; message: string };

async function runGit(cwd: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-C', cwd, ...args], {
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: GIT_MAX_BUFFER,
    env: {
      ...process.env,
      GIT_OPTIONAL_LOCKS: '0',
      GIT_TERMINAL_PROMPT: '0',
      LC_ALL: 'C',
    },
  });
  return stdout;
}

/** Strips embedded credentials (e.g. `https://token@github.com/...`) from a git remote URL before persisting. */
export function sanitizeRemoteUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) {
      parsed.username = '';
      parsed.password = '';
    }
    return parsed.toString();
  } catch {
    // SCP-style git URLs like `git@github.com:org/repo.git` carry no secret token.
    return trimmed.slice(0, 500);
  }
}

function slugifyRepoName(rootPath: string): string {
  const raw = basename(rootPath).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[._-]+|[._-]+$/g, '');
  const clean = raw.replace(/\.\.+/g, '.').slice(0, 100);
  return clean && /^[a-z0-9]/.test(clean) ? clean : 'repo';
}

function rowToRepo(row: {
  repo_id: string;
  host_id: string;
  root_path: string;
  remote_url: string | null;
  default_branch: string | null;
  branch: string | null;
  head_sha: string | null;
  ahead: number | null;
  behind: number | null;
  dirty_count: number;
  enabled: number;
  last_scanned_at: string | null;
  updated_at: string;
}): ContextRepoRow {
  return {
    ...row,
    dirty_count: Number(row.dirty_count),
    enabled: Number(row.enabled) === 1,
  };
}

function canonicalPath(pathStr: string): string {
  try {
    return realpathSync(pathStr);
  } catch {
    return resolve(pathStr);
  }
}

/** Resolves the git repository root containing `dir`, or `null` when `dir` is not inside a git repository. */
export async function resolveGitRoot(dir: string): Promise<string | null> {
  if (!dir || !existsSync(dir)) return null;
  try {
    const out = (await runGit(dir, ['rev-parse', '--show-toplevel'])).trim();
    return out ? canonicalPath(out) : null;
  } catch {
    return null;
  }
}

export function getContextRepo(db: DatabaseSync, repoId: string): ContextRepoRow | null {
  const row = db
    .prepare(
      `SELECT repo_id, host_id, root_path, remote_url, default_branch, branch, head_sha, ahead, behind,
              dirty_count, enabled, last_scanned_at, updated_at
       FROM context_repos WHERE repo_id = ?`,
    )
    .get(repoId) as Parameters<typeof rowToRepo>[0] | undefined;
  return row ? rowToRepo(row) : null;
}

export function getContextRepoByPath(db: DatabaseSync, hostId: string, rootPath: string): ContextRepoRow | null {
  const row = db
    .prepare(
      `SELECT repo_id, host_id, root_path, remote_url, default_branch, branch, head_sha, ahead, behind,
              dirty_count, enabled, last_scanned_at, updated_at
       FROM context_repos WHERE host_id = ? AND root_path = ?`,
    )
    .get(hostId, canonicalPath(rootPath)) as Parameters<typeof rowToRepo>[0] | undefined;
  return row ? rowToRepo(row) : null;
}

export function listContextRepos(db: DatabaseSync, options?: { hostId?: string; onlyEnabled?: boolean }): ContextRepoRow[] {
  const clauses: string[] = [];
  const params: Array<string | number> = [];
  if (options?.hostId) {
    clauses.push('host_id = ?');
    params.push(options.hostId);
  }
  if (options?.onlyEnabled) {
    clauses.push('enabled = 1');
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db
    .prepare(
      `SELECT repo_id, host_id, root_path, remote_url, default_branch, branch, head_sha, ahead, behind,
              dirty_count, enabled, last_scanned_at, updated_at
       FROM context_repos ${where}
       ORDER BY updated_at DESC, repo_id ASC`,
    )
    .all(...params) as Array<Parameters<typeof rowToRepo>[0]>;
  return rows.map(rowToRepo);
}

/** Enables or disables indexing for a repository without deleting its registration row. */
export function setContextRepoEnabled(db: DatabaseSync, repoId: string, enabled: boolean, now = new Date()): boolean {
  const result = db
    .prepare('UPDATE context_repos SET enabled = ?, updated_at = ? WHERE repo_id = ?')
    .run(enabled ? 1 : 0, now.toISOString(), repoId);
  return Number(result.changes) > 0;
}

/**
 * Registers (or looks up) a git repository in `context_repos` with a stable, collision-free `repo_id`.
 * When the directory is not a git repository and `requireGit` is true (default), returns `null`.
 */
export async function registerContextRepo(
  db: DatabaseSync,
  input: {
    hostId: string;
    path: string;
    now?: Date;
    requireGit?: boolean;
    enabled?: boolean;
  },
): Promise<ContextRepoRow | null> {
  const nowIso = (input.now ?? new Date()).toISOString();
  const gitRoot = await resolveGitRoot(input.path);
  if (!gitRoot && (input.requireGit ?? true)) return null;
  const rootPath = gitRoot ?? canonicalPath(input.path);

  const existing = getContextRepoByPath(db, input.hostId, rootPath);
  if (existing) return existing;

  const baseSlug = slugifyRepoName(rootPath);
  const hashSuffix = createHash('sha256').update(`${input.hostId}:${rootPath}`).digest('hex').slice(0, 4);

  let repoId = baseSlug;
  let attempt = 0;
  while (db.prepare('SELECT 1 FROM context_repos WHERE repo_id = ?').get(repoId)) {
    attempt += 1;
    repoId = attempt === 1 ? `${baseSlug}-${hashSuffix}` : `${baseSlug}-${hashSuffix}-${attempt}`;
  }

  let remoteUrl: string | null = null;
  let defaultBranch: string | null = null;
  if (gitRoot) {
    remoteUrl = sanitizeRemoteUrl(await runGit(gitRoot, ['remote', 'get-url', 'origin']).catch(() => ''));
    const symRef = (await runGit(gitRoot, ['symbolic-ref', 'refs/remotes/origin/HEAD']).catch(() => '')).trim();
    if (symRef.startsWith('refs/remotes/origin/')) {
      defaultBranch = symRef.slice('refs/remotes/origin/'.length);
    }
  }

  db.prepare(
    `INSERT INTO context_repos
       (repo_id, host_id, root_path, remote_url, default_branch, branch, head_sha, ahead, behind, dirty_count, enabled, last_scanned_at, updated_at)
     VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, 0, ?, NULL, ?)`,
  ).run(repoId, input.hostId, rootPath, remoteUrl, defaultBranch, (input.enabled ?? true) ? 1 : 0, nowIso);

  return getContextRepo(db, repoId)!;
}

type ParsedGitCommit = {
  sha: string;
  parentSha: string | null;
  author: string;
  authoredAt: string;
  subject: string;
  body: string;
};

function parseGitLogRecords(raw: string): ParsedGitCommit[] {
  const commits: ParsedGitCommit[] = [];
  for (const record of raw.split('\x1e')) {
    const trimmed = record.replace(/^\n+/, '');
    if (!trimmed) continue;
    const parts = trimmed.split('\x1f');
    const sha = (parts[0] ?? '').trim().toLowerCase();
    if (!/^[0-9a-f]{7,40}$/.test(sha)) continue;
    const parents = (parts[1] ?? '').trim().split(/\s+/).filter(Boolean);
    commits.push({
      sha,
      parentSha: parents[0]?.toLowerCase() ?? null,
      author: (parts[2] ?? '').trim() || 'unknown',
      authoredAt: (parts[3] ?? '').trim() || new Date(0).toISOString(),
      subject: (parts[4] ?? '').trim().slice(0, 300),
      body: (parts[5] ?? '').trim().slice(0, 4000),
    });
  }
  return commits;
}

function parsePorcelainStatusPath(line: string): string | null {
  // Porcelain v1 lines look like `XY path` or `R  old -> new`.
  if (line.length < 4) return null;
  let rest = line.slice(3).trim();
  if (rest.includes(' -> ')) rest = rest.split(' -> ').at(-1)!.trim();
  if (rest.startsWith('"') && rest.endsWith('"')) rest = rest.slice(1, -1);
  return rest || null;
}

async function readCommitFiles(
  rootPath: string,
  sha: string,
  ignore: ContextIgnoreMatcher,
): Promise<{ files: IndexedCommitFile[]; redacted: number }> {
  const [nameStatusRaw, numstatRaw] = await Promise.all([
    runGit(rootPath, ['diff-tree', '--no-commit-id', '-r', '--root', '-M', '--name-status', '-z', sha]).catch(() => ''),
    runGit(rootPath, ['diff-tree', '--no-commit-id', '-r', '--root', '-M', '--numstat', '-z', sha]).catch(() => ''),
  ]);

  // Parse NUL-delimited `--name-status -z`: `M\0path\0`, `R100\0old\0new\0`.
  const statusByPath = new Map<string, string>();
  const tokens = nameStatusRaw.split('\0');
  for (let i = 0; i < tokens.length; ) {
    const code = tokens[i++] ?? '';
    if (!code) break;
    if (code.startsWith('R') || code.startsWith('C')) {
      const _oldPath = tokens[i++];
      const newPath = tokens[i++];
      if (newPath) statusByPath.set(newPath, code[0]!);
    } else {
      const filePath = tokens[i++];
      if (filePath) statusByPath.set(filePath, code[0]!);
    }
  }

  // Parse NUL-delimited `--numstat -z`: `add\tdel\tpath\0` (for renames: `add\tdel\t\0old\0new\0`).
  const statsByPath = new Map<string, { additions: number | null; deletions: number | null }>();
  const numTokens = numstatRaw.split('\0');
  for (let i = 0; i < numTokens.length; ) {
    const entry = numTokens[i++] ?? '';
    if (!entry) break;
    const firstTab = entry.indexOf('\t');
    const secondTab = firstTab === -1 ? -1 : entry.indexOf('\t', firstTab + 1);
    if (firstTab === -1 || secondTab === -1) continue;
    const addRaw = entry.slice(0, firstTab);
    const delRaw = entry.slice(firstTab + 1, secondTab);
    let pathPart = entry.slice(secondTab + 1);
    if (pathPart === '') {
      // Rename/copy: next two NUL-separated tokens are oldPath and newPath.
      const _oldPath = numTokens[i++];
      pathPart = numTokens[i++] ?? '';
    }
    if (!pathPart) continue;
    const additions = /^\d+$/.test(addRaw) ? Number(addRaw) : null;
    const deletions = /^\d+$/.test(delRaw) ? Number(delRaw) : null;
    statsByPath.set(pathPart, { additions, deletions });
  }

  const allPaths = new Set<string>([...statusByPath.keys(), ...statsByPath.keys()]);
  const files: IndexedCommitFile[] = [];
  let redacted = 0;

  for (const rawPath of allPaths) {
    let relPath: string;
    try {
      relPath = normalizeRelativeContextPath(rawPath);
    } catch {
      continue;
    }
    if (ignore.isIgnored(relPath, false)) {
      redacted += 1;
      continue;
    }
    const stat = statsByPath.get(rawPath);
    const isBinaryStat = stat !== undefined && stat.additions === null && stat.deletions === null;
    const classification = classifyFile(relPath, 0);
    const indexMode: 'abstracted' | 'metadata_only' =
      isBinaryStat || classification.index_mode === 'metadata_only' ? 'metadata_only' : 'abstracted';

    files.push({
      rel_path: relPath,
      status: statusByPath.get(rawPath) ?? 'M',
      additions: stat?.additions ?? null,
      deletions: stat?.deletions ?? null,
      index_mode: indexMode,
    });
  }

  files.sort((a, b) => a.rel_path.localeCompare(b.rel_path));
  return { files, redacted };
}

/**
 * Indexes repository branch/HEAD status and new Git commits into `context_repos`, `context_git_commits`,
 * `context_git_commit_files`, `context_search_index`, and `context_events`.
 * Enforces `.contextignore` physically on every commit's file list and dirty working-tree count.
 */
export async function indexRepoGit(
  db: DatabaseSync,
  repo: ContextRepoRow,
  options?: {
    ignoreCache?: ContextIgnoreCache;
    extraIgnorePatterns?: readonly string[];
    maxCommits?: number;
    now?: Date;
    emitEvents?: boolean;
  },
): Promise<IndexRepoGitResult> {
  if (!repo.enabled) {
    return { repo, new_commits: 0, redacted_files: 0, skipped: 'disabled' };
  }
  if (!existsSync(repo.root_path)) {
    return { repo, new_commits: 0, redacted_files: 0, skipped: 'missing_root' };
  }

  const nowIso = (options?.now ?? new Date()).toISOString();
  const ignoreCache = options?.ignoreCache ?? new ContextIgnoreCache();
  const ignore = ignoreCache.get(repo.root_path, options?.extraIgnorePatterns);
  const maxCommits = options?.maxCommits ?? DEFAULT_MAX_COMMITS;
  const emitEvents = options?.emitEvents ?? true;

  // Enforce current `.contextignore` rules against any previously indexed commit files before indexing new commits.
  const purgedHistorical = enforceIgnoreOnIndexedCommits(db, repo, ignore);

  const [statusRaw, headShaRaw, remoteRaw, logRaw] = await Promise.all([
    runGit(repo.root_path, ['status', '--porcelain=v1', '--branch', '--untracked-files=normal']).catch(() => ''),
    runGit(repo.root_path, ['rev-parse', 'HEAD']).catch(() => ''),
    runGit(repo.root_path, ['remote', 'get-url', 'origin']).catch(() => ''),
    runGit(repo.root_path, ['log', `-${maxCommits}`, '--format=%H%x1f%P%x1f%an%x1f%aI%x1f%s%x1f%b%x1e']).catch(() => ''),
  ]);

  const statusLines = statusRaw.split('\n').filter(Boolean);
  const branchInfo = parseBranchLine(statusLines[0] ?? '');
  let dirtyCount = 0;
  for (const line of statusLines.slice(1)) {
    const p = parsePorcelainStatusPath(line);
    if (p && !ignore.isIgnored(p, false)) dirtyCount += 1;
  }

  const headSha = /^[0-9a-f]{7,40}$/i.test(headShaRaw.trim()) ? headShaRaw.trim().toLowerCase() : null;
  const remoteUrl = sanitizeRemoteUrl(remoteRaw) ?? repo.remote_url;
  const parsedCommits = parseGitLogRecords(logRaw);

  const existingShas = new Set<string>(
    (
      db.prepare('SELECT sha FROM context_git_commits WHERE repo_id = ?').all(repo.repo_id) as Array<{ sha: string }>
    ).map((r) => r.sha),
  );

  // Stop once we reach commits already indexed (chronological newest-first from `git log`).
  const freshCommits: ParsedGitCommit[] = [];
  for (const c of parsedCommits) {
    if (existingShas.has(c.sha)) break;
    freshCommits.push(c);
  }

  // Gather per-commit files (with `.contextignore` redaction) before opening the DB write transaction.
  const enriched: Array<{ commit: ParsedGitCommit; files: IndexedCommitFile[]; redacted: number }> = [];
  for (const commit of freshCommits) {
    const { files, redacted } = await readCommitFiles(repo.root_path, commit.sha, ignore);
    enriched.push({ commit, files, redacted });
  }

  let totalRedacted = 0;

  transaction(db, () => {
    db.prepare(
      `UPDATE context_repos
       SET remote_url = ?, branch = ?, head_sha = ?, ahead = ?, behind = ?, dirty_count = ?, last_scanned_at = ?, updated_at = ?
       WHERE repo_id = ?`,
    ).run(
      remoteUrl,
      branchInfo.branch,
      headSha,
      branchInfo.ahead,
      branchInfo.behind,
      dirtyCount,
      nowIso,
      nowIso,
      repo.repo_id,
    );

    const insertCommit = db.prepare(
      `INSERT OR IGNORE INTO context_git_commits
         (repo_id, sha, parent_sha, author, authored_at, subject, body, summary_l1, files_changed, redacted_files_count, indexed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
    );
    const insertFile = db.prepare(
      `INSERT OR REPLACE INTO context_git_commit_files
         (repo_id, sha, rel_path, status, additions, deletions, index_mode)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );

    // Insert oldest-first so monotonic event `seq` mirrors commit history order.
    for (const item of [...enriched].reverse()) {
      const { commit, files, redacted } = item;
      totalRedacted += redacted;
      const uri = gitUri(repo.repo_id, { sha: commit.sha });
      insertCommit.run(
        repo.repo_id,
        commit.sha,
        commit.parentSha,
        commit.author,
        commit.authoredAt,
        commit.subject,
        commit.body,
        files.length,
        redacted,
        nowIso,
      );
      for (const f of files) {
        insertFile.run(repo.repo_id, commit.sha, f.rel_path, f.status, f.additions, f.deletions, f.index_mode);
      }

      let seq = 0;
      if (emitEvents) {
        const ev = appendContextEvent(db, {
          kind: 'context.repo.committed',
          uri,
          scopeRepo: repo.repo_id,
          ts: nowIso,
          payload: {
            repo_id: repo.repo_id,
            branch: branchInfo.branch,
            sha: commit.sha,
            subject: commit.subject,
            author: commit.author,
            authored_at: commit.authoredAt,
            files_changed: files.length,
            redacted_files_count: redacted,
          },
        });
        seq = ev.seq;
      }

      const fileNames = files.map((f) => f.rel_path).join(' ');
      upsertContextSearchDoc(db, {
        docKey: `git:${repo.repo_id}:${commit.sha}`,
        uri,
        kind: 'git',
        scopeRepo: repo.repo_id,
        seq,
        ts: commit.authoredAt,
        title: commit.subject || commit.sha.slice(0, 8),
        body: [commit.sha.slice(0, 12), commit.author, commit.subject, commit.body, fileNames].filter(Boolean).join('\n'),
      });
    }
  });

  return {
    repo: getContextRepo(db, repo.repo_id)!,
    new_commits: enriched.length,
    redacted_files: totalRedacted + purgedHistorical,
  };
}

/**
 * Purges any previously stored `context_git_commit_files` that now match `.contextignore` (e.g. after editing
 * `.contextignore`) and increments `redacted_files_count` accordingly.
 */
export function enforceIgnoreOnIndexedCommits(
  db: DatabaseSync,
  repo: ContextRepoRow,
  ignore: ContextIgnoreMatcher,
): number {
  const rows = db
    .prepare('SELECT sha, rel_path FROM context_git_commit_files WHERE repo_id = ?')
    .all(repo.repo_id) as Array<{ sha: string; rel_path: string }>;

  const toDropBySha = new Map<string, string[]>();
  for (const row of rows) {
    if (ignore.isIgnored(row.rel_path, false)) {
      const list = toDropBySha.get(row.sha) ?? [];
      list.push(row.rel_path);
      toDropBySha.set(row.sha, list);
    }
  }
  if (toDropBySha.size === 0) return 0;

  let totalPurged = 0;
  transaction(db, () => {
    const delFile = db.prepare('DELETE FROM context_git_commit_files WHERE repo_id = ? AND sha = ? AND rel_path = ?');
    const bumpCommit = db.prepare(
      `UPDATE context_git_commits
       SET files_changed = max(0, files_changed - ?),
           redacted_files_count = redacted_files_count + ?
       WHERE repo_id = ? AND sha = ?`,
    );
    for (const [sha, paths] of toDropBySha) {
      for (const relPath of paths) {
        delFile.run(repo.repo_id, sha, relPath);
        totalPurged += 1;
      }
      bumpCommit.run(paths.length, paths.length, repo.repo_id, sha);
    }
  });
  return totalPurged;
}

/**
 * Reads a bounded unified diff for a commit (or one file in a commit) while strictly enforcing `.contextignore` and
 * excluding `metadata_only` paths from raw diff output.
 */
export async function readGitCommitDiff(
  repo: ContextRepoRow,
  sha: string,
  options?: {
    relPath?: string;
    ignore?: ContextIgnoreMatcher;
    maxBytes?: number;
  },
): Promise<{ diff: string; truncated: boolean; ignored: boolean; redacted_files: number }> {
  const ignore = options?.ignore ?? new ContextIgnoreCache().get(repo.root_path);
  const maxBytes = Math.max(256, Math.min(64 * 1024, options?.maxBytes ?? MAX_COMMIT_SUMMARY_DIFF_BYTES));

  if (options?.relPath) {
    const clean = normalizeRelativeContextPath(options.relPath);
    if (ignore.isIgnored(clean, false)) {
      return { diff: '', truncated: false, ignored: true, redacted_files: 1 };
    }
    const raw = await runGit(repo.root_path, ['show', '--format=', '--no-color', sha, '--', clean]).catch(() => '');
    const buf = Buffer.from(raw, 'utf8');
    const truncated = buf.byteLength > maxBytes;
    const diff = truncated ? buf.subarray(0, maxBytes).toString('utf8') : raw;
    return { diff, truncated, ignored: false, redacted_files: 0 };
  }

  const { files, redacted } = await readCommitFiles(repo.root_path, sha, ignore);
  const textPaths = files.filter((f) => f.index_mode === 'abstracted').map((f) => f.rel_path);
  if (textPaths.length === 0) {
    return { diff: '', truncated: false, ignored: false, redacted_files: redacted };
  }
  const raw = await runGit(repo.root_path, ['show', '--format=', '--no-color', sha, '--', ...textPaths]).catch(() => '');
  const buf = Buffer.from(raw, 'utf8');
  const truncated = buf.byteLength > maxBytes;
  const diff = truncated ? buf.subarray(0, maxBytes).toString('utf8') : raw;
  return { diff, truncated, ignored: false, redacted_files: redacted };
}

/**
 * Generates an optional L1 semantic summary for one indexed Git commit using `runner`.
 * Enforces the smart abstraction boundary: NEVER calls the LLM when the commit only modified `metadata_only` or
 * `.contextignore`-blocked files, and only feeds bounded non-ignored text diffs.
 */
export async function summarizeGitCommitL1(
  db: DatabaseSync,
  deps: DomainDeps,
  runner: LlmRunner,
  repo: ContextRepoRow,
  sha: string,
  options: { model: string; ignore?: ContextIgnoreMatcher },
): Promise<CommitSummaryResult> {
  const commit = db
    .prepare(
      `SELECT sha, author, authored_at, subject, body, summary_l1
       FROM context_git_commits WHERE repo_id = ? AND sha = ?`,
    )
    .get(repo.repo_id, sha) as
    | { sha: string; author: string; authored_at: string; subject: string; body: string; summary_l1: string | null }
    | undefined;
  if (!commit) return { status: 'skipped', reason: 'commit not indexed' };
  if (commit.summary_l1) return { status: 'skipped', reason: 'already summarized' };

  const files = db
    .prepare('SELECT rel_path, status, index_mode FROM context_git_commit_files WHERE repo_id = ? AND sha = ? ORDER BY rel_path')
    .all(repo.repo_id, sha) as Array<{ rel_path: string; status: string; index_mode: string }>;

  const ignore = options.ignore ?? new ContextIgnoreCache().get(repo.root_path);
  const eligible = files.filter((f) => f.index_mode === 'abstracted' && !ignore.isIgnored(f.rel_path, false));
  if (eligible.length === 0) {
    return { status: 'skipped', reason: 'no abstracted text files (metadata_only or ignored)' };
  }

  const { diff } = await readGitCommitDiff(repo, sha, { ignore, maxBytes: MAX_COMMIT_SUMMARY_DIFF_BYTES });
  const call: LlmCall = {
    role: 'digest',
    model: options.model,
    system: [
      'You summarize one Git commit into 1–2 crisp, factual sentences describing what changed and why.',
      'Be strictly domain-agnostic and grounded in the provided commit message and diff.',
      'Do not mention files that are not in the diff. Plain text only, max 240 characters.',
    ].join('\n'),
    prompt: [
      `Repository: ${repo.repo_id}`,
      `Commit: ${commit.sha.slice(0, 10)} by ${commit.author}`,
      `Subject: ${commit.subject}`,
      ...(commit.body ? [`Body: ${commit.body.slice(0, 1000)}`] : []),
      `Text files (${eligible.length}): ${eligible.map((f) => `${f.status} ${f.rel_path}`).join(', ')}`,
      '',
      '<diff>',
      diff || '(empty diff)',
      '</diff>',
    ].join('\n'),
    maxTurns: 1,
    timeoutMs: COMMIT_SUMMARY_TIMEOUT_MS,
    keepsSourceLanguage: true,
  };

  const result = await runner(call);
  recordRun(db, deps, call, result);
  if (!result.ok) return { status: 'failed', message: result.message };

  const summary = result.text.replace(/\s+/g, ' ').trim().slice(0, 400);
  if (!summary) return { status: 'failed', message: 'empty summary from model' };

  db.prepare('UPDATE context_git_commits SET summary_l1 = ? WHERE repo_id = ? AND sha = ?').run(summary, repo.repo_id, sha);
  upsertContextSearchDoc(db, {
    docKey: `git:${repo.repo_id}:${sha}`,
    uri: gitUri(repo.repo_id, { sha }),
    kind: 'git',
    scopeRepo: repo.repo_id,
    ts: commit.authored_at,
    title: commit.subject || sha.slice(0, 8),
    body: [sha.slice(0, 12), commit.author, commit.subject, summary, commit.body, eligible.map((f) => f.rel_path).join(' ')].filter(Boolean).join('\n'),
  });

  return { status: 'summarized', summary };
}

/** Removes all indexed git/file/search records for a repository (does not delete `context_events` audit history). */
export function clearContextRepoIndex(db: DatabaseSync, repoId: string): void {
  transaction(db, () => {
    db.prepare('DELETE FROM context_git_commit_files WHERE repo_id = ?').run(repoId);
    db.prepare('DELETE FROM context_git_commits WHERE repo_id = ?').run(repoId);
    db.prepare('DELETE FROM context_files WHERE repo_id = ?').run(repoId);
    deleteContextSearchDocsByPrefix(db, `git:${repoId}:`);
    deleteContextSearchDocsByPrefix(db, `file:${repoId}:`);
  });
}
