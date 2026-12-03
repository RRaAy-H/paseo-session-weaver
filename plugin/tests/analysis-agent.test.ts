import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { z } from 'zod';
import type { PaseoAgentCreateOptions, PaseoClient } from '@getpaseo/client';
import type { AgentToolContext, PluginSessionOpenRequest } from '@getpaseo/plugin/server';
import { analysisAgents } from '../server/analysis-agent.ts';
import { isAnalysisWorker } from '../../src/shared/model-settings.ts';

const dirs: string[] = [];
const makeRoot = () => {
  const dir = mkdtempSync(join(tmpdir(), 'pm-analysis-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const call = { role: 'digest' as const, model: 'fixture', system: 'Summarize', prompt: 'synthetic', maxTurns: 3,
  outputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false } };

function fixture(submit: boolean) {
  const root = makeRoot();
  const archive = vi.fn(async () => ({}));
  const create = vi.fn(async (options: PaseoAgentCreateOptions) => {
    const request = { agentId: options.agentId!, background: options.background, provider: 'claude', purpose: 'interactive',
      labels: options.labels, cwd: options.cwd, env: {}, tools: [] } as unknown as PluginSessionOpenRequest;
    expect(isAnalysisWorker(request)).toBe(true);
    expect(options.config.provider).toBe('claude/fixture');
    const opened = worker.open(request)!;
    expect(opened.tools.map(t => t.name)).toEqual(['submit_analysis']);
    const tool = opened.tools[0];
    expect(tool.input.safeParse({ text: 123 }).success).toBe(false);
    const ctx = { agent: { id: options.agentId! } } as AgentToolContext;
    return { archive, run: async () => {
      expect(() => tool.execute({ text: 'wrong job' }, { ...ctx, agent: { ...ctx.agent, id: 'other' } })).toThrow();
      if (submit) await tool.execute({ text: 'validated' }, ctx);
      return { status: 'idle', lastMessage: 'done', final: { lastUsage: { inputTokens: 12 } } };
    } };
  });
  const client = { connect: async () => {}, agents: { create, ref: () => ({ archive }) } } as unknown as PaseoClient;
  const worker = analysisAgents(client, root);
  return { worker, create, archive };
}
test('a dedicated worker receives its own schema and is archived after submission', async () => {
  const f = fixture(true);
  expect(await f.worker.run(call)).toMatchObject({ ok: true, structured: { text: 'validated' }, usage: { input_tokens: 12 }, costUsd: null });
  expect(f.archive).toHaveBeenCalledOnce();
});
test('a completed turn without a structured submission fails closed', async () => {
  const f = fixture(false);
  expect(await f.worker.run(call)).toMatchObject({ ok: false, kind: 'bad_output' });
  expect(f.archive).toHaveBeenCalledOnce();
});
test('tool-only calls without outputSchema do not require submit_analysis and accept canonical symlinked cwd', async () => {
  const base = makeRoot();
  const realState = join(base, 'real-state');
  const linkedState = join(base, 'linked-state');
  mkdirSync(realState, { recursive: true });
  symlinkSync(realState, linkedState);

  const archive = vi.fn(async () => ({}));
  let toolCalled = false;
  const create = vi.fn(async (options: PaseoAgentCreateOptions) => {
    expect(options.config.systemPrompt).not.toContain('submit_analysis');
    const request = {
      agentId: options.agentId!,
      background: options.background,
      provider: 'claude',
      purpose: 'interactive',
      labels: options.labels,
      // Paseo normalizes cwd through realpathSync.
      cwd: realpathSync(options.cwd!),
      env: {},
      tools: [],
    } as unknown as PluginSessionOpenRequest;
    const opened = worker.open(request)!;
    expect(opened.tools.map(t => t.name)).toEqual(['write_turn_headers']);
    const ctx = { agent: { id: options.agentId! } } as AgentToolContext;
    return {
      archive,
      run: async () => {
        await opened.tools[0]!.execute({ title: 'Checked symlink' }, ctx);
        return { status: 'idle', lastMessage: 'saved', final: { lastUsage: { inputTokens: 8 } } };
      },
    };
  });
  const client = { connect: async () => {}, agents: { create, ref: () => ({ archive }) } } as unknown as PaseoClient;
  const worker = analysisAgents(client, linkedState);

  const res = await worker.run({
    role: 'digest',
    model: 'fixture',
    system: 'Write headers',
    prompt: 'turns',
    maxTurns: 3,
    tools: [{
      name: 'write_turn_headers',
      description: 'Write headers',
      input: { title: z.string() },
      handler: async () => { toolCalled = true; return { text: 'accepted' }; },
    }],
  });
  expect(toolCalled).toBe(true);
  expect(res).toMatchObject({ ok: true, structured: undefined, text: 'saved' });
  expect(archive).toHaveBeenCalledOnce();
});
