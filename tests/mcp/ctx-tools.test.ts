import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { scanRepoFiles } from '../../src/context/file-indexer.ts';
import { registerContextRepo } from '../../src/context/repo-indexer.ts';
import type { ServerConfig } from '../../src/server/config.ts';
import { openDb } from '../../src/server/db.ts';
import { createApp } from '../../src/server/http.ts';

const tmpDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sw-mcp-ctx-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

async function mcpRpc(app: ReturnType<typeof createApp>, token: string, body: Record<string, unknown>) {
  const res = await app.request('/mcp', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...body }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as { result?: Record<string, unknown>; error?: Record<string, unknown> };
}

describe('MCP /mcp registers ctx_* progressive tools alongside legacy pm_* tools', () => {
  it('lists and executes ctx_overview, ctx_map, ctx_slice, ctx_search, ctx_resolve, and ctx_jump over Streamable HTTP', async () => {
    const db = openDb(':memory:');
    const repoDir = makeTempDir();
    mkdirSync(join(repoDir, 'tests'), { recursive: true });
    writeFileSync(join(repoDir, '.contextignore'), 'tests/\n');
    writeFileSync(join(repoDir, 'README.md'), '# MCP Context Demo\nline2: UNIQUE_MCP_CTX_NEEDLE\n');
    writeFileSync(join(repoDir, 'tests/hidden.ts'), 'HIDDEN_TEST_NEEDLE\n');

    const repo = (await registerContextRepo(db, { hostId: 'mac', path: repoDir, requireGit: false }))!;
    scanRepoFiles(db, repo);

    const config: ServerConfig = {
      port: 0,
      listen: '127.0.0.1',
      userToken: 'u-tok',
      mcpToken: 'm-tok',
      collectors: {},
    };
    const app = createApp(db, config, () => new Date('2026-12-14T05:00:00.000Z'), undefined, {
      jumpDispatcher: () => true,
    });

    const list = await mcpRpc(app, 'm-tok', { method: 'tools/list', params: {} });
    const toolNames = ((list.result?.tools as Array<{ name: string }>) ?? []).map((t) => t.name);
    expect(toolNames).toEqual(
      expect.arrayContaining([
        'pm_overview',
        'pm_search',
        'ctx_overview',
        'ctx_map',
        'ctx_slice',
        'ctx_search',
        'ctx_resolve',
        'ctx_jump',
      ]),
    );

    const callTool = async (name: string, args: Record<string, unknown>) => {
      const res = await mcpRpc(app, 'm-tok', { method: 'tools/call', params: { name, arguments: args } });
      const content = (res.result?.content as Array<{ text: string }>)?.[0]?.text ?? '';
      return { isError: Boolean(res.result?.isError), data: JSON.parse(content) as Record<string, unknown> };
    };

    const ov = await callTool('ctx_overview', { scope: { repo: repo.repo_id } });
    expect(ov.isError).toBe(false);
    expect((ov.data.repos as Array<{ repo_id: string }>)[0]!.repo_id).toBe(repo.repo_id);

    const map = await callTool('ctx_map', { ref: `ctx://file/${repo.repo_id}` });
    expect(map.isError).toBe(false);
    expect((map.data.files as Array<{ rel_path: string }>).map((f) => f.rel_path)).toContain('README.md');

    const slice = await callTool('ctx_slice', { uri: `ctx://file/${repo.repo_id}/README.md#L2-L2` });
    expect(slice.isError).toBe(false);
    expect(slice.data.content).toBe('line2: UNIQUE_MCP_CTX_NEEDLE');

    const blocked = await callTool('ctx_slice', { uri: `ctx://file/${repo.repo_id}/tests/hidden.ts` });
    expect(blocked.isError).toBe(true);
    expect(blocked.data.error).toBe('ignored_by_contextignore');

    const search = await callTool('ctx_search', { query: 'UNIQUE_MCP_CTX_NEEDLE' });
    expect(search.isError).toBe(false);
    expect((search.data.hits as Array<{ title: string }>)[0]!.title).toBe('README.md');

    const resolved = await callTool('ctx_resolve', { uri: `ctx://file/${repo.repo_id}/README.md` });
    expect(resolved.isError).toBe(false);
    expect(resolved.data.exists).toBe(true);

    const jumped = await callTool('ctx_jump', { uri: `ctx://file/${repo.repo_id}/README.md` });
    expect(jumped.isError).toBe(false);
    expect(jumped.data).toMatchObject({ ok: true, dispatched: true });
  });
});
