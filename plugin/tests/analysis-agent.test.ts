import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import type { PaseoAgentCreateOptions, PaseoClient } from '@getpaseo/client';
import type { AgentToolContext, PluginSessionOpenRequest } from '@getpaseo/plugin/server';
import { analysisAgents } from '../server/analysis-agent.ts';
import { isAnalysisWorker } from '../../src/shared/model-settings.ts';

const root = mkdtempSync(join(tmpdir(), 'pm-analysis-'));
afterEach(() => rmSync(root, { recursive: true, force: true }));
const call = { role: 'digest' as const, model: 'fixture', system: 'Summarize', prompt: 'synthetic', maxTurns: 3,
  outputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false } };

function fixture(submit: boolean) {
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
