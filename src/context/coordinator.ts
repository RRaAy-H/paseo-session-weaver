import { existsSync } from 'node:fs';
import { hostname } from 'node:os';
import type { DatabaseSync } from 'node:sqlite';

import { ContextRepoWatcher, scanRepoFiles } from './file-indexer.ts';
import { ContextIgnoreCache } from './ignore.ts';
import {
  indexRepoGit,
  listContextRepos,
  registerContextRepo,
  resolveGitRoot,
  type ContextRepoRow,
} from './repo-indexer.ts';

// Coordinates local repository auto-discovery, incremental Git/file indexing, and live filesystem watching for
// Layer 1's Context Engine. Respects per-repo `enabled` toggles and never touches remote paths that do not exist
// on the local filesystem.

const DEFAULT_RECONCILE_INTERVAL_MS = 60_000;

export type ContextCoordinatorOptions = {
  /** Host identifier recorded on locally discovered `context_repos` rows. Defaults to `os.hostname()`. */
  hostId?: string;
  /** Periodic reconcile interval in ms (discovers new workspace repos and reconciles missed watch events). */
  reconcileIntervalMs?: number;
  /** Optional extra global `.contextignore` patterns applied across all repositories. */
  extraIgnorePatterns?: readonly string[];
  /** Enable `fs.watch` live watchers in addition to periodic reconciliation (default `true`). */
  watch?: boolean;
  /** Optional logger. */
  log?: (line: string) => void;
};

export type ContextReconcileSummary = {
  discovered: number;
  repos_scanned: number;
  new_commits: number;
  files_changed: number;
};

export class ContextIndexerCoordinator {
  private readonly db: DatabaseSync;
  private readonly hostId: string;
  private readonly reconcileIntervalMs: number;
  private readonly extraIgnorePatterns?: readonly string[];
  private readonly watchEnabled: boolean;
  private readonly log?: (line: string) => void;
  private readonly ignoreCache = new ContextIgnoreCache();
  private readonly watchers = new Map<string, ContextRepoWatcher>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private stopped = false;

  constructor(db: DatabaseSync, options: ContextCoordinatorOptions = {}) {
    this.db = db;
    this.hostId = options.hostId ?? hostname();
    this.reconcileIntervalMs = options.reconcileIntervalMs ?? DEFAULT_RECONCILE_INTERVAL_MS;
    this.extraIgnorePatterns = options.extraIgnorePatterns;
    this.watchEnabled = options.watch ?? true;
    this.log = options.log;
  }

  /** Starts periodic discovery/reconciliation and triggers an initial background pass. */
  start(): void {
    if (this.stopped || this.timer) return;
    void this.reconcileNow();
    this.timer = setInterval(() => {
      void this.reconcileNow();
    }, this.reconcileIntervalMs);
    this.timer.unref?.();
  }

  /** Stops all filesystem watchers and periodic reconciliation timers. */
  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    for (const watcher of this.watchers.values()) {
      watcher.stop();
    }
    this.watchers.clear();
  }

  /**
   * Discovers local Git repositories referenced by active/observed sessions (`session_sources.cwd`), ensures enabled
   * repos have active watchers, and runs incremental Git + file scans.
   */
  async reconcileNow(): Promise<ContextReconcileSummary> {
    if (this.stopped || this.running) {
      return { discovered: 0, repos_scanned: 0, new_commits: 0, files_changed: 0 };
    }
    this.running = true;
    let discovered = 0;
    let reposScanned = 0;
    let newCommits = 0;
    let filesChanged = 0;

    try {
      const candidateCwds = this.discoverLocalCandidatePaths();
      const seenRoots = new Set<string>();
      for (const cwd of candidateCwds) {
        if (this.stopped) break;
        const root = await resolveGitRoot(cwd);
        if (!root || seenRoots.has(root)) continue;
        seenRoots.add(root);
        const existed = this.db
          .prepare('SELECT 1 FROM context_repos WHERE host_id = ? AND root_path = ?')
          .get(this.hostId, root);
        const repo = await registerContextRepo(this.db, { hostId: this.hostId, path: root });
        if (repo && !existed) discovered += 1;
      }

      const repos = listContextRepos(this.db, { hostId: this.hostId });
      const activeRepoIds = new Set<string>();

      for (const repo of repos) {
        if (this.stopped) break;
        if (!repo.enabled || !existsSync(repo.root_path)) {
          this.stopWatcher(repo.repo_id);
          continue;
        }
        activeRepoIds.add(repo.repo_id);
        this.ensureWatcher(repo);

        const gitRes = await indexRepoGit(this.db, repo, {
          ignoreCache: this.ignoreCache,
          extraIgnorePatterns: this.extraIgnorePatterns,
        });
        if (this.stopped) break;
        const fileRes = scanRepoFiles(this.db, repo, {
          ignoreCache: this.ignoreCache,
          extraIgnorePatterns: this.extraIgnorePatterns,
        });
        reposScanned += 1;
        newCommits += gitRes.new_commits;
        filesChanged += fileRes.created + fileRes.modified + fileRes.deleted;
      }

      for (const repoId of [...this.watchers.keys()]) {
        if (!activeRepoIds.has(repoId)) this.stopWatcher(repoId);
      }
    } catch (err) {
      this.log?.(`context-coordinator: reconcile error: ${(err as Error).message}`);
    } finally {
      this.running = false;
    }

    return {
      discovered,
      repos_scanned: reposScanned,
      new_commits: newCommits,
      files_changed: filesChanged,
    };
  }

  private discoverLocalCandidatePaths(): string[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT cwd FROM session_sources
         WHERE cwd IS NOT NULL AND cwd <> ''
         ORDER BY last_seen DESC
         LIMIT 200`,
      )
      .all() as Array<{ cwd: string }>;
    return rows.map((r) => r.cwd).filter((cwd) => existsSync(cwd));
  }

  private ensureWatcher(repo: ContextRepoRow): void {
    if (this.stopped || !this.watchEnabled || this.watchers.has(repo.repo_id)) return;
    const watcher = new ContextRepoWatcher(this.db, repo, {
      ignoreCache: this.ignoreCache,
      log: this.log,
    });
    watcher.start();
    this.watchers.set(repo.repo_id, watcher);
  }

  private stopWatcher(repoId: string): void {
    const watcher = this.watchers.get(repoId);
    if (!watcher) return;
    watcher.stop();
    this.watchers.delete(repoId);
  }
}
