import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { listContextEvents } from '../../src/context/events.ts';
import {
  classifyFile,
  STRUCTURED_LARGE_THRESHOLD_BYTES,
  TEXT_ABSTRACT_MAX_BYTES,
} from '../../src/context/file-classifier.ts';
import { getContextFile, scanRepoFiles } from '../../src/context/file-indexer.ts';
import { ContextIgnoreCache } from '../../src/context/ignore.ts';
import { registerContextRepo, setContextRepoEnabled } from '../../src/context/repo-indexer.ts';
import { searchContextIndex } from '../../src/context/search-index.ts';
import { openDb } from '../../src/server/db.ts';

const tmpDirs: string[] = [];

function makeTempDir(prefix = 'sw-files-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('file classification & smart abstraction boundary', () => {
  it('routes sqlite, parquet, binaries, lockfiles, and >64KB JSON/CSV to metadata_only', () => {
    expect(classifyFile('data/open-evo.sqlite', 512)).toMatchObject({ kind: 'structured', index_mode: 'metadata_only' });
    expect(classifyFile('data/runs.db', 100)).toMatchObject({ kind: 'structured', index_mode: 'metadata_only' });
    expect(classifyFile('data/traces.parquet', 100)).toMatchObject({ kind: 'structured', index_mode: 'metadata_only' });
    expect(classifyFile('package-lock.json', 2048)).toMatchObject({ kind: 'structured', index_mode: 'metadata_only' });
    expect(classifyFile('assets/logo.png', 4096)).toMatchObject({ kind: 'binary', index_mode: 'metadata_only' });
    expect(classifyFile('raw/blob.dat', 500, Uint8Array.from([0x7f, 0x45, 0x00, 0x46]))).toMatchObject({
      kind: 'binary',
      index_mode: 'metadata_only',
    });

    // Semi-structured size threshold (64 KB)
    expect(classifyFile('package.json', 1024)).toMatchObject({ kind: 'structured', index_mode: 'abstracted' });
    expect(classifyFile('results/eval.json', STRUCTURED_LARGE_THRESHOLD_BYTES + 1)).toMatchObject({
      kind: 'structured',
      index_mode: 'metadata_only',
    });
    expect(classifyFile('results/table.csv', STRUCTURED_LARGE_THRESHOLD_BYTES + 100)).toMatchObject({
      kind: 'structured',
      index_mode: 'metadata_only',
    });

    // Regular text vs huge text
    expect(classifyFile('src/index.ts', 4096)).toMatchObject({ kind: 'text', index_mode: 'abstracted' });
    expect(classifyFile('logs/huge.txt', TEXT_ABSTRACT_MAX_BYTES + 1)).toMatchObject({
      kind: 'text',
      index_mode: 'metadata_only',
    });
  });
});

describe('project file indexer with .contextignore and incremental events', () => {
  it('indexes abstracted text vs metadata_only hard data, enforces .contextignore, and tracks create/modify/delete/purge', async () => {
    const db = openDb(':memory:');
    const repoDir = makeTempDir();
    const outsideDir = makeTempDir('sw-outside-');
    writeFileSync(join(outsideDir, 'leak.txt'), 'OUTSIDE_SECRET_CONTENT');

    mkdirSync(join(repoDir, 'src'), { recursive: true });
    mkdirSync(join(repoDir, 'data'), { recursive: true });
    mkdirSync(join(repoDir, 'tests'), { recursive: true });
    mkdirSync(join(repoDir, 'verifier'), { recursive: true });
    mkdirSync(join(repoDir, 'held-out'), { recursive: true });
    mkdirSync(join(repoDir, 'private'), { recursive: true });

    writeFileSync(join(repoDir, '.contextignore'), 'tests/\nverifier/\nheld-out/\n');
    writeFileSync(join(repoDir, '.env'), 'API_KEY=super-secret-token\n');
    writeFileSync(join(repoDir, 'src/solver.ts'), 'export function solvePuzzle() { return "UNIQUE_SOLVER_TOKEN"; }\n');
    writeFileSync(join(repoDir, 'package.json'), '{"name":"demo","version":"1.0.0"}\n');
    // Large structured JSON (> 64 KB) containing a sentinel that MUST NOT leak into FTS5 body!
    const largePayload = JSON.stringify({ sentinel: 'LARGE_JSON_DO_NOT_FTS', rows: Array.from({ length: 3500 }, (_, i) => ({ id: i, score: i * 0.5 })) });
    expect(Buffer.byteLength(largePayload)).toBeGreaterThan(STRUCTURED_LARGE_THRESHOLD_BYTES);
    writeFileSync(join(repoDir, 'data/eval_dump.json'), largePayload);
    // SQLite-like binary file containing a readable marker that MUST NOT leak into FTS5 body!
    writeFileSync(join(repoDir, 'data/open-evo.sqlite'), Buffer.from('SQLite format 3\0SQLITE_INTERNAL_SECRET_ROW'));
    // Ignored directories
    writeFileSync(join(repoDir, 'tests/unit.test.ts'), 'TEST_SECRET_MARKER');
    writeFileSync(join(repoDir, 'verifier/grade.py'), 'VERIFIER_SECRET_MARKER');
    writeFileSync(join(repoDir, 'held-out/gold.json'), '{"answer":"HELD_OUT_SECRET"}');
    // Initially allowed directory to be ignored later
    writeFileSync(join(repoDir, 'private/notes.md'), 'TEMPORARY_PRIVATE_NOTE_TOKEN');
    // Symlink pointing outside the repo must be skipped
    symlinkSync(join(outsideDir, 'leak.txt'), join(repoDir, 'src/escape.txt'));

    const repo = (await registerContextRepo(db, { hostId: 'local-host', path: repoDir, requireGit: false }))!;
    const ignoreCache = new ContextIgnoreCache();

    // 1. Cold scan
    const first = scanRepoFiles(db, repo, { ignoreCache, now: new Date('2026-12-14T00:00:00Z') });
    expect(first.created).toBeGreaterThanOrEqual(5);
    expect(first.modified).toBe(0);
    expect(first.deleted).toBe(0);

    // Physical zero-leakage: blocked files & symlinks do not exist in DB or FTS5.
    expect(getContextFile(db, repo.repo_id, '.env')).toBeNull();
    expect(getContextFile(db, repo.repo_id, 'tests/unit.test.ts')).toBeNull();
    expect(getContextFile(db, repo.repo_id, 'verifier/grade.py')).toBeNull();
    expect(getContextFile(db, repo.repo_id, 'held-out/gold.json')).toBeNull();
    expect(getContextFile(db, repo.repo_id, 'src/escape.txt')).toBeNull();

    // Smart abstraction boundary verified in DB rows.
    const solver = getContextFile(db, repo.repo_id, 'src/solver.ts')!;
    expect(solver).toMatchObject({ kind: 'text', index_mode: 'abstracted' });
    const pkg = getContextFile(db, repo.repo_id, 'package.json')!;
    expect(pkg).toMatchObject({ kind: 'structured', index_mode: 'abstracted' });
    const sqlite = getContextFile(db, repo.repo_id, 'data/open-evo.sqlite')!;
    expect(sqlite).toMatchObject({ kind: 'structured', index_mode: 'metadata_only', mime_hint: 'application/vnd.sqlite3' });
    const largeJson = getContextFile(db, repo.repo_id, 'data/eval_dump.json')!;
    expect(largeJson).toMatchObject({ kind: 'structured', index_mode: 'metadata_only' });

    // Search finds abstracted file body AND metadata_only filenames, NEVER metadata_only bodies or ignored secrets!
    expect(searchContextIndex(db, { query: 'UNIQUE_SOLVER_TOKEN' }).map((h) => h.title)).toEqual(['src/solver.ts']);
    expect(searchContextIndex(db, { query: 'open-evo.sqlite' }).map((h) => h.title)).toEqual(['data/open-evo.sqlite']);
    expect(searchContextIndex(db, { query: 'LARGE_JSON_DO_NOT_FTS' })).toEqual([]);
    expect(searchContextIndex(db, { query: 'SQLITE_INTERNAL_SECRET_ROW' })).toEqual([]);
    expect(searchContextIndex(db, { query: 'VERIFIER_SECRET_MARKER' })).toEqual([]);
    expect(searchContextIndex(db, { query: 'OUTSIDE_SECRET_CONTENT' })).toEqual([]);

    // Events emitted for both abstracted and metadata_only files, never for ignored files.
    const ev1 = listContextEvents(db, { kinds: ['context.file.changed'] });
    const evPaths = ev1.events.map((e) => e.payload.rel_path);
    expect(evPaths).toContain('data/open-evo.sqlite');
    expect(evPaths).toContain('data/eval_dump.json');
    expect(evPaths).toContain('src/solver.ts');
    expect(evPaths).not.toContain('verifier/grade.py');
    expect(evPaths).not.toContain('.env');

    // 2. Unchanged rescan is a no-op
    const second = scanRepoFiles(db, repo, { ignoreCache, now: new Date('2026-12-14T00:01:00Z') });
    expect(second).toMatchObject({ created: 0, modified: 0, deleted: 0, purged_ignored: 0 });

    // 3. Modify metadata_only SQLite file & delete package.json
    writeFileSync(join(repoDir, 'data/open-evo.sqlite'), Buffer.from('SQLite format 3\0UPDATED_GEN_2'));
    unlinkSync(join(repoDir, 'package.json'));
    const third = scanRepoFiles(db, repo, { ignoreCache, now: new Date('2026-12-14T00:02:00Z') });
    expect(third).toMatchObject({ created: 0, modified: 1, deleted: 1 });
    expect(getContextFile(db, repo.repo_id, 'data/open-evo.sqlite')!.sha256).not.toBe(sqlite.sha256);
    expect(getContextFile(db, repo.repo_id, 'package.json')).toBeNull();
    expect(getContextFile(db, repo.repo_id, 'package.json', { includeDeleted: true })!.deleted_at).toBe('2026-12-14T00:02:00.000Z');

    const evAfterModify = listContextEvents(db, { sinceCursor: ev1.next_cursor, kinds: ['context.file.changed'] });
    expect(evAfterModify.events.map((e) => [e.payload.rel_path, e.payload.change])).toEqual([
      ['data/open-evo.sqlite', 'modified'],
      ['package.json', 'deleted'],
    ]);

    // 4. Adding `private/` to `.contextignore` hard-purges previously indexed rows & search docs!
    expect(searchContextIndex(db, { query: 'TEMPORARY_PRIVATE_NOTE_TOKEN' })).toHaveLength(1);
    writeFileSync(join(repoDir, '.contextignore'), 'tests/\nverifier/\nheld-out/\nprivate/\n');
    ignoreCache.invalidate(repoDir);
    const fourth = scanRepoFiles(db, repo, { ignoreCache, now: new Date('2026-12-14T00:03:00Z') });
    expect(fourth.purged_ignored).toBe(1);
    expect(getContextFile(db, repo.repo_id, 'private/notes.md', { includeDeleted: true })).toBeNull();
    expect(searchContextIndex(db, { query: 'TEMPORARY_PRIVATE_NOTE_TOKEN' })).toEqual([]);

    // 5. Disabled repo skips scanning cleanly
    expect(setContextRepoEnabled(db, repo.repo_id, false)).toBe(true);
    const disabled = scanRepoFiles(db, { ...repo, enabled: false }, { ignoreCache });
    expect(disabled.skipped).toBe('disabled');
  });
});
