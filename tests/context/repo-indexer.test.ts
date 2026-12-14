import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { listContextEvents } from '../../src/context/events.ts';
import { ContextIgnoreCache } from '../../src/context/ignore.ts';
import {
  indexRepoGit,
  readGitCommitDiff,
  registerContextRepo,
  sanitizeRemoteUrl,
  summarizeGitCommitL1,
} from '../../src/context/repo-indexer.ts';
import { searchContextIndex } from '../../src/context/search-index.ts';
import { defaultDeps } from '../../src/domain/types.ts';
import { openDb } from '../../src/server/db.ts';
import type { LlmRunner } from '../../src/understand/llm.ts';

const tmpDirs: string[] = [];

function makeTempRepo(name = 'demo-repo'): string {
  const parent = mkdtempSync(join(tmpdir(), 'sw-git-'));
  tmpDirs.push(parent);
  const dir = join(parent, name);
  mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-b', 'main']);
  git(dir, ['config', 'user.name', 'Test Author']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['remote', 'add', 'origin', 'https://ghp_secret_token@github.com/org/demo-repo.git']);
  return dir;
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }).trim();
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('git repository indexer (Source ②)', () => {
  it('sanitizes credentials from remote URLs and disambiguates colliding repo names', async () => {
    expect(sanitizeRemoteUrl('https://user:secret@github.com/a/b.git')).toBe('https://github.com/a/b.git');
    expect(sanitizeRemoteUrl('git@github.com:a/b.git')).toBe('git@github.com:a/b.git');

    const db = openDb(':memory:');
    const repoA = makeTempRepo('shared-name');
    const repoB = makeTempRepo('shared-name');
    writeFileSync(join(repoA, 'README.md'), 'A\n');
    git(repoA, ['add', '.']);
    git(repoA, ['commit', '-m', 'init A']);
    writeFileSync(join(repoB, 'README.md'), 'B\n');
    git(repoB, ['add', '.']);
    git(repoB, ['commit', '-m', 'init B']);

    const first = (await registerContextRepo(db, { hostId: 'host-1', path: repoA }))!;
    const second = (await registerContextRepo(db, { hostId: 'host-2', path: repoB }))!;
    expect(first.repo_id).toBe('shared-name');
    expect(first.remote_url).toBe('https://github.com/org/demo-repo.git');
    expect(second.repo_id).toMatch(/^shared-name-[0-9a-f]{4}$/);
  });

  it('indexes commits, physically strips .contextignore files, and gates L1 LLM summaries off metadata_only/ignored commits', async () => {
    const db = openDb(':memory:');
    const repoDir = makeTempRepo('evo-project');

    mkdirSync(join(repoDir, 'src'), { recursive: true });
    mkdirSync(join(repoDir, 'data'), { recursive: true });
    mkdirSync(join(repoDir, 'verifier'), { recursive: true });
    mkdirSync(join(repoDir, 'held-out'), { recursive: true });

    // Commit 1: code + ignored verifier/held-out files
    writeFileSync(join(repoDir, '.contextignore'), 'verifier/\nheld-out/\n');
    writeFileSync(join(repoDir, 'src/engine.ts'), 'export const version = 1;\n');
    writeFileSync(join(repoDir, 'verifier/eval.py'), 'SECRET_GRADER_LOGIC = 42\n');
    writeFileSync(join(repoDir, 'held-out/cases.json'), '{"gold": true}\n');
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'feat: add initial engine']);
    const sha1 = git(repoDir, ['rev-parse', 'HEAD']);

    // Commit 2: ONLY structured SQLite binary file (must NEVER trigger LLM summary)
    writeFileSync(join(repoDir, 'data/open-evo.sqlite'), Buffer.from('SQLite format 3\0BINARY_DATA'));
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'data: update open-evo sqlite snapshot']);
    const sha2 = git(repoDir, ['rev-parse', 'HEAD']);

    // Add untracked dirty files: one normal, one ignored
    writeFileSync(join(repoDir, 'src/wip.ts'), 'export const wip = true;\n');
    writeFileSync(join(repoDir, 'verifier/scratch.py'), 'IGNORED_SCRATCH\n');

    const repo = (await registerContextRepo(db, { hostId: 'mac-mini', path: repoDir }))!;
    const ignoreCache = new ContextIgnoreCache();

    const res = await indexRepoGit(db, repo, { ignoreCache, now: new Date('2026-12-14T01:00:00Z') });
    expect(res.new_commits).toBe(2);
    expect(res.redacted_files).toBe(2); // verifier/eval.py + held-out/cases.json
    expect(res.repo.branch).toBe('main');
    expect(res.repo.head_sha).toBe(sha2);
    expect(res.repo.dirty_count).toBe(1); // ONLY src/wip.ts, NOT verifier/scratch.py!

    // Verify commit 1 stored files exclude verifier/ and held-out/ and recorded redacted_files_count = 2.
    const c1 = db.prepare('SELECT files_changed, redacted_files_count FROM context_git_commits WHERE repo_id = ? AND sha = ?')
      .get(repo.repo_id, sha1) as { files_changed: number; redacted_files_count: number };
    expect(c1).toEqual({ files_changed: 2, redacted_files_count: 2 }); // .contextignore + src/engine.ts
    const c1Files = db.prepare('SELECT rel_path, index_mode FROM context_git_commit_files WHERE repo_id = ? AND sha = ? ORDER BY rel_path')
      .all(repo.repo_id, sha1) as Array<{ rel_path: string; index_mode: string }>;
    expect(c1Files).toEqual([
      { rel_path: '.contextignore', index_mode: 'abstracted' },
      { rel_path: 'src/engine.ts', index_mode: 'abstracted' },
    ]);

    // Verify commit 2 marked sqlite as metadata_only.
    const c2Files = db.prepare('SELECT rel_path, index_mode FROM context_git_commit_files WHERE repo_id = ? AND sha = ?')
      .all(repo.repo_id, sha2) as Array<{ rel_path: string; index_mode: string }>;
    expect(c2Files).toEqual([{ rel_path: 'data/open-evo.sqlite', index_mode: 'metadata_only' }]);

    // Verify context.repo.committed events emitted in chronological order (oldest first).
    const events = listContextEvents(db, { kinds: ['context.repo.committed'], scopeRepo: repo.repo_id });
    expect(events.events.map((e) => e.payload.sha)).toEqual([sha1, sha2]);
    expect(events.events[0]!.uri).toBe(`ctx://git/${repo.repo_id}@${sha1}`);

    // Verify readGitCommitDiff refuses ignored files and strips ignored/metadata_only diffs.
    const refused = await readGitCommitDiff(res.repo, sha1, { relPath: 'verifier/eval.py' });
    expect(refused).toEqual({ diff: '', truncated: false, ignored: true, redacted_files: 1 });
    const fullDiff1 = await readGitCommitDiff(res.repo, sha1);
    expect(fullDiff1.diff).toContain('src/engine.ts');
    expect(fullDiff1.diff).not.toContain('SECRET_GRADER_LOGIC');
    expect(fullDiff1.redacted_files).toBe(2);

    // Verify summarizeGitCommitL1 NEVER invokes LLM on sqlite-only commit 2, and strips ignored files on commit 1.
    const promptsSeen: string[] = [];
    const runner: LlmRunner = async (call) => {
      promptsSeen.push(call.prompt);
      return {
        ok: true,
        text: 'Added initial engine module with version 1 export.',
        structured: null,
        usage: { input_tokens: 100, output_tokens: 20, cache_read_tokens: 0 },
        costUsd: 0.001,
        durationMs: 12,
      };
    };

    const skipped = await summarizeGitCommitL1(db, defaultDeps(), runner, res.repo, sha2, { model: 'test/model' });
    expect(skipped).toEqual({ status: 'skipped', reason: 'no abstracted text files (metadata_only or ignored)' });
    expect(promptsSeen).toHaveLength(0);

    const summarized = await summarizeGitCommitL1(db, defaultDeps(), runner, res.repo, sha1, { model: 'test/model' });
    expect(summarized).toEqual({ status: 'summarized', summary: 'Added initial engine module with version 1 export.' });
    expect(promptsSeen).toHaveLength(1);
    expect(promptsSeen[0]).toContain('src/engine.ts');
    expect(promptsSeen[0]).not.toContain('verifier/eval.py');
    expect(promptsSeen[0]).not.toContain('SECRET_GRADER_LOGIC');

    // Summary is searchable in context_search_index.
    const hits = searchContextIndex(db, { query: 'initial engine module', kinds: ['git'] });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.uri).toBe(`ctx://git/${repo.repo_id}@${sha1}`);

    // Re-running indexRepoGit with no new commits is idempotent.
    const repeat = await indexRepoGit(db, res.repo, { ignoreCache });
    expect(repeat.new_commits).toBe(0);

    // Adding `src/` to `.contextignore` purges previously indexed commit file rows on next run.
    writeFileSync(join(repoDir, '.contextignore'), 'verifier/\nheld-out/\nsrc/engine.ts\n');
    ignoreCache.invalidate(repoDir);
    const purged = await indexRepoGit(db, res.repo, { ignoreCache });
    expect(purged.redacted_files).toBe(1);
    const remaining = db.prepare('SELECT rel_path FROM context_git_commit_files WHERE repo_id = ? AND sha = ?')
      .all(repo.repo_id, sha1) as Array<{ rel_path: string }>;
    expect(remaining.map((r) => r.rel_path)).toEqual(['.contextignore']);
  });
});
