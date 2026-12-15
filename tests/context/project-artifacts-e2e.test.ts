import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { latestContextCursor } from '../../src/context/events.ts';
import { scanRepoFiles } from '../../src/context/file-indexer.ts';
import { indexRepoGit, registerContextRepo } from '../../src/context/repo-indexer.ts';
import { defaultDeps } from '../../src/domain/types.ts';
import type { ServerConfig } from '../../src/server/config.ts';
import { openDb } from '../../src/server/db.ts';
import { createApp } from '../../src/server/http.ts';
import { acquireLease, applyPaseoSnapshot, bodyHash, commitBatch } from '../../src/server/ingest-repo.ts';
import { requestSessionMapNow, runSessionMap } from '../../src/understand/chapters.ts';
import type { LlmRunner } from '../../src/understand/llm.ts';

// End-to-end validation of the full 3-layer architecture (ODS -> DWD/DWS -> ADS) documented in
// `skills/session-weaver-project-dashboard/SKILL.md`:
//   - Layer 1: Session Weaver (domain-agnostic 3-source indexing + ctx:// + .contextignore + REST/SSE)
//   - Layer 2: Project Artifacts (Domain IR validated with Zod, deterministic SQLite hard-data extractor,
//              human_locked overwrite guard, atomic writes + last_cursor commit)
//   - Layer 3: Custom Dashboard consumer (reads only Project Artifacts, clicks ctx:// jump back to Paseo,
//              detects stale pinned file hashes)

const tmpDirs: string[] = [];

function makeTempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sw-e2e-project-'));
  tmpDirs.push(dir);
  return dir;
}

function runGit(cwd: string, args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }).trim();
}

function atomicWriteJson(filePath: string, data: unknown): void {
  const tmp = `${filePath}.tmp.${process.pid}`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  renameSync(tmp, filePath);
}

// Step 1: Project-owned Domain IR Schemas (lives in project repo, NEVER inside Session Weaver core!)
const DecisionRecordSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  rationale: z.string().min(1),
  status: z.enum(['proposed', 'verified', 'superseded']),
  evidence: z.array(z.string().startsWith('ctx://')).min(1),
  human_locked: z.boolean(),
  locked_by: z.string().optional(),
  suggested_update: z.string().optional(),
});

const DecisionsArtifactSchema = z.object({
  version: z.literal(1),
  decisions: z.array(DecisionRecordSchema),
});

const MetricsArtifactSchema = z.object({
  version: z.literal(1),
  source_uri: z.string().startsWith('ctx://file/'),
  total_generations: z.number().int().nonnegative(),
  best_generation: z.string(),
  best_score: z.number(),
  latest_commit_uri: z.string().startsWith('ctx://git/'),
  latest_session_uri: z.string().startsWith('ctx://session/'),
});

const CursorArtifactSchema = z.object({
  last_cursor: z.string().regex(/^c:\d+$/),
  updated_at: z.string(),
});

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Phase 3 E2E: Layer 1 Context Engine -> Incremental Project Artifacts Pipeline -> Custom Dashboard', () => {
  it('fuses deterministic SQLite hard data with semantic session/git context, honors human_locked & .contextignore, and jumps back to Paseo', async () => {
    const centerDb = openDb(':memory:');
    const root = makeTempRoot();
    const repoDir = join(root, 'evo-benchmark');
    const artifactsDir = join(repoDir, '.project-artifacts');
    mkdirSync(join(repoDir, 'src'), { recursive: true });
    mkdirSync(join(repoDir, 'data'), { recursive: true });
    mkdirSync(join(repoDir, 'verifier'), { recursive: true });
    mkdirSync(join(repoDir, 'held-out'), { recursive: true });
    mkdirSync(artifactsDir, { recursive: true });

    // --- Step 1: Initialize repo, physical .contextignore, real SQLite hard data, and initial human-locked artifact ---
    runGit(repoDir, ['init', '-b', 'main']);
    runGit(repoDir, ['config', 'user.name', 'Researcher']);
    runGit(repoDir, ['config', 'user.email', 'researcher@example.com']);

    writeFileSync(
      join(repoDir, '.contextignore'),
      ['tests/', 'verifier/', 'held-out/', '.project-artifacts/cursor.json'].join('\n') + '\n',
    );
    writeFileSync(join(repoDir, 'src/mutator.ts'), 'export const MUTATION_RATE = 0.10;\n');
    writeFileSync(join(repoDir, 'verifier/grader.py'), 'def grade(x): return "SECRET_GRADER_KEY"\n');
    writeFileSync(join(repoDir, 'held-out/test_cases.json'), '{"cases":[1,2,3]}\n');

    // Create a real SQLite experiment DB (hard data -> MUST be classified `metadata_only` by Session Weaver)
    const evoDbPath = join(repoDir, 'data/open-evo.sqlite');
    const evoDb = new DatabaseSync(evoDbPath);
    evoDb.exec('CREATE TABLE generations (id TEXT PRIMARY KEY, score REAL NOT NULL, note TEXT NOT NULL)');
    evoDb.prepare('INSERT INTO generations VALUES (?, ?, ?)').run('gen_1', 0.72, 'baseline');
    evoDb.prepare('INSERT INTO generations VALUES (?, ?, ?)').run('gen_2', 0.81, 'adaptive step');
    evoDb.close();

    runGit(repoDir, ['add', '.']);
    runGit(repoDir, ['commit', '-m', 'chore: initialize evo-benchmark']);

    const now0 = new Date('2026-12-15T00:00:00.000Z');
    const repo = (await registerContextRepo(centerDb, { hostId: 'mac-mini', path: repoDir, now: now0 }))!;
    await indexRepoGit(centerDb, repo, { now: now0 });
    scanRepoFiles(centerDb, repo, { now: now0 });

    const initialCursor = latestContextCursor(centerDb);
    // Initial Project Artifacts with a human-locked decision that automated updates MUST NEVER overwrite!
    const initialDecisions = DecisionsArtifactSchema.parse({
      version: 1,
      decisions: [
        {
          id: 'dec-001',
          title: 'Keep held-out split strictly outside agent context',
          rationale: 'Human-approved benchmark integrity policy.',
          status: 'verified',
          evidence: [`ctx://file/${repo.repo_id}/.contextignore`],
          human_locked: true,
          locked_by: 'human',
        },
      ],
    });
    atomicWriteJson(join(artifactsDir, 'decisions.json'), initialDecisions);
    atomicWriteJson(join(artifactsDir, 'cursor.json'), CursorArtifactSchema.parse({
      last_cursor: initialCursor,
      updated_at: now0.toISOString(),
    }));

    // Boot Layer 1 HTTP/SSE center with a live Paseo jump dispatcher
    const jumpCalls: Array<{ uri: string; targetType: string; agentId?: string | null; turn?: number }> = [];
    const config: ServerConfig = {
      port: 0,
      listen: '127.0.0.1',
      userToken: 'admin-secret',
      mcpToken: 'mcp-readonly-token',
      collectors: {},
    };
    const app = createApp(centerDb, config, () => new Date('2026-12-15T00:10:00.000Z'), undefined, {
      jumpDispatcher: (resolved) => {
        if (!resolved.target) return false;
        jumpCalls.push({
          uri: resolved.uri,
          targetType: resolved.target.type,
          ...(resolved.target.type === 'paseo_agent_turn'
            ? { agentId: resolved.target.agent_id, turn: resolved.target.turn }
            : {}),
        });
        return true;
      },
    });
    const mcpHeaders = { Authorization: 'Bearer mcp-readonly-token' };

    // Verify physical `.contextignore` isolation before running the pipeline
    const blockedVerifier = await app.request(
      `/api/v2/context/slice?uri=${encodeURIComponent(`ctx://file/${repo.repo_id}/verifier/grader.py`)}`,
      { headers: mcpHeaders },
    );
    expect(blockedVerifier.status).toBe(403);
    expect((await blockedVerifier.json() as { error: string }).error).toBe('ignored_by_contextignore');

    // --- Step 2: Subscribe to SSE stream, mutate hard SQLite DB + Git + Paseo Session, and run incremental updater ---
    const sseAbort = new AbortController();
    const sseRes = await app.request(
      `/api/v2/context/events?scope_repo=${encodeURIComponent(repo.repo_id)}&since_cursor=${encodeURIComponent(initialCursor)}`,
      { headers: mcpHeaders, signal: sseAbort.signal },
    );
    expect(sseRes.status).toBe(200);
    const sseReader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let sseLog = '';

    // 2a. Update real SQLite hard data (`gen_3`, score = 0.94) + source code + ignored verifier file, then commit!
    const evoDb2 = new DatabaseSync(evoDbPath);
    evoDb2.prepare('INSERT INTO generations VALUES (?, ?, ?)').run('gen_3', 0.94, 'cosine annealing mutator');
    evoDb2.close();
    writeFileSync(join(repoDir, 'src/mutator.ts'), 'export const MUTATION_RATE = 0.05; // cosine annealing\n');
    writeFileSync(join(repoDir, 'verifier/grader.py'), 'def grade(x): return "SECRET_GRADER_V2"\n');
    runGit(repoDir, ['add', '.']);
    runGit(repoDir, ['commit', '-m', 'feat: lower mutation rate with cosine annealing']);

    const now1 = new Date('2026-12-15T00:05:00.000Z');
    await indexRepoGit(centerDb, repo, { now: now1 });
    scanRepoFiles(centerDb, repo, { now: now1 });

    // 2b. Ingest a live Paseo session turn + woven chapter explaining the decision
    const src = { sourceId: 'paseo-mac', machine: 'mac-mini', serverId: 'srv-mac' };
    const lease = acquireLease(centerDb, src, { source_id: src.sourceId, instance_id: 'inst-e2e', server_id: src.serverId, collector_version: '0.3.0' }, now1);
    applyPaseoSnapshot(centerDb, src, {
      source_id: src.sourceId,
      instance_id: 'inst-e2e',
      lease_epoch: lease.lease_epoch,
      collector_version: '0.3.0',
      snapshot_rev: 1,
      complete: true,
      daemon: { server_id: src.serverId, status: 'connected', error: null },
      agents: [{
        agent_id: 'ag-evo-1',
        provider: 'claude',
        native_id: 'native-evo-session-99',
        native_id_origin: 'runtime',
        cwd: repoDir,
        workspace_id: 'ws-evo',
        project_name: 'evo-benchmark',
        title: 'Run gen_3 cosine annealing sweep',
        status: 'idle',
        raw_status: 'idle',
        attention: null,
        lifecycle: 'live',
        content: 'current',
        workspace: null,
      }],
    }, now1);
    const batch = {
      source_id: src.sourceId,
      instance_id: 'inst-e2e',
      lease_epoch: lease.lease_epoch,
      batch_id: 'b-evo-1',
      agent_id: 'ag-evo-1',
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
          ts: '2026-12-15T00:05:10.000Z',
          backfill: false,
          text: 'Try cosine annealing at 0.05 mutation rate for gen_3',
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
          ts: '2026-12-15T00:05:20.000Z',
          backfill: false,
          text: 'Adopted MUTATION_RATE=0.05 with cosine annealing in `src/mutator.ts`; gen_3 logged to open-evo.sqlite.',
          text_truncated: null,
          tool: null,
          turn_id: 't1',
        },
      ],
    };
    const ack = commitBatch(centerDb, src, batch, bodyHash(batch), new Date('2026-12-15T00:05:20.000Z'));
    requestSessionMapNow(centerDb, new Date('2026-12-15T00:05:25.000Z'), ack.session_key);
    const mapRunner: LlmRunner = async (call) => {
      await call.tools![0]!.handler({
        header: {
          title: 'gen_3 退火调参',
          goal: { text: '验证余弦退火变异率对进化得分的提升', turns: [1] },
          state: { text: '已切到 0.05 变异率并落盘 gen_3 结果', turns: [1] },
          next: null,
        },
        chapters: [{
          first_turn: 1,
          last_turn: 1,
          tag: '变异策略',
          parent_chapter: null,
          relation: null,
          title: '切换余弦退火变异率',
          asked: { text: '在 gen_3 上试验 0.05 余弦退火变异率', turns: [1] },
          outcome: { text: '已更新 mutator.ts 并将 gen_3 写入实验库', turns: [1] },
          key_moments: [{ kind: 'decision', text: '采用 0.05 余弦退火变异率作为新默认策略', turn: 1 }],
        }],
      });
      return { ok: true, text: 'ok', structured: null, usage: { input_tokens: 10, output_tokens: 10, cache_read_tokens: 0 }, costUsd: 0, durationMs: 5 };
    };
    await runSessionMap(centerDb, defaultDeps(), mapRunner, ack.session_key, { model: 'test/m' });

    // Drain SSE until all 4 event types arrive in real time!
    while (!sseLog.includes('event: context.chapter.updated')) {
      const { value, done } = await sseReader.read();
      if (done) break;
      sseLog += decoder.decode(value, { stream: true });
    }
    sseAbort.abort();
    await sseReader.cancel().catch(() => {});

    expect(sseLog).toContain('event: context.repo.committed');
    expect(sseLog).toContain('event: context.file.changed');
    expect(sseLog).toContain('event: context.turn.completed');
    expect(sseLog).toContain('event: context.chapter.updated');
    // `.contextignore` paths NEVER appear in SSE stream!
    expect(sseLog).not.toContain('verifier/grader.py');

    // 2c. Project incremental pipeline reacts using ONLY read-only `mcpToken` + `last_cursor`
    const savedCursor = CursorArtifactSchema.parse(JSON.parse(readFileSync(join(artifactsDir, 'cursor.json'), 'utf8')));
    const ovRes = await app.request(
      `/api/v2/context/overview?repo=${encodeURIComponent(repo.repo_id)}&since_cursor=${encodeURIComponent(savedCursor.last_cursor)}`,
      { headers: mcpHeaders },
    );
    expect(ovRes.status).toBe(200);
    const ov = (await ovRes.json()) as {
      next_cursor: string;
      sessions: Array<{ uri: string }>;
      repos: Array<{ uri: string; head_sha: string }>;
      changed_files: Array<{ uri: string; rel_path: string; index_mode: string }>;
    };

    const sqliteChange = ov.changed_files.find((f) => f.rel_path === 'data/open-evo.sqlite');
    expect(sqliteChange).toMatchObject({ index_mode: 'metadata_only' });
    const mutatorChange = ov.changed_files.find((f) => f.rel_path === 'src/mutator.ts')!;

    // Verify `ctx_slice` on SQLite refuses to dump raw binary bytes and gives deterministic `local_path`
    const sqliteSliceRes = await app.request(
      `/api/v2/context/slice?uri=${encodeURIComponent(sqliteChange!.uri)}`,
      { headers: mcpHeaders },
    );
    const sqliteSlice = (await sqliteSliceRes.json()) as { metadata_only: boolean; content: string; local_path: string };
    expect(sqliteSlice.metadata_only).toBe(true);
    expect(sqliteSlice.content).toBe('');

    // Deterministic script reads SQLite directly (ZERO LLM guessing on numbers!)
    const roDb = new DatabaseSync(sqliteSlice.local_path, { readOnly: true });
    const stats = roDb
      .prepare('SELECT count(*) AS total, (SELECT id FROM generations ORDER BY score DESC LIMIT 1) AS best_id, max(score) AS best_score FROM generations')
      .get() as { total: number; best_id: string; best_score: number };
    roDb.close();

    // Progressive L1 drill-down on session & git commit for semantic rationale + ctx:// URIs
    const sessionUriStr = ov.sessions[0]!.uri;
    const sessionMapRes = await app.request(`/api/v2/context/map?ref=${encodeURIComponent(sessionUriStr)}`, { headers: mcpHeaders });
    const sessionMap = (await sessionMapRes.json()) as {
      chapters: Array<{ key_moments: Array<{ kind: string; text: string; turn_uri: string }> }>;
    };
    const keyDecision = sessionMap.chapters[0]!.key_moments[0]!;

    const gitMapRes = await app.request(`/api/v2/context/map?ref=${encodeURIComponent(ov.repos[0]!.uri)}&depth=2`, { headers: mcpHeaders });
    const gitMap = (await gitMapRes.json()) as {
      commits: Array<{ uri: string; redacted_files_count: number; files: Array<{ rel_path: string }> }>;
    };
    expect(gitMap.commits[0]!.redacted_files_count).toBe(2); // verifier/grader.py + .project-artifacts/cursor.json stripped!
    expect(gitMap.commits[0]!.files.map((f) => f.rel_path)).not.toContain('verifier/grader.py');
    expect(gitMap.commits[0]!.files.map((f) => f.rel_path)).not.toContain('.project-artifacts/cursor.json');

    // Merge artifacts respecting `human_locked: true` + Schema validation + atomic commit
    const priorDecisions = DecisionsArtifactSchema.parse(JSON.parse(readFileSync(join(artifactsDir, 'decisions.json'), 'utf8')));
    const mergedDecisions = DecisionsArtifactSchema.parse({
      version: 1,
      decisions: [
        // Existing human_locked record MUST NOT be overwritten; attach optional suggested_update instead
        ...priorDecisions.decisions.map((d) =>
          d.human_locked ? { ...d, suggested_update: 'Automated check confirmed .contextignore active.' } : d,
        ),
        {
          id: 'dec-002',
          title: keyDecision.text,
          rationale: `gen_3 reached score ${stats.best_score} after cosine annealing update.`,
          status: 'proposed',
          evidence: [keyDecision.turn_uri, gitMap.commits[0]!.uri, mutatorChange.uri, sqliteChange!.uri],
          human_locked: false,
        },
      ],
    });
    const nextMetrics = MetricsArtifactSchema.parse({
      version: 1,
      source_uri: sqliteChange!.uri,
      total_generations: Number(stats.total),
      best_generation: stats.best_id,
      best_score: Number(stats.best_score),
      latest_commit_uri: gitMap.commits[0]!.uri,
      latest_session_uri: sessionUriStr,
    });

    atomicWriteJson(join(artifactsDir, 'decisions.json'), mergedDecisions);
    atomicWriteJson(join(artifactsDir, 'metrics.json'), nextMetrics);
    atomicWriteJson(join(artifactsDir, 'cursor.json'), CursorArtifactSchema.parse({
      last_cursor: ov.next_cursor,
      updated_at: new Date('2026-12-15T00:06:00.000Z').toISOString(),
    }));

    // --- Step 3: Custom Dashboard consumes ONLY Project Artifacts + clicks ctx:// jump back to Paseo ---
    const dashDecisions = DecisionsArtifactSchema.parse(JSON.parse(readFileSync(join(artifactsDir, 'decisions.json'), 'utf8')));
    const dashMetrics = MetricsArtifactSchema.parse(JSON.parse(readFileSync(join(artifactsDir, 'metrics.json'), 'utf8')));

    // Human-locked decision stayed untouched!
    expect(dashDecisions.decisions[0]!.title).toBe('Keep held-out split strictly outside agent context');
    expect(dashDecisions.decisions[0]!.human_locked).toBe(true);
    // Fused deterministic metrics + semantic provenance
    expect(dashMetrics).toMatchObject({ total_generations: 3, best_generation: 'gen_3', best_score: 0.94 });

    // Clicking the decision's ctx://session/...#turn/1 citation jumps straight to Paseo agent turn!
    const jumpTurnRes = await app.request('/api/v2/context/jump', {
      method: 'POST',
      headers: { ...mcpHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ uri: dashDecisions.decisions[1]!.evidence[0] }),
    });
    expect(jumpTurnRes.status).toBe(200);
    expect(await jumpTurnRes.json()).toMatchObject({ ok: true, dispatched: true });
    expect(jumpCalls[0]).toMatchObject({ targetType: 'paseo_agent_turn', agentId: 'ag-evo-1', turn: 1 });

    // Editing src/mutator.ts later makes the pinned `@hash` citation stale on `ctx_resolve`!
    writeFileSync(join(repoDir, 'src/mutator.ts'), 'export const MUTATION_RATE = 0.02;\n');
    const resolveStaleRes = await app.request(
      `/api/v2/context/resolve?uri=${encodeURIComponent(mutatorChange.uri)}`,
      { headers: mcpHeaders },
    );
    expect(resolveStaleRes.status).toBe(200);
    expect(await resolveStaleRes.json()).toMatchObject({ exists: true, stale: true });
  });
});
