import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { PluginServerContext } from '@getpaseo/plugin/server';
import { afterEach, expect, test, vi } from 'vitest';

import { startCenter, type CenterOptions, type RunningCenter } from '../../src/server/center.ts';
import { TICK_MS } from '../../src/understand/scheduler.ts';
import { ENDPOINTS } from '../../src/understand/api-runner.ts';
import type { LlmRunner } from '../../src/understand/llm.ts';
import { config } from '../../tests/helpers/center.ts';
import { modelCatalog, modelSettings, workerCheck } from '../shared/models.ts';
import { listCatalog, manageModels, probeModel, registerModelHandlers } from '../server/models.ts';

const centers: RunningCenter[] = [];
const dirs: string[] = [];
const log = vi.fn();
const answer = (kind: 'rate_limit' | 'other') => vi.fn(async () => ({ ok: false as const, kind, message: 'fixture', durationMs: 1 }));
const sdk = answer('rate_limit');
const paseo = answer('other');
const direct = answer('rate_limit');
const claude = [{ id: 'claude-opus-5-5', label: 'Opus 5.5' }, { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' }];

async function open(options: Partial<CenterOptions> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'model-settings-'));
  dirs.push(dir);
  const file = join(dir, 'config-oauth');
  writeFileSync(file, 'fixture-config-secret');
  const center = await startCenter({ config: { ...config, port: 0, dbPath: ':memory:', understanding: { enabled: true, oauthTokenFile: file } },
    configDir: dir, webDir: dir, log, runner: sdk, paseoRunner: paseo, directRunner: direct, ...options });
  centers.push(center);
  return center;
}

afterEach(async () => {
  for (const center of centers.splice(0)) await center.stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
  vi.clearAllMocks();
});

/** Makes the scheduler run one curator job on the next tick. */
async function dueForCuration(center: RunningCenter) {
  const at = new Date(Date.now() - 3600_000).toISOString();
  center.db.prepare(`INSERT INTO digests(session_key,chunk_ids,json,ts_start,ts_end,backfill,trivial,skipped,curated,created_at)
    VALUES ('claude:fixture','[]','{}',?,?,0,0,0,0,?)`).run(at, at, at);
  await vi.advanceTimersByTimeAsync(TICK_MS);
}

test('The next curator run goes to the provider and model saved through the settings handler.', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const center = await open();
  manageModels(center, { change: { kind: 'provider', provider: 'openai', enabled: true } });
  manageModels(center, { change: { kind: 'secret', slot: 'openai', value: 'sk-synthetic-openai-key-abcd' } });
  manageModels(center, { change: { kind: 'model', role: 'curate', provider: 'openai', model: 'custom-curator' } });
  await dueForCuration(center);
  expect(direct).toHaveBeenCalledWith(expect.objectContaining({ role: 'curate', model: 'openai/custom-curator' }));
  const state = manageModels(center, {});
  expect(state.pause_reason).toContain('限流');
  expect(Date.parse(state.paused_until!)).toBeGreaterThan(Date.now());
});

test('A role on Paseo runs on the Paseo worker; the others stay on the account they had.', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const center = await open();
  manageModels(center, { change: { kind: 'provider', provider: 'paseo', enabled: true } });
  manageModels(center, { change: { kind: 'model', role: 'curate', provider: 'paseo', model: 'claude-sonnet-5-5' } });
  await dueForCuration(center);
  expect(paseo).toHaveBeenCalledWith(expect.objectContaining({ role: 'curate', model: 'claude-sonnet-5-5' }));
  expect(sdk).not.toHaveBeenCalled();
});

test('A key is stored in its own 0600 file and comes back only as its last four characters.', async () => {
  const center = await open();
  const secret = 'synthetic-openai-secret-abcd';
  manageModels(center, { change: { kind: 'provider', provider: 'openai', enabled: true } });
  const response = modelSettings.output.parse(manageModels(center, { change: { kind: 'secret', slot: 'openai', value: secret } }));
  const path = join(dirs[0]!, 'secrets', 'openai-api-key');
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(readFileSync(path, 'utf8').trim()).toBe(secret);
  expect(response.providers.find(provider => provider.provider === 'openai')).toMatchObject({ enabled: true, ready: true, stored: { api_key: 'abcd' } });
  expect(JSON.stringify([response, manageModels(center, {}), center.db.prepare('SELECT value FROM settings').all(), log.mock.calls])).not.toContain(secret);
  const removed = manageModels(center, { change: { kind: 'secret', slot: 'openai' } });
  expect(removed.providers.find(provider => provider.provider === 'openai')).toMatchObject({ ready: false, missing: 'No OpenAI key is saved.', stored: {} });
});

test('Each provider says what it needs before it can run.', async () => {
  const center = await open();
  const view = () => Object.fromEntries(manageModels(center, {}).providers.map(provider => [provider.provider, provider] as const));
  expect(view().anthropic).toMatchObject({ enabled: true, ready: true });
  expect(view().openai).toMatchObject({ enabled: false, ready: false, missing: 'No OpenAI key is saved.' });
  manageModels(center, { change: { kind: 'provider', provider: 'custom', enabled: true } });
  expect(view().custom).toMatchObject({ enabled: true, ready: false, missing: 'The custom endpoint has no base URL.' });
  manageModels(center, { change: { kind: 'provider', provider: 'anthropic', account: 'api_key' } });
  expect(view().anthropic).toMatchObject({ ready: false, missing: 'No Anthropic key is saved.' });
  // The setup-token way is ready through the config's token file, which this center has.
  manageModels(center, { change: { kind: 'provider', provider: 'anthropic', account: 'oauth_token' } });
  expect(view().anthropic).toMatchObject({ ready: true, account: 'oauth_token' });
});

test('Reading settings reports each role’s provider and model, seven-day call and failure counts, and the analysis status.', async () => {
  const center = await open();
  const add = center.db.prepare('INSERT INTO llm_runs(role,ok,ts) VALUES(?,?,?)');
  add.run('digest', 1, new Date().toISOString());
  add.run('digest', 0, new Date().toISOString());
  add.run('restage', 0, new Date(Date.now() - 8 * 86400_000).toISOString());
  const state = modelSettings.output.parse(manageModels(center, {}));
  expect(state.roles).toMatchObject([
    { role: 'digest', provider: 'anthropic', model: 'claude-haiku-5-5', calls: 2, failures: 1 },
    { role: 'curate', provider: 'anthropic', model: 'claude-sonnet-5-5', calls: 0, failures: 0 },
    { role: 'restage', provider: 'anthropic', model: 'claude-sonnet-5-5', calls: 0, failures: 0 },
  ]);
  expect(state).toMatchObject({ paused_until: null, steward: { provider: 'claude', model: 'claude-opus-5-5' } });
});

test('The catalog lists the models of every provider that is on, always those of Paseo, and says off for the rest.', async () => {
  const urls: string[] = [];
  const fetchImpl = vi.fn(async (input: URL | RequestInfo) => {
    urls.push(String(input));
    return new Response(JSON.stringify({ data: [{ id: 'gpt-5.5' }, { id: 'text-embedding-3-large' }] }), { status: 200 });
  });
  const center = await open({ fetchImpl, claudeModels: async () => claude });
  const before = modelCatalog.output.parse(await listCatalog(center, {}));
  expect(before.providers.find(provider => provider.provider === 'paseo')).toMatchObject({ status: 'ready', models: claude });
  expect(before.providers.find(provider => provider.provider === 'anthropic')).toMatchObject({ status: 'ready', models: claude });
  expect(before.providers.find(provider => provider.provider === 'openai')).toEqual({ provider: 'openai', status: 'off', models: [], message: 'Off' });
  expect(urls).toHaveLength(0);
  manageModels(center, { change: { kind: 'provider', provider: 'openai', enabled: true } });
  manageModels(center, { change: { kind: 'secret', slot: 'openai', value: 'sk-synthetic-openai-key-abcd' } });
  const after = await listCatalog(center, {});
  expect(after.providers.find(provider => provider.provider === 'openai')).toMatchObject({ status: 'ready', models: [{ id: 'gpt-5.5' }] });
  expect(urls).toEqual([ENDPOINTS.openai + '/models']);
});

test('A provider is tested with the model a role uses on it, else the first one it offers.', async () => {
  const paseoMulti = [
    { id: 'claude/claude-opus-5-5', label: 'Claude · Opus 5.5', group: 'Claude' },
    { id: 'codex/gpt-6.2-sol', label: 'Codex · GPT-6.2-Sol', group: 'Codex' },
  ];
  const center = await open({ claudeModels: async () => claude, paseoModels: async () => paseoMulti });
  expect(await probeModel(center, 'anthropic')).toEqual({ id: 'claude-haiku-5-5', label: 'claude-haiku-5-5' });
  expect(await probeModel(center, 'paseo')).toEqual(paseoMulti[0]);
  // Legacy bare Claude model IDs still resolve against prefixed Paseo catalog entries.
  expect(await probeModel(center, 'paseo', 'claude-opus-5-5')).toEqual({ id: 'claude-opus-5-5', label: 'Claude · Opus 5.5', group: 'Claude' });
  expect(await probeModel(center, 'paseo', 'codex/gpt-6.2-sol')).toEqual(paseoMulti[1]);
  expect(await probeModel(center, 'gemini')).toBeUndefined();
});

test('The steward accepts any valid Paseo provider and rejects malformed provider IDs.', async () => {
  const center = await open();
  manageModels(center, { change: { kind: 'steward', provider: 'claude', model: 'claude-sonnet-5-5' } });
  expect(manageModels(center, {}).steward).toEqual({ provider: 'claude', model: 'claude-sonnet-5-5' });
  manageModels(center, { change: { kind: 'steward', provider: 'codex', model: 'gpt-6.2-astra' } });
  expect(manageModels(center, {}).steward).toEqual({ provider: 'codex', model: 'gpt-6.2-astra' });
  manageModels(center, { change: { kind: 'steward', provider: 'opencode', model: 'zhipuai-coding-plan/glm-5.4' } });
  expect(manageModels(center, {}).steward).toEqual({ provider: 'opencode', model: 'zhipuai-coding-plan/glm-5.4' });
  manageModels(center, { change: { kind: 'steward', provider: 'antigravity', model: 'gemini-4-neon' } });
  expect(manageModels(center, {}).steward).toEqual({ provider: 'antigravity', model: 'gemini-4-neon' });
  expect(modelSettings.input.safeParse({ change: { kind: 'steward', provider: 'bad/provider', model: 'example' } }).success).toBe(false);
  expect(modelSettings.input.safeParse({ change: { kind: 'model', role: 'digest', provider: 'elsewhere', model: 'x' } }).success).toBe(false);
});

test('registerModelHandlers refuses remote-mode mutations, runs workerCheck lifecycle, and clears stale probes on edits or center changes.', async () => {
  let probeGate: PromiseWithResolvers<void> | undefined;
  let shouldPass = true;
  const probeRunner = vi.fn<LlmRunner>(async (req) => {
    if (probeGate) await probeGate.promise;
    if (!shouldPass) return { ok: false, kind: 'other', message: 'Invalid API key', durationMs: 1 };
    const { text } = await req.tools![0]!.handler({});
    return {
      ok: true,
      text: JSON.stringify({ token: text }),
      structured: { token: text },
      usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0 },
      costUsd: null,
      durationMs: 1,
    };
  });
  const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ data: [{ id: 'gpt-5.5' }] }), { status: 200 }));
  const center = await open({ fetchImpl, claudeModels: async () => claude, runner: probeRunner, directRunner: probeRunner });

  const handlers = new Map<string, (input: unknown) => unknown>();
  const fakeServer: Pick<PluginServerContext, 'handle'> = {
    handle(contract: { name: string }, handler: (input: unknown, context: never) => unknown) {
      handlers.set(contract.name, (input) => handler(input, undefined as never));
    },
  };

  let activeCenter: RunningCenter | undefined = center;
  let remoteMode = false;
  let stopped = false;
  registerModelHandlers(fakeServer, {
    currentCenter: () => activeCenter,
    isRemoteMode: () => remoteMode,
    isStopped: () => stopped,
  });

  const callSettings = (input: unknown) => handlers.get(modelSettings.name)!(modelSettings.input.parse(input));
  const callCatalog = (input: unknown) => handlers.get(modelCatalog.name)!(modelCatalog.input.parse(input));
  const callCheck = (input: unknown) => workerCheck.output.parse(handlers.get(workerCheck.name)!(workerCheck.input.parse(input)));

  // 1. Remote mode refuses modelSettings / modelCatalog and workerCheck start.
  remoteMode = true;
  expect(() => callSettings({})).toThrow(/primary center host/);
  expect(() => callCatalog({})).toThrow(/primary center host/);
  expect(() => callCheck({ provider: 'openai', start: true })).toThrow(/Center unavailable/);
  remoteMode = false;

  // 2. Enable OpenAI and run passing workerCheck probe lifecycle.
  callSettings({ change: { kind: 'provider', provider: 'openai', enabled: true } });
  callSettings({ change: { kind: 'secret', slot: 'openai', value: 'sk-good-key-1234' } });
  expect(callCheck({ provider: 'openai' })).toMatchObject({ status: 'ready' });
  expect(callCheck({ provider: 'openai', start: true })).toMatchObject({ status: 'running' });
  await vi.waitFor(() => expect(callCheck({ provider: 'openai' })).toMatchObject({ status: 'passed' }));

  // 3. Failing probe is cleared when saving a secret, provider, or model edit.
  shouldPass = false;
  expect(callCheck({ provider: 'openai', start: true })).toMatchObject({ status: 'running' });
  await vi.waitFor(() => expect(callCheck({ provider: 'openai' })).toEqual({ status: 'failed', message: 'Invalid API key' }));

  callSettings({ change: { kind: 'secret', slot: 'openai', value: 'sk-rotated-5678' } });
  expect(callCheck({ provider: 'openai' })).toMatchObject({ status: 'ready' });

  // Saving claude_code secret clears the 'anthropic' probe entry.
  expect(callCheck({ provider: 'anthropic', start: true })).toMatchObject({ status: 'running' });
  await vi.waitFor(() => expect(callCheck({ provider: 'anthropic' })).toEqual({ status: 'failed', message: 'Invalid API key' }));
  callSettings({ change: { kind: 'secret', slot: 'claude_code', value: 'setup-tok-9999' } });
  expect(callCheck({ provider: 'anthropic' })).toMatchObject({ status: 'ready' });

  // 4. An in-flight failing probe cannot overwrite state after a provider edit clears it.
  probeGate = Promise.withResolvers<void>();
  expect(callCheck({ provider: 'openai', start: true })).toMatchObject({ status: 'running' });
  callSettings({ change: { kind: 'provider', provider: 'openai', enabled: true } });
  expect(callCheck({ provider: 'openai' })).toMatchObject({ status: 'ready' });
  probeGate.resolve();
  probeGate = undefined;
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(callCheck({ provider: 'openai' })).toMatchObject({ status: 'ready' });

  // 5. Losing/changing the active center clears cached probes.
  shouldPass = true;
  expect(callCheck({ provider: 'openai', start: true })).toMatchObject({ status: 'running' });
  await vi.waitFor(() => expect(callCheck({ provider: 'openai' })).toMatchObject({ status: 'passed' }));
  activeCenter = undefined;
  expect(callCheck({ provider: 'openai' })).toMatchObject({ status: 'ready' });
  expect(() => callSettings({})).toThrow(/not ready yet/);
  stopped = true;
  expect(() => callCheck({ provider: 'openai', start: true })).toThrow(/Center unavailable/);
});
