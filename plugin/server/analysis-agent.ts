import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { PaseoClient } from '@getpaseo/client';
import { defineAgentTool, type PluginSessionOpenRequest } from '@getpaseo/plugin/server';
import { z } from 'zod';

import { DEFAULT_LLM_TIMEOUT_MS } from '../../src/understand/agent-sdk.ts';
import type { LlmCall, LlmErrorKind, LlmRunner } from '../../src/understand/llm.ts';
import { ANALYSIS_ROLE_LABEL } from '../../src/shared/model-settings.ts';

type Job = { call: LlmCall; submitted: boolean; value?: unknown };
const submit = 'submit_analysis';
function canonicalDir(dir: string): string {
  try { return realpathSync(dir); }
  catch { return resolve(dir); }
}
function failureKind(message: string): LlmErrorKind {
  if (/rate.limit|\b429\b/i.test(message)) return 'rate_limit';
  if (/overload|\b529\b/i.test(message)) return 'overloaded';
  if (/unauthori[sz]ed|authentication|\b40[13]\b/i.test(message)) return 'auth';
  if (/refus(al|ed)|content.filter/i.test(message)) return 'refused';
  return 'other';
}

export function analysisAgents(client: Pick<PaseoClient, 'connect' | 'agents'>, stateRoot: string) {
  const jobs = new Map<string, Job>();
  const shutdown = new AbortController();
  const cwd = join(stateRoot, 'analysis');
  function open(request: PluginSessionOpenRequest) {
    if (request.labels[ANALYSIS_ROLE_LABEL] !== 'analysis' || request.purpose !== 'interactive') return;
    const job = jobs.get(request.agentId);
    if (!job || !request.background || request.provider !== 'claude' || canonicalDir(request.cwd) !== canonicalDir(cwd)) {
      throw new Error('No active Task Manager analysis job for this worker.');
    }
    const expectsStructured = job.call.outputSchema !== undefined;
    const active = (id: string) => jobs.get(id) === job && !shutdown.signal.aborted && (!expectsStructured || !job.submitted);
    const tools = (job.call.tools ?? []).map(tool => defineAgentTool({
      name: tool.name,
      description: tool.description,
      input: z.strictObject(tool.input),
      execute: async (args, ctx) => {
        if (!active(ctx.agent.id)) throw new Error('Analysis job closed.');
        return tool.handler(args);
      },
    }));
    if (expectsStructured) {
      tools.push(defineAgentTool({
        name: submit,
        description: 'Submit the completed analysis exactly once, then finish the turn.',
        input: z.fromJSONSchema(job.call.outputSchema!),
        execute: (value, ctx) => {
          if (!active(ctx.agent.id)) throw new Error('Analysis job closed.');
          job.value = value;
          job.submitted = true;
          return { text: 'Analysis accepted.' };
        },
      }));
    }
    return { ...request, tools, env: { ...request.env, ENABLE_TOOL_SEARCH: 'false' } };
  }
  const run: LlmRunner = async call => {
    const started = Date.now();
    const id = randomUUID();
    const job: Job = { call, submitted: false };
    const expectsStructured = call.outputSchema !== undefined;
    const timeout = call.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS;
    const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(timeout)]);
    const names = [...(call.tools ?? []).map(t => t.name), ...(expectsStructured ? [submit] : [])].map(n => 'mcp__paseo__' + n);
    const profile = 'task-manager-analysis';
    const systemPrompt = expectsStructured
      ? call.system + '\nAfter finishing the requested work, call mcp__paseo__submit_analysis with the result, then end your turn.'
      : call.system;
    const createAndRun = async () => {
      await mkdir(cwd, { recursive: true, mode: 0o700 });
      await client.connect();
      signal.throwIfAborted();
      const handle = await client.agents.create({ agentId: id, cwd, background: true, title: 'Task Manager · ' + call.role,
        labels: { [ANALYSIS_ROLE_LABEL]: 'analysis' }, config: { provider: 'claude/' + call.model, modeId: 'default',
          systemPrompt,
          options: { allowedTools: names, extraArgs: { agent: profile, agents: JSON.stringify({ [profile]: {
            description: 'Isolated project analysis worker', prompt: '', tools: names } }), 'max-turns': String(call.maxTurns + 1) } } } });
      if (signal.aborted) {
        await handle.archive();
        signal.throwIfAborted();
      }
      const result = await handle.run(call.prompt, { timeoutMs: Math.max(1, timeout - (Date.now() - started)) });
      const durationMs = Date.now() - started;
      if (result.status !== 'idle') {
        const message = result.error || 'Paseo analysis ended with status ' + result.status;
        return { ok: false, kind: failureKind(message), message, durationMs } as const;
      }
      if (expectsStructured && !job.submitted) return { ok: false, kind: 'bad_output', message: 'Worker ended without submitting its analysis.', durationMs } as const;
      const usage = result.final?.lastUsage;
      return { ok: true, text: result.lastMessage ?? '', structured: expectsStructured ? job.value : undefined, durationMs, costUsd: usage?.totalCostUsd ?? null,
        usage: { input_tokens: usage?.inputTokens ?? null, output_tokens: usage?.outputTokens ?? null, cache_read_tokens: usage?.cachedInputTokens ?? null } } as const;
    };
    if (signal.aborted) return { ok: false, kind: 'other', message: 'Analysis is shutting down.', durationMs: 0 };
    jobs.set(id, job);
    const aborted = Promise.withResolvers<never>();
    const abort = () => aborted.reject(new Error('Paseo analysis timed out or was stopped.'));
    signal.addEventListener('abort', abort, { once: true });
    try { return await Promise.race([createAndRun(), aborted.promise]); }
    catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, kind: failureKind(message), message, durationMs: Date.now() - started };
    } finally {
      jobs.delete(id);
      signal.removeEventListener('abort', abort);
      try { await client.agents.ref(id).archive(); }
      catch (error) { console.warn('Could not archive analysis worker', id, String(error)); }
    }
  };
  return { open, run, stop: () => shutdown.abort() };
}
