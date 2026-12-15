import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { appendContextEvent, latestContextCursor } from '../../src/context/events.ts';
import { getContextFile, scanRepoFiles } from '../../src/context/file-indexer.ts';
import { indexRepoGit, registerContextRepo } from '../../src/context/repo-indexer.ts';
import {
  ContextIgnoredError,
  ContextNotFoundError,
  ctxJump,
  ctxMap,
  ctxOverview,
  ctxResolve,
  ctxSearch,
  ctxSlice,
} from '../../src/context/v2-read.ts';
import { defaultDeps } from '../../src/domain/types.ts';
import { openDb } from '../../src/server/db.ts';
import { acquireLease, applyPaseoSnapshot, bodyHash, commitBatch } from '../../src/server/ingest-repo.ts';
import { requestSessionMapNow, runSessionMap } from '../../src/understand/chapters.ts';
import type { LlmRunner } from '../../src/understand/llm.ts';

const tmpDirs: string[] = [];

function makeFixtureRepo(): { repoDir: string; sha1: string } {
  const parent = mkdtempSync(join(tmpdir(), 'sw-v2-read-'));
  tmpDirs.push(parent);
  const repoDir = join(parent, 'sample-lab');
  mkdirSync(join(repoDir, 'src'), { recursive: true });
  mkdirSync(join(repoDir, 'data'), { recursive: true });
  mkdirSync(join(repoDir, 'verifier'), { recursive: true });

  const git = (args: string[]) =>
    execFileSync('git', ['-C', repoDir, ...args], {
      encoding: 'utf8',
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    }).trim();

  git(['init', '-b', 'main']);
  git(['config', 'user.name', 'Lab User']);
  git(['config', 'user.email', 'lab@example.com']);

  writeFileSync(join(repoDir, '.contextignore'), 'verifier/\n');
  writeFileSync(join(repoDir, 'src/model.ts'), 'line1: export const ALPHA = 1;\nline2: export const BETA = 2;\nline3: export const GAMMA = 3;\n');
  writeFileSync(join(repoDir, 'data/open-evo.sqlite'), Buffer.from('SQLite format 3\0RAW_DB_BYTES'));
  writeFileSync(join(repoDir, 'verifier/eval.py'), 'SECRET_EVAL = "DO_NOT_LEAK"\n');

  git(['add', '.']);
  git(['commit', '-m', 'feat: initial model and data']);
  const sha1 = git(['rev-parse', 'HEAD']);
  return { repoDir, sha1 };
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Layer 1 progressive disclosure reader (ctx_overview / ctx_map / ctx_slice / ctx_search / ctx_resolve / ctx_jump)', () => {
  it('supports L2 -> L1 -> L0 progressive drill-down, staleness detection, metadata_only protection, and .contextignore refusal', async () => {
    const db = openDb(':memory:');
    const { repoDir, sha1 } = makeFixtureRepo();
    const now = new Date('2026-12-14T03:00:00.000Z');

    const repo = (await registerContextRepo(db, { hostId: 'mac-mini', path: repoDir, now }))!;
    await indexRepoGit(db, repo, { now });
    scanRepoFiles(db, repo, { now });

    // Seed one Paseo session with 1 live turn + 1 woven chapter
    const src = { sourceId: 'paseo-mac', machine: 'mac-mini', serverId: 'srv-mac' };
    const lease = acquireLease(db, src, { source_id: src.sourceId, instance_id: 'i1', server_id: src.serverId, collector_version: '0.3.0' }, now);
    applyPaseoSnapshot(db, src, {
      source_id: src.sourceId,
      instance_id: 'i1',
      lease_epoch: lease.lease_epoch,
      collector_version: '0.3.0',
      snapshot_rev: 1,
      complete: true,
      daemon: { server_id: src.serverId, status: 'connected', error: null },
      agents: [{
        agent_id: 'agent-lab-1',
        provider: 'claude',
        native_id: 'native-lab-session-001',
        native_id_origin: 'runtime',
        cwd: repoDir,
        workspace_id: 'ws-lab',
        project_name: 'sample-lab',
        title: 'Tune model constants',
        status: 'idle',
        raw_status: 'idle',
        attention: null,
        lifecycle: 'live',
        content: 'current',
        workspace: null,
      }],
    }, now);

    const batch = {
      source_id: src.sourceId,
      instance_id: 'i1',
      lease_epoch: lease.lease_epoch,
      batch_id: 'b1',
      agent_id: 'agent-lab-1',
      base: null,
      next: { epoch: 'e1', seq: 2 },
      reset: null,
      gaps: [],
      filtered: {},
      events: [
        {
          key: 'u1',
          stable_id: true,
          epoch: 'e1',
          seq_start: 1,
          seq_end: 1,
          kind: 'user' as const,
          item_type: 'user_message',
          ts: '2026-12-14T03:00:05.000Z',
          backfill: false,
          text: 'Inspect src/model.ts ALPHA constant',
          text_truncated: null,
          tool: null,
          turn_id: 't1',
        },
        {
          key: 'a1',
          stable_id: true,
          epoch: 'e1',
          seq_start: 2,
          seq_end: 2,
          kind: 'assistant' as const,
          item_type: 'assistant_message',
          ts: '2026-12-14T03:00:10.000Z',
          backfill: false,
          text: 'ALPHA is set to 1 in `src/model.ts` and open-evo sqlite is indexed.',
          text_truncated: null,
          tool: null,
          turn_id: 't1',
        },
      ],
    };
    const ack = commitBatch(db, src, batch, bodyHash(batch), new Date('2026-12-14T03:00:10.000Z'));

    requestSessionMapNow(db, new Date('2026-12-14T03:00:15.000Z'), ack.session_key);
    const runner: LlmRunner = async (call) => {
      await call.tools![0]!.handler({
        header: {
          title: '模型常量检查',
          goal: { text: '确认模型常量与实验库状态', turns: [1] },
          state: { text: '已完成常量核对', turns: [1] },
          next: null,
        },
        chapters: [{
          first_turn: 1,
          last_turn: 1,
          tag: '模型配置',
          parent_chapter: null,
          relation: null,
          title: '检查 ALPHA 常量',
          asked: { text: '查看模型文件里的 ALPHA 常量', turns: [1] },
          outcome: { text: '确认 ALPHA 为 1 且数据文件已索引', turns: [1] },
          key_moments: [{ kind: 'result', text: '确认 ALPHA=1', turn: 1 }],
        }],
      });
      return { ok: true, text: 'ok', structured: null, usage: { input_tokens: 10, output_tokens: 10, cache_read_tokens: 0 }, costUsd: 0, durationMs: 5 };
    };
    await runSessionMap(db, defaultDeps(), runner, ack.session_key, { model: 'test/m' });

    // 1. ctx_overview (cold L2)
    const ov = ctxOverview(db, { scope: { repo: repo.repo_id } });
    expect(ov.incremental).toBe(false);
    expect(ov.repos).toHaveLength(1);
    expect(ov.repos[0]).toMatchObject({ repo_id: 'sample-lab', indexed_files: 3, metadata_only_files: 1 });
    expect(ov.sessions).toHaveLength(1);
    const sessionUriStr = ov.sessions[0]!.uri;

    // 1b. ctx_overview incremental with since_cursor
    const cursorBeforeUpdate = latestContextCursor(db);
    writeFileSync(join(repoDir, 'src/model.ts'), 'line1: export const ALPHA = 99;\nline2: export const BETA = 2;\nline3: export const GAMMA = 3;\n');
    scanRepoFiles(db, repo, { now: new Date('2026-12-14T03:05:00.000Z') });
    appendContextEvent(db, {
      kind: 'context.agent.attention',
      uri: sessionUriStr,
      scopeRepo: repo.repo_id,
      scopeSession: sessionUriStr,
      payload: { agent_id: 'agent-lab-1', host: 'mac-mini', state: 'pending', kind: 'permission' },
      ts: '2026-12-14T03:05:01.000Z',
    });

    const inc = ctxOverview(db, { scope: { repo: repo.repo_id }, sinceCursor: cursorBeforeUpdate });
    expect(inc.incremental).toBe(true);
    expect(inc.changed_files.map((f) => f.rel_path)).toEqual(['src/model.ts']);
    expect(inc.attention).toHaveLength(1);
    expect(inc.attention[0]!.state).toBe('pending');
    expect(inc.next_cursor).not.toBe(cursorBeforeUpdate);

    // 2. ctx_map across all 3 schemes
    const sMap = ctxMap(db, sessionUriStr);
    expect(sMap.kind).toBe('session');
    if (sMap.kind === 'session') {
      expect(sMap.chapters).toHaveLength(1);
      expect(sMap.chapters[0]!.uri).toBe(`${sessionUriStr}#chapter/1`);
      expect(sMap.chapters[0]!.key_moments[0]!.turn_uri).toBe(`${sessionUriStr}#turn/1`);
    }

    const gMap = ctxMap(db, `ctx://git/${repo.repo_id}`, { depth: 2 });
    expect(gMap.kind).toBe('git');
    if (gMap.kind === 'git') {
      expect(gMap.commits).toHaveLength(1);
      expect(gMap.commits[0]!.redacted_files_count).toBe(1);
      expect(gMap.commits[0]!.files?.map((f) => f.rel_path)).toEqual(['.contextignore', 'data/open-evo.sqlite', 'src/model.ts']);
    }

    const fMap = ctxMap(db, `ctx://file/${repo.repo_id}`, { depth: 1 });
    expect(fMap.kind).toBe('file_map');
    if (fMap.kind === 'file_map') {
      expect(fMap.directories.map((d) => [d.path, d.metadata_only_files])).toEqual([
        ['data', 1],
        ['src', 0],
      ]);
    }
    expect(() => ctxMap(db, `ctx://file/${repo.repo_id}/verifier`)).toThrow(ContextIgnoredError);

    // 3. ctx_slice across all 3 schemes + staleness + metadata_only + .contextignore guard
    const turnSlice = await ctxSlice(db, `${sessionUriStr}#turn/1`, { maxBytes: 512 });
    expect(turnSlice.kind).toBe('session_turn');
    expect(turnSlice.content).toContain('ALPHA is set to 1');

    const gitFileSlice = await ctxSlice(db, `ctx://git/${repo.repo_id}@${sha1}:src/model.ts#L1-L2`);
    expect(gitFileSlice.kind).toBe('git_file');
    expect(gitFileSlice.content).toBe('line1: export const ALPHA = 1;\nline2: export const BETA = 2;');

    const modelFile = getContextFile(db, repo.repo_id, 'src/model.ts')!;
    const freshFileSlice = await ctxSlice(db, `ctx://file/${repo.repo_id}/src/model.ts@${modelFile.sha256.slice(0, 12)}#L1-L1`);
    expect(freshFileSlice.stale).toBe(false);
    expect(freshFileSlice.content).toBe('line1: export const ALPHA = 99;');

    const staleFileSlice = await ctxSlice(db, `ctx://file/${repo.repo_id}/src/model.ts@deadbeefcafe#L1-L1`);
    expect(staleFileSlice.stale).toBe(true);
    expect(staleFileSlice.pinned_hash).toBe('deadbeefcafe');

    // SQLite metadata_only MUST NOT dump raw binary bytes
    const sqliteSlice = await ctxSlice(db, `ctx://file/${repo.repo_id}/data/open-evo.sqlite`);
    expect(sqliteSlice.metadata_only).toBe(true);
    expect(sqliteSlice.content).toBe('');
    expect(sqliteSlice.local_path).toContain('open-evo.sqlite');

    // Ignored files refused with ContextIgnoredError (403)
    await expect(ctxSlice(db, `ctx://file/${repo.repo_id}/verifier/eval.py`)).rejects.toThrow(ContextIgnoredError);
    await expect(ctxSlice(db, `ctx://git/${repo.repo_id}@${sha1}:verifier/eval.py`)).rejects.toThrow(ContextIgnoredError);
    await expect(ctxSlice(db, `ctx://file/${repo.repo_id}/does-not-exist.ts`)).rejects.toThrow(ContextNotFoundError);

    // 4. ctx_search
    const search = ctxSearch(db, { query: 'ALPHA', scope: { repo: repo.repo_id } });
    expect(search.hits.length).toBeGreaterThanOrEqual(2);
    expect(search.hits.every((h) => !h.title.includes('verifier'))).toBe(true);

    // 5. ctx_resolve & ctx_jump
    const resolvedSession = ctxResolve(db, `${sessionUriStr}#turn/1`);
    expect(resolvedSession.exists).toBe(true);
    expect(resolvedSession.target).toMatchObject({
      type: 'paseo_agent_turn',
      agent_id: 'agent-lab-1',
      server_id: 'srv-mac',
      turn: 1,
    });

    const resolvedIgnored = ctxResolve(db, `ctx://file/${repo.repo_id}/verifier/eval.py`);
    expect(resolvedIgnored).toMatchObject({ exists: false, ignored: true, target: null });
    await expect(ctxJump(db, `ctx://file/${repo.repo_id}/verifier/eval.py`)).rejects.toThrow(ContextIgnoredError);

    let dispatchedUri = '';
    const jumped = await ctxJump(db, `${sessionUriStr}#turn/1`, {
      dispatcher: (r) => {
        dispatchedUri = r.uri;
        return true;
      },
    });
    expect(jumped.ok).toBe(true);
    expect(jumped.dispatched).toBe(true);
    expect(dispatchedUri).toBe(`${sessionUriStr}#turn/1`);

    const headless = await ctxJump(db, `${sessionUriStr}#turn/1`);
    expect(headless.ok).toBe(true);
    expect(headless.dispatched).toBe(false);
  });
});
