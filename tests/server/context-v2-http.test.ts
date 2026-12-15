import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { appendContextEvent } from '../../src/context/events.ts';
import { scanRepoFiles } from '../../src/context/file-indexer.ts';
import { registerContextRepo } from '../../src/context/repo-indexer.ts';
import type { ServerConfig } from '../../src/server/config.ts';
import { openDb } from '../../src/server/db.ts';
import { createApp } from '../../src/server/http.ts';

const tmpDirs: string[] = [];

function makeConfig(): ServerConfig {
  return {
    port: 0,
    listen: '127.0.0.1',
    userToken: 'admin-tok-test',
    mcpToken: 'mcp-tok-test',
    collectors: {},
    paseoCollectors: {
      'paseo-mbp': { token: 'paseo-tok-test', machine: 'mbp', serverId: 'srv-mbp' },
    },
  };
}

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sw-v2-http-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('REST /api/v2/context/*, SSE /api/v2/context/events, and POST /ingest/v2/context-events', () => {
  it('enforces mcp/admin auth, serves progressive endpoints, and returns 403 on .contextignore paths', async () => {
    const db = openDb(':memory:');
    const config = makeConfig();
    const repoDir = makeTempDir();
    mkdirSync(join(repoDir, 'held-out'), { recursive: true });
    writeFileSync(join(repoDir, '.contextignore'), 'held-out/\n');
    writeFileSync(join(repoDir, 'notes.md'), 'hello context v2 api\nsecond line\n');
    writeFileSync(join(repoDir, 'held-out/secret.json'), '{"gold":1}\n');

    const repo = (await registerContextRepo(db, { hostId: 'mac-mini', path: repoDir, requireGit: false }))!;
    scanRepoFiles(db, repo);

    const dispatched: string[] = [];
    const app = createApp(db, config, () => new Date('2026-12-14T04:00:00.000Z'), undefined, {
      jumpDispatcher: (r) => {
        dispatched.push(r.uri);
        return true;
      },
    });

    // Unauthenticated & collector tokens are rejected (401).
    expect((await app.request('/api/v2/context/overview')).status).toBe(401);
    expect((await app.request('/api/v2/context/overview', { headers: { Authorization: 'Bearer paseo-tok-test' } })).status).toBe(401);

    // Both mcp and admin tokens succeed.
    const mcpHeaders = { Authorization: 'Bearer mcp-tok-test' };
    const adminHeaders = { Authorization: 'Bearer admin-tok-test' };
    const ovMcp = await app.request('/api/v2/context/overview', { headers: mcpHeaders });
    expect(ovMcp.status).toBe(200);
    const ovJson = await ovMcp.json() as { repos: Array<{ repo_id: string }> };
    expect(ovJson.repos.map((r) => r.repo_id)).toEqual([repo.repo_id]);

    const mapAdmin = await app.request(`/api/v2/context/map?ref=${encodeURIComponent(`ctx://file/${repo.repo_id}`)}`, { headers: adminHeaders });
    expect(mapAdmin.status).toBe(200);

    const sliceOk = await app.request(`/api/v2/context/slice?uri=${encodeURIComponent(`ctx://file/${repo.repo_id}/notes.md#L1-L1`)}`, { headers: mcpHeaders });
    expect(sliceOk.status).toBe(200);
    expect((await sliceOk.json() as { content: string }).content).toBe('hello context v2 api');

    // Physical `.contextignore` 403 rejection.
    const sliceBlocked = await app.request(`/api/v2/context/slice?uri=${encodeURIComponent(`ctx://file/${repo.repo_id}/held-out/secret.json`)}`, { headers: mcpHeaders });
    expect(sliceBlocked.status).toBe(403);
    expect((await sliceBlocked.json() as { error: string }).error).toBe('ignored_by_contextignore');

    const searchRes = await app.request('/api/v2/context/search?query=context', { headers: mcpHeaders });
    expect(searchRes.status).toBe(200);
    expect((await searchRes.json() as { hits: Array<{ title: string }> }).hits.map((h) => h.title)).toContain('notes.md');

    const jumpRes = await app.request('/api/v2/context/jump', {
      method: 'POST',
      headers: { ...mcpHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ uri: `ctx://file/${repo.repo_id}/notes.md` }),
    });
    expect(jumpRes.status).toBe(200);
    expect(await jumpRes.json()).toMatchObject({ ok: true, dispatched: true });
    expect(dispatched).toHaveLength(1);
  });

  it('replays missed events via Last-Event-ID/since_cursor and streams live context_events over SSE', async () => {
    const db = openDb(':memory:');
    const config = makeConfig();
    const app = createApp(db, config, () => new Date('2026-12-14T04:05:00.000Z'));

    const e1 = appendContextEvent(db, {
      kind: 'context.file.changed',
      uri: 'ctx://file/demo/a.ts@111111111111',
      scopeRepo: 'demo',
      payload: { rel_path: 'a.ts', change: 'created' },
      ts: '2026-12-14T04:05:01.000Z',
    });
    const e2 = appendContextEvent(db, {
      kind: 'context.repo.committed',
      uri: 'ctx://git/demo@abcdef12',
      scopeRepo: 'demo',
      payload: { sha: 'abcdef12', subject: 'feat: sse' },
      ts: '2026-12-14T04:05:02.000Z',
    });

    const controller = new AbortController();
    const res = await app.request('/api/v2/context/events?scope_repo=demo', {
      headers: {
        Authorization: 'Bearer mcp-tok-test',
        'Last-Event-ID': e1.cursor,
      },
      signal: controller.signal,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    // Emit a live event shortly after stream starts.
    setTimeout(() => {
      appendContextEvent(db, {
        kind: 'context.agent.attention',
        uri: 'ctx://session/ab12cd34',
        scopeRepo: 'demo',
        scopeSession: 'ctx://session/ab12cd34',
        payload: { state: 'pending', agent_id: 'ag-1' },
        ts: '2026-12-14T04:05:03.000Z',
      });
    }, 25);

    while (!buffer.includes('context.agent.attention')) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
    }
    controller.abort();
    await reader.cancel().catch(() => {});

    expect(buffer).toContain(`id: ${e2.cursor}`);
    expect(buffer).toContain('event: context.repo.committed');
    expect(buffer).toContain('event: context.agent.attention');
    // Event 1 was at/before Last-Event-ID and must not be duplicated.
    expect(buffer).not.toContain(`id: ${e1.cursor}`);
  });

  it('accepts remote Client Mode hook events on POST /ingest/v2/context-events with source-scoped auth', async () => {
    const db = openDb(':memory:');
    const config = makeConfig();
    const app = createApp(db, config, () => new Date('2026-12-14T04:10:00.000Z'));

    // Wrong scope rejected
    const forbidden = await app.request('/ingest/v2/context-events', {
      method: 'POST',
      headers: { Authorization: 'Bearer mcp-tok-test', 'Content-Type': 'application/json' },
      body: JSON.stringify({ source_id: 'paseo-mbp', events: [{ kind: 'context.turn.completed', agent_id: 'ag-remote' }] }),
    });
    expect(forbidden.status).toBe(401);

    // Valid Paseo collector token accepted
    const ok = await app.request('/ingest/v2/context-events', {
      method: 'POST',
      headers: { Authorization: 'Bearer paseo-tok-test', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source_id: 'paseo-mbp',
        events: [
          { kind: 'context.agent.attention', agent_id: 'ag-remote', state: 'pending', request_kind: 'permission' },
          { kind: 'context.turn.completed', agent_id: 'ag-remote', turn_id: 't9', outcome: 'completed' },
        ],
      }),
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true, accepted: 2, cursor: 'c:2' });

    const ov = await app.request('/api/v2/context/overview', { headers: { Authorization: 'Bearer mcp-tok-test' } });
    const body = await ov.json() as { attention: Array<{ agent_id: string; state: string }> };
    expect(body.attention).toEqual([expect.objectContaining({ agent_id: 'ag-remote', state: 'pending' })]);
  });
});
