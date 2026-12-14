import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ContextIndexerCoordinator } from '../../src/context/coordinator.ts';
import {
  appendContextEvent,
  ContextCursorError,
  formatContextCursor,
  latestContextCursor,
  listContextEvents,
  parseContextCursor,
  subscribeContextEvents,
  type ContextEventRecord,
} from '../../src/context/events.ts';
import { listContextRepos, setContextRepoEnabled } from '../../src/context/repo-indexer.ts';
import { searchContextIndex } from '../../src/context/search-index.ts';
import { defaultDeps } from '../../src/domain/types.ts';
import { openDb, transaction } from '../../src/server/db.ts';
import { acquireLease, applyPaseoSnapshot, bodyHash, commitBatch } from '../../src/server/ingest-repo.ts';
import { requestSessionMapNow, runSessionMap } from '../../src/understand/chapters.ts';
import type { LlmRunner } from '../../src/understand/llm.ts';

const tmpDirs: string[] = [];

function makeTempGitRepo(name: string): string {
  const parent = mkdtempSync(join(tmpdir(), 'sw-coord-'));
  tmpDirs.push(parent);
  const dir = join(parent, name);
  mkdirSync(dir, { recursive: true });
  const run = (args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  run(['init', '-b', 'main']);
  run(['config', 'user.name', 'Tester']);
  run(['config', 'user.email', 'tester@example.com']);
  writeFileSync(join(dir, 'README.md'), '# Coordinate Repo\nArchitecture overview keyword: QUANTUM_BASE\n');
  run(['add', '.']);
  run(['commit', '-m', 'chore: bootstrap coordinate repo']);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('monotonic context events, cursor pagination, and transaction safety', () => {
  it('parses/formats cursors, filters events, and never delivers rolled-back transaction events', async () => {
    const db = openDb(':memory:');
    expect(latestContextCursor(db)).toBe('c:0');
    expect(parseContextCursor(null)).toBe(0);
    expect(parseContextCursor('c:42')).toBe(42);
    expect(parseContextCursor('42')).toBe(42);
    expect(formatContextCursor(7)).toBe('c:7');
    expect(() => parseContextCursor('bad')).toThrow(ContextCursorError);
    expect(() => parseContextCursor(-1)).toThrow(ContextCursorError);

    const received: ContextEventRecord[] = [];
    const unsub = subscribeContextEvents(db, (ev) => received.push(ev));

    // Committed event outside transaction delivers immediately.
    const e1 = appendContextEvent(db, {
      kind: 'context.agent.attention',
      uri: 'ctx://session/abcd1234',
      scopeSession: 'ctx://session/abcd1234',
      payload: { state: 'pending' },
      ts: '2026-12-14T00:00:01.000Z',
    });
    expect(e1.cursor).toBe('c:1');
    expect(received.map((e) => e.seq)).toEqual([1]);

    // Rolled-back transaction MUST NOT deliver phantom events.
    expect(() =>
      transaction(db, () => {
        appendContextEvent(db, {
          kind: 'context.file.changed',
          uri: 'ctx://file/demo/a.ts@1234567890ab',
          scopeRepo: 'demo',
          payload: { change: 'created' },
        });
        throw new Error('force rollback');
      }),
    ).toThrow('force rollback');

    // Committed transaction delivers via microtask.
    transaction(db, () => {
      appendContextEvent(db, {
        kind: 'context.repo.committed',
        uri: 'ctx://git/demo@deadbeef',
        scopeRepo: 'demo',
        payload: { sha: 'deadbeef' },
        ts: '2026-12-14T00:00:02.000Z',
      });
    });

    await Promise.resolve();
    expect(received.map((e) => e.kind)).toEqual(['context.agent.attention', 'context.repo.committed']);
    unsub();

    // Cursor pagination & kind filtering.
    const page1 = listContextEvents(db, { sinceCursor: 'c:0', limit: 1 });
    expect(page1.events).toHaveLength(1);
    expect(page1.has_more).toBe(true);
    const page2 = listContextEvents(db, { sinceCursor: page1.next_cursor, limit: 10 });
    expect(page2.events).toHaveLength(1);
    expect(page2.events[0]!.kind).toBe('context.repo.committed');
    expect(page2.has_more).toBe(false);
  });
});

describe('cross-source synchronization (session turns + chapters + git + files)', () => {
  it('auto-discovers local git repos from session cwd and emits/indexes all three sources cleanly', async () => {
    const db = openDb(':memory:');
    const repoDir = makeTempGitRepo('alpha-project');
    const src = { sourceId: 'paseo-local', machine: 'mac-mini', serverId: 'srv-local' };
    const now = new Date('2026-12-14T02:00:00.000Z');

    const lease = acquireLease(db, src, {
      source_id: src.sourceId,
      instance_id: 'inst-1',
      server_id: src.serverId,
      collector_version: '0.3.0',
    }, now);

    applyPaseoSnapshot(db, src, {
      source_id: src.sourceId,
      instance_id: 'inst-1',
      lease_epoch: lease.lease_epoch,
      collector_version: '0.3.0',
      snapshot_rev: 1,
      complete: true,
      daemon: { server_id: src.serverId, status: 'connected', error: null },
      agents: [
        {
          agent_id: 'agent-1',
          provider: 'claude',
          native_id: 'sess-alpha-1111',
          native_id_origin: 'runtime',
          cwd: repoDir,
          workspace_id: 'ws-1',
          project_name: 'alpha-project',
          title: 'Build context engine',
          status: 'working',
          raw_status: 'idle',
          attention: null,
          lifecycle: 'live',
          content: 'current',
          workspace: null,
        },
        {
          agent_id: 'agent-remote',
          provider: 'claude',
          native_id: 'sess-remote-2222',
          native_id_origin: 'runtime',
          cwd: '/nonexistent/remote/machine/path',
          workspace_id: 'ws-2',
          project_name: 'remote-proj',
          title: 'Remote session',
          status: 'working',
          raw_status: 'idle',
          attention: null,
          lifecycle: 'live',
          content: 'current',
          workspace: null,
        },
      ],
    }, now);

    // 1. Coordinator auto-discovers ONLY the existing local git repo (ignores nonexistent remote cwd).
    const coordinator = new ContextIndexerCoordinator(db, { hostId: 'mac-mini', watch: false });
    const summary = await coordinator.reconcileNow();
    expect(summary.discovered).toBe(1);
    expect(summary.repos_scanned).toBe(1);
    expect(summary.new_commits).toBe(1);
    expect(summary.files_changed).toBe(1);

    const repos = listContextRepos(db);
    expect(repos).toHaveLength(1);
    expect(repos[0]!.repo_id).toBe('alpha-project');

    const cursorAfterRepo = latestContextCursor(db);

    // 2. Commit a backfill batch (indexed for search, no live turn.completed spam) and a live turn batch (emits turn.completed).
    const backfillBatch = {
      source_id: src.sourceId,
      instance_id: 'inst-1',
      lease_epoch: lease.lease_epoch,
      batch_id: 'b-backfill',
      agent_id: 'agent-1',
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
          ts: '2026-12-14T02:00:01.000Z',
          backfill: true,
          text: 'Inspect QUANTUM_BASE design',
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
          ts: '2026-12-14T02:00:02.000Z',
          backfill: true,
          text: 'Reviewed architecture docs for QUANTUM_BASE.',
          text_truncated: null,
          tool: null,
          turn_id: 't1',
        },
      ],
    };
    commitBatch(db, src, backfillBatch, bodyHash(backfillBatch), now);
    expect(listContextEvents(db, { sinceCursor: cursorAfterRepo, kinds: ['context.turn.completed'] }).events).toHaveLength(0);

    const liveBatch = {
      source_id: src.sourceId,
      instance_id: 'inst-1',
      lease_epoch: lease.lease_epoch,
      batch_id: 'b-live',
      agent_id: 'agent-1',
      base: { epoch: 'e1', seq: 2 },
      next: { epoch: 'e1', seq: 4 },
      reset: null,
      gaps: [],
      filtered: {},
      events: [
        {
          key: 'u2',
          stable_id: true,
          epoch: 'e1',
          seq_start: 3,
          seq_end: 3,
          kind: 'user' as const,
          item_type: 'user_message',
          ts: '2026-12-14T02:01:00.000Z',
          backfill: false,
          text: '实现权限隔离与统一URI',
          text_truncated: null,
          tool: null,
          turn_id: 't2',
        },
        {
          key: 'a2',
          stable_id: true,
          epoch: 'e1',
          seq_start: 4,
          seq_end: 4,
          kind: 'assistant' as const,
          item_type: 'assistant_message',
          ts: '2026-12-14T02:01:05.000Z',
          backfill: false,
          text: '已完成 QUANTUM_BASE 权限隔离和统一 ctx URI 解析。',
          text_truncated: null,
          tool: null,
          turn_id: 't2',
        },
      ],
    };
    const ack = commitBatch(db, src, liveBatch, bodyHash(liveBatch), new Date('2026-12-14T02:01:05.000Z'));

    const turnEvents = listContextEvents(db, { sinceCursor: cursorAfterRepo, kinds: ['context.turn.completed'] });
    expect(turnEvents.events).toHaveLength(1);
    expect(turnEvents.events[0]!.scope_repo).toBe('alpha-project');
    expect(turnEvents.events[0]!.uri).toMatch(/^ctx:\/\/session\/[a-z0-9-]+#turn\/2$/);

    // 3. Weaving Session Map emits `context.chapter.updated` and indexes chapters + session header.
    const cursorBeforeChapter = latestContextCursor(db);
    requestSessionMapNow(db, new Date('2026-12-14T02:01:10.000Z'), ack.session_key);
    const mapRunner: LlmRunner = async (call) => {
      const tool = call.tools![0]!;
      const res = await tool.handler({
        header: {
          title: '搭建三层上下文基座',
          goal: { text: '建立领域无关的三源上下文基座', turns: [1, 2] },
          state: { text: '已完成权限隔离与统一URI实现', turns: [2] },
          next: null,
        },
        chapters: [
          {
            first_turn: 1,
            last_turn: 2,
            tag: '上下文基座',
            parent_chapter: null,
            relation: null,
            title: '落地权限隔离与统一URI',
            asked: { text: '盘点架构并落地权限隔离与统一URI', turns: [1, 2] },
            outcome: { text: '完成 QUANTUM_BASE 权限校验与统一解析', turns: [2] },
            key_moments: [{ kind: 'decision', text: '采用独立 context_search_index 隔离旧表', turn: 2 }],
          },
        ],
      });
      expect(res.isError).not.toBe(true);
      return {
        ok: true,
        text: 'ok',
        structured: null,
        usage: { input_tokens: 50, output_tokens: 50, cache_read_tokens: 0 },
        costUsd: 0.001,
        durationMs: 10,
      };
    };

    const mapped = await runSessionMap(db, defaultDeps(), mapRunner, ack.session_key, { model: 'test/model' });
    expect(mapped).toEqual({ status: 'mapped', asOfTurn: 2 });

    const chapterEvents = listContextEvents(db, { sinceCursor: cursorBeforeChapter, kinds: ['context.chapter.updated'] });
    expect(chapterEvents.events).toHaveLength(1);
    expect(chapterEvents.events[0]!.scope_repo).toBe('alpha-project');
    expect(chapterEvents.events[0]!.uri).toMatch(/^ctx:\/\/session\/[a-z0-9-]+#chapter\/1$/);

    // 4. Unified cross-source search finds file + turn + chapter hits for QUANTUM_BASE, plus 2-char CJK fallback ("权限").
    const crossHits = searchContextIndex(db, { query: 'QUANTUM_BASE', scopeRepo: 'alpha-project' });
    expect(new Set(crossHits.map((h) => h.kind))).toEqual(new Set(['file', 'turn', 'chapter']));

    const shortCjkHits = searchContextIndex(db, { query: '权限', scopeRepo: 'alpha-project' });
    expect(shortCjkHits.length).toBeGreaterThanOrEqual(2);

    const incrementalHits = searchContextIndex(db, { query: 'QUANTUM_BASE', sinceCursor: cursorBeforeChapter });
    expect(incrementalHits.map((h) => h.kind)).toEqual(['chapter']);

    // 5. Disabling repo stops scanning it on subsequent reconciles.
    setContextRepoEnabled(db, 'alpha-project', false);
    const afterDisable = await coordinator.reconcileNow();
    expect(afterDisable.repos_scanned).toBe(0);
    coordinator.stop();
  });
});
