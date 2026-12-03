import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createPaseoClient } from '@getpaseo/client';
import type { PluginServerContext } from '@getpaseo/plugin/server';

import pkg from '../package.json' with { type: 'json' };
import { startCenter, type RunningCenter } from '../../src/server/center.ts';
import type { PaseoSource } from '../../src/server/ingest-repo.ts';
import { ToolStorage } from '../../src/server/tool-storage.ts';
import { askSteward, modelCatalog, modelSettings, workerCheck } from '../shared/models.ts';
import { listCatalog, manageModels, probeModel, type Probe } from './models.ts';
import { modelRef, type CatalogModel, type ModelProvider } from '../../src/shared/model-settings.ts';
import { catalogOverview, centerStatus, importProgress, remoteCenterConfig, storageState, settings, type Preferences } from '../shared/settings.ts';
import { defaultDeps } from '../../src/domain/types.ts';
import { hasPendingTurnHeaders } from '../../src/understand/turn-headers.ts';
import { registerBase } from './base.ts';
import { registerBoardWrites } from './board-writes.ts';
import { registerBoard } from './board.ts';
import { PaseoCollectorConfig } from './collector/config.ts';
import { HistoryImport } from './collector/history-import.ts';
import { PaseoCollector } from './collector/loop.ts';
import { Outbox } from './collector/outbox.ts';
import { agentReads, isLoaded } from './collector/sdk.ts';
import { StateDir, writeFileAtomic } from './collector/state-store.ts';
import { pluginPaths } from './config.ts';
import { DatabaseProblem, openPluginDatabase, pluginConfig } from './database.ts';
import { inProcessClient } from './in-process.ts';
import { analysisAgents } from './analysis-agent.ts';
import { createSteward, openSteward } from './steward.ts';
import { latestRelease } from '../shared/releases.ts';
import { readLatestRelease } from './releases.ts';
import {
  clearRemoteCenter, createPluginRpcBridge, normalizeRemoteUrl, pingRemoteCenter, readRemoteCenter,
  tokenLast4, writeRemoteCenter, type RemoteCenterSettings,
} from './remote-center.ts';
import { openSource, optionalFileCounter } from './route.ts';
import { selectSource } from './sources.ts';
import { upstreamReader } from './upstream.ts';
import { RemoteWorkspaces, type UnknownFileCount } from './workspaces.ts';

declare const PLUGIN_BUILD_DIRECTORY: string | undefined;
declare const CHECKOUT_WEB_DIR: string | undefined;

function pluginBuildDirectory(): string {
  if (typeof PLUGIN_BUILD_DIRECTORY === 'string') return PLUGIN_BUILD_DIRECTORY;
  const starts: string[] = [];
  if (typeof import.meta?.url === 'string' && import.meta.url.startsWith('file:')) {
    starts.push(dirname(fileURLToPath(import.meta.url)));
  }
  if (typeof __dirname === 'string' && __dirname !== '') starts.push(__dirname);
  starts.push(process.cwd());
  for (const start of starts) {
    let dir = resolve(start);
    for (let i = 0; i < 6; i++) {
      if (existsSync(join(dir, 'paseo-plugin.json'))) return dir;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return resolve(process.cwd());
}

const checkoutWebDir = (): string =>
  typeof CHECKOUT_WEB_DIR === 'string'
    ? CHECKOUT_WEB_DIR
    : resolve(pluginBuildDirectory(), '..', 'dist', 'web');

export default function contribute(server: Pick<PluginServerContext, 'registerSettings' | 'handle' | 'addHook'>) {
  const stored = server.registerSettings(settings);
  server.handle(latestRelease, () => readLatestRelease());
  const cfg = pluginPaths();
  const local = createPaseoClient({ url: cfg.daemonUrl, clientId: 'paseo-task-manager-' + randomUUID(), connectTimeoutMs: 5000 });
  // Paseo supplies the Overview for registry installations. Local installations
  // only get the host's Details section, so they need the bundled overview.
  server.handle(catalogOverview, async () => {
    const { DaemonClient } = await import('@getpaseo/client/internal/daemon-client');
    const client = new DaemonClient({ url: cfg.daemonUrl, clientId: randomUUID(), clientType: 'cli',
      connectTimeoutMs: 3000, reconnect: { enabled: false } });
    try {
      await client.connect();
      const entry = (await client.listPlugins()).find(p => p.path === pluginBuildDirectory());
      const identity = entry?.installation?.identity;
      return !!identity && identity.kind !== 'directory' && !!identity.registry?.id;
    } finally { await client.close(); }
  });
  const analysis = analysisAgents(local, cfg.stateRoot);
  // Paseo's own list of Claude models serves both the Paseo provider and the Claude Code account.
  const claudeModels = async (): Promise<CatalogModel[]> => {
    await local.connect();
    const listed = await local.providers.listModels('claude');
    if (!listed.models) throw new Error(listed.error ?? 'Paseo listed no Claude models');
    return listed.models.filter((model) => model.isSelectable !== false).map(({ id, label }) => ({ id, label }));
  };
  const writers = new Map<string, string>();
  const workers = new Map<string, PaseoCollector>();
  const ledgers = new Map<string, HistoryImport>();
  const unknownFiles = new Map<string, Map<string, UnknownFileCount>>();
  let prefs: Preferences = settings.schema.parse({});
  let settingsReady = false;
  let storage: ToolStorage | undefined;
  function enforceLimit() {
    if (settingsReady && !stopped) void storage?.schedule(prefs.toolLimit).catch(err => console.error('Tool detail cleanup failed', String(err)));
  }
  let stopped = false;
  let pending = false;
  let current: Promise<void> | undefined;
  let registered = new Set([cfg.daemonServerId]);
  let unidentifiedHosts = 0;
  const selected = (id: string) => !stopped && registered.has(id) && prefs.selectedHosts.includes(id);
  const log = (s: string) => console.info(s);
  const upstream = upstreamReader(async id => {
    await local.connect();
    const api = await local.hosts.client(id);
    return { ...agentReads(api.agents), close: () => api.dispose() };
  }, selected, () => prefs.readClosed);

  const startedAt = new Date();
  const centerReady = new Set<() => void>();
  const paseoHostSelection = () => ({ selected: [...registered].filter(selected), total: registered.size + unidentifiedHosts });
  let remoteCenter: RemoteCenterSettings | null = readRemoteCenter(cfg.configPath);
  let remoteConnected = false;
  let remoteServerId: string | null = null;
  let remoteError = '';
  const bridge = createPluginRpcBridge(server, () => remoteCenter);

  let center: RunningCenter | undefined;
  let config: ReturnType<typeof pluginConfig> | undefined;
  let reason = '';
  let canStartFresh = false;
  let starting: Promise<void> | undefined;
  function boot(fresh = false) {
    if (center || stopped || remoteCenter) return;
    starting ??= (async () => {
      config = pluginConfig(cfg);
      center = await startCenter({
        config, configDir: dirname(cfg.configPath), webDir: checkoutWebDir(), log, upstream,
        plugin: { paseoHostSelection }, paseoRunner: analysis.run, claudeModels,
        afterBatch: enforceLimit, toolUsage: () => storage?.status(),
        openDatabase: path => openPluginDatabase(cfg, path, fresh),
        mountExtra: (app, requireUser) => bridge.mountHttp(app, requireUser, { serverId: cfg.daemonServerId, version: pkg.version }),
      });
      storage = new ToolStorage(center.db);
      for (const notify of centerReady) notify();
      enforceLimit();
      reason = '';
      canStartFresh = false;
    })().catch(err => {
      reason = err instanceof Error ? err.message : String(err);
      canStartFresh = err instanceof DatabaseProblem && err.canStartFresh;
      console.error('Center unavailable', reason);
    }).finally(() => { starting = undefined; });
    return starting;
  }
  async function stopLocalServices() {
    await Promise.all([...workers].map(([id, w]) => stop(id, w)));
    await starting;
    await storage?.stop();
    storage = undefined;
    if (center) {
      const active = center;
      center = undefined;
      await active.stop();
    }
  }
  async function checkRemote(target: RemoteCenterSettings | null = remoteCenter) {
    if (!target) {
      remoteConnected = false;
      remoteServerId = null;
      remoteError = '';
      return;
    }
    const result = await pingRemoteCenter(target);
    if (result.ok) {
      remoteConnected = true;
      remoteServerId = result.serverId;
      remoteError = '';
    } else {
      remoteConnected = false;
      remoteServerId = null;
      remoteError = result.error;
    }
  }
  if (remoteCenter) {
    log(`using remote Session Weaver center at ${remoteCenter.url}`);
    void checkRemote(remoteCenter);
  } else {
    void boot();
  }
  const deps = defaultDeps();
  const writer = async () => {
    await starting;
    if (!center || !config || stopped) throw new Error(reason || 'The center is not ready yet.');
    return { ...center, deps, sources: { config: { ...config, paseoHostSelection }, startedAt } };
  };
  registerBoardWrites(bridge.server, writer);
  const reads = {
    center: async () => {
      await starting;
      return center && config ? { db: center.db, feed: center.feed, sources: { config: { ...config, paseoHostSelection }, startedAt, upstream, toolUsage: () => storage?.status() } }
        : { reason: reason || 'The center is not ready yet.' };
    },
    now: () => new Date(),
    whenReady: (listen: () => void) => { centerReady.add(listen); return () => { centerReady.delete(listen); }; },
  };
  registerBoard(bridge.server, reads);
  registerBase(bridge.server, {
    ...reads,
    writer,
    onSessionMapViewed: (sessionKey) => {
      if (!center?.scheduler) return;
      center.scheduler.prioritizeSessionMap?.(sessionKey);
      if (hasPendingTurnHeaders(center.db, sessionKey, new Date())) {
        center.scheduler.prioritizeTurnHeaders?.(sessionKey);
      }
    },
  });
  const probes = new Map<ModelProvider, Probe>();
  server.handle(workerCheck, ({ provider, model, start }) => {
    if (start && probes.get(provider)?.status !== 'running') {
      if (!center || stopped) throw new Error('Center unavailable.');
      probes.set(provider, { status: 'running', message: 'Starting the test…' });
      // A failure to run at all is a failed test; the UI reads the outcome from `probes`.
      testProvider(center, provider, model).then((probe) => probes.set(provider, probe), () => probes.set(provider, { status: 'failed', message: 'The test could not run.' }));
    }
    const idle: Probe = { status: 'ready', message: 'The test calls one model, uses a tool and checks the structured result.' };
    return probes.get(provider) ?? idle;
  });
  const removeStewardHook = server.addHook('agent.open.before', async ({ request }) => analysis.open(request) ?? openSteward(request, async () => {
    await starting;
    if (!center || !config || stopped) throw new Error(reason || (remoteCenter ? 'Ask Steward runs on the primary center host.' : 'The center is not ready yet.'));
    return { db: center.db, deps, sources: { config: { ...config, paseoHostSelection }, startedAt, upstream, toolUsage: () => storage?.status() } };
  }));
  server.handle(askSteward, async input => {
    if (remoteCenter) throw new Error('Ask Steward runs on the primary center host. Open it on your primary center host.');
    await starting;
    if (!center || stopped) throw new Error(reason || 'The center is not ready yet.');
    await local.connect();
    return createSteward(options => local.agents.create(options), cfg.stateRoot, cfg.daemonServerId, center.settings.stewardModel(), input);
  });
  server.handle(modelSettings, input => {
    if (remoteCenter) throw new Error('Models are managed on the primary center host.');
    if (!center) throw new Error('The center is not ready yet.');
    return manageModels(center, input);
  });
  server.handle(modelCatalog, input => {
    if (remoteCenter) throw new Error('Models are managed on the primary center host.');
    if (!center) throw new Error('The center is not ready yet.');
    return listCatalog(center, input);
  });
  server.handle(storageState, async ({ previewLimit }) => {
    if (remoteCenter || !storage || !settingsReady) return null;
    const preview = previewLimit === undefined ? undefined : await storage.preview(previewLimit);
    return { ...storage.status(), preview };
  });
  server.handle(centerStatus, async ({ action }) => {
    if (remoteCenter) {
      if (action === 'retry') await checkRemote(remoteCenter);
      return {
        configPath: cfg.configPath,
        running: remoteConnected,
        reason: remoteConnected ? '' : (remoteError || `Connecting to ${remoteCenter.url}…`),
        canStartFresh: false,
        mode: 'remote' as const,
        remoteUrl: remoteCenter.url,
        remoteConnected,
      };
    }
    if (action === 'retry' || (action === 'fresh' && canStartFresh)) await boot(action === 'fresh');
    return {
      configPath: cfg.configPath,
      running: Boolean(center),
      reason,
      canStartFresh,
      mode: 'local' as const,
      remoteUrl: '',
      remoteConnected: false,
    };
  });

  function remoteSnapshot(revealLocalToken = false) {
    return {
      mode: remoteCenter ? ('remote' as const) : ('local' as const),
      remoteUrl: remoteCenter?.url ?? '',
      hasRemoteToken: Boolean(remoteCenter?.token),
      remoteTokenLast4: tokenLast4(remoteCenter?.token),
      remoteConnected,
      remoteServerId,
      remoteError,
      localListen: config ? (config.listen ?? '0.0.0.0') : null,
      localPort: center?.port ?? config?.port ?? null,
      localTokenLast4: tokenLast4(config?.userToken),
      ...(revealLocalToken ? { localToken: config?.userToken ?? null } : {}),
    };
  }

  server.handle(remoteCenterConfig, async ({ action, url, token, allowNetwork }) => {
    if (action === 'get') {
      if (remoteCenter) await checkRemote(remoteCenter);
      else await starting;
      return remoteSnapshot(false);
    }
    if (action === 'reveal_local_token') {
      if (!remoteCenter) await starting;
      return remoteSnapshot(true);
    }
    if (action === 'set_network') {
      if (remoteCenter) throw new Error('Switch back to local center before changing network listening.');
      await starting;
      if (!existsSync(cfg.configPath)) pluginConfig(cfg);
      const raw = JSON.parse(readFileSync(cfg.configPath, 'utf8')) as Record<string, unknown>;
      raw.listen = allowNetwork ? '0.0.0.0' : '127.0.0.1';
      writeFileAtomic(cfg.configPath, JSON.stringify(raw, null, 2) + '\n');
      try { chmodSync(cfg.configPath, 0o600); } catch { /* ignore */ }
      await stopLocalServices();
      await boot();
      refresh();
      bridge.notifyModeChanged();
      return remoteSnapshot(false);
    }
    if (action === 'test') {
      const candidateUrl = normalizeRemoteUrl(url ?? remoteCenter?.url ?? '');
      const candidateToken = (token?.trim() || remoteCenter?.token || '').trim();
      if (!candidateToken) throw new Error('Enter the user token from the primary center.');
      const res = await pingRemoteCenter({ url: candidateUrl, token: candidateToken });
      if (remoteCenter && remoteCenter.url === candidateUrl) {
        remoteConnected = res.ok;
        remoteServerId = res.ok ? res.serverId : null;
        remoteError = res.ok ? '' : res.error;
      }
      return {
        ...remoteSnapshot(false),
        remoteConnected: res.ok,
        remoteServerId: res.ok ? res.serverId : null,
        remoteError: res.ok ? '' : res.error,
      };
    }
    if (action === 'save') {
      const candidateUrl = normalizeRemoteUrl(url ?? remoteCenter?.url ?? '');
      const candidateToken = (token?.trim() || remoteCenter?.token || '').trim();
      if (!candidateToken) throw new Error('Enter the user token from the primary center.');
      const res = await pingRemoteCenter({ url: candidateUrl, token: candidateToken });
      if (!res.ok) {
        remoteError = res.error;
        throw new Error(res.error);
      }
      const saved = writeRemoteCenter(cfg.configPath, { url: candidateUrl, token: candidateToken });
      remoteCenter = saved;
      remoteConnected = true;
      remoteServerId = res.serverId;
      remoteError = '';
      await stopLocalServices();
      log(`switched to remote Session Weaver center at ${saved.url}`);
      bridge.notifyModeChanged();
      return remoteSnapshot(false);
    }
    if (action === 'clear') {
      clearRemoteCenter(cfg.configPath);
      remoteCenter = null;
      remoteConnected = false;
      remoteServerId = null;
      remoteError = '';
      await boot();
      refresh();
      log('switched back to local Session Weaver center');
      bridge.notifyModeChanged();
      return remoteSnapshot(false);
    }
    return remoteSnapshot(false);
  });

  async function start(source: PaseoSource, center: RunningCenter) {
    const { serverId, sourceId } = source;
    if (!writers.has(serverId)) writers.set(serverId, 'paseo-' + randomUUID());
    const count = optionalFileCounter(cfg.daemonUrl, cfg.daemonServerId, serverId);
    const { sdk, repository } = await openSource(local, serverId, () => selected(serverId), () => prefs.readClosed, count);
    let state: StateDir | undefined;
    let worker: PaseoCollector | undefined;
    try {
      const config = PaseoCollectorConfig.parse({
        ...source, paseo: { url: cfg.daemonUrl, serverId },
        stateDir: join(cfg.stateRoot, sourceId), readArchivedTracked: true, includeArchivedHistory: true,
      });
      state = StateDir.open(config.stateDir, { sourceId, serverId, server: cfg.configPath }, writers.get(serverId));
      const ledger = new HistoryImport(join(config.stateDir, 'history.sqlite'));
      ledgers.set(serverId, ledger);
      const remote = serverId === cfg.daemonServerId ? null : new RemoteWorkspaces(repository, config.stateDir);
      if (remote) unknownFiles.set(serverId, remote.unknownCounts);
      worker = new PaseoCollector(config, {
        state, sdk, client: inProcessClient(center.db, source, undefined, enforceLimit), outbox: new Outbox(config.stateDir),
        now: () => new Date(), log,
        history: { ledger, enabled: () => selected(serverId) && prefs.readClosed },
        readContent: agent => selected(serverId) && (prefs.readClosed || isLoaded(agent)),
        workspaceById: remote ? (id, now) => remote.read(id, now) : undefined,
      });
      await worker.start();
      workers.set(serverId, worker);
      log('collecting ' + sourceId + ' via ' + cfg.daemonServerId);
    } catch (err) {
      if (worker) await worker.stop();
      else { await sdk.close(); state?.release(); }
      ledgers.get(serverId)?.close();
      ledgers.delete(serverId);
      throw err;
    }
  }

  async function stop(id: string, worker: PaseoCollector) {
    try { await worker.stop(); }
    finally {
      ledgers.get(id)?.close();
      ledgers.delete(id);
      unknownFiles.delete(id);
      workers.delete(id);
    }
  }

  function savedCounts(id: string) {
    const row = center?.db.prepare('SELECT source_id FROM ingest_sources WHERE server_id = ?').get(id);
    return row ? HistoryImport.savedCounts(join(cfg.stateRoot, String(row.source_id), 'history.sqlite')) : { total: 0, completed: 0 };
  }

  server.handle(importProgress, () => ({
    lastSync: (center?.db.prepare("SELECT server_id, last_snapshot_at FROM ingest_sources WHERE kind='paseo' AND server_id IS NOT NULL").all() ?? [])
      .map(row => ({ serverId: String(row.server_id), at: row.last_snapshot_at ? String(row.last_snapshot_at) : null })),
    sources: prefs.selectedHosts.filter(selected).map(serverId => ({
      serverId, ...(ledgers.get(serverId)?.counts() ?? savedCounts(serverId)),
      ready: workers.get(serverId)?.historyInventoryReady ?? false,
    })),
    unknownFileCounts: [...unknownFiles].flatMap(([serverId, entries]) =>
      [...entries].map(([workspaceId, fields]) => ({ serverId, workspaceId, ...fields }))),
  }));

  async function reconcile() {
    if (remoteCenter) {
      for (const [id, worker] of workers) await stop(id, worker);
      await checkRemote(remoteCenter);
      return;
    }
    await starting;
    const running = center;
    const activeConfig = config;
    if (!running || !activeConfig) return;
    // Apply deselections even if directory lookup fails.
    for (const [id, worker] of workers) {
      if (!selected(id)) await stop(id, worker);
    }
    if (stopped) return;
    await local.connect();
    const hosts = await local.hosts.list();
    if (hosts.self.serverId !== cfg.daemonServerId) throw new Error('local daemon serverId mismatch');
    registered = new Set([hosts.self.serverId, ...hosts.hosts.flatMap(host => host.serverId ? [host.serverId] : [])]);
    unidentifiedHosts = hosts.hosts.filter(host => host.serverId === null).length;
    const online = new Set([hosts.self.serverId, ...hosts.hosts.filter(h => h.enabled && h.status === 'online' && h.serverId).map(h => h.serverId)]);
    await Promise.all(prefs.selectedHosts.map(async id => {
      const existing = workers.get(id);
      if (existing && !online.has(id)) await stop(id, existing);
      if (existing || !selected(id)) return;
      const host = [hosts.self, ...hosts.hosts].find(h => h.serverId === id);
      if (!host) return;
      const source = selectSource(running.db, id, host.label || id, Object.keys(activeConfig.paseoCollectors ?? {}));
      if (!online.has(id)) return;
      try { await start(source, running); } catch (err) { console.error(source.sourceId, String(err)); }
    }));
  }
  function refresh() {
    if (stopped) return;
    pending = true;
    if (!current) current = (async () => {
      while (!stopped && pending) {
        pending = false;
        try { await reconcile(); } catch (err) { console.error('collector directory', String(err)); }
      }
    })().finally(() => { current = undefined; if (pending && !stopped) refresh(); });
  }

  let settingsChanged = false;
  function apply(state: Awaited<ReturnType<typeof stored.read>>) {
    const prior = settingsReady ? prefs.toolLimit : undefined;
    settingsReady = state.status === 'ready';
    prefs = state.status === 'ready' ? state.values : settings.schema.parse({});
    if (prior !== prefs.toolLimit) enforceLimit();
    refresh();
  }
  const unsubscribe = stored.subscribe(state => { settingsChanged = true; apply(state); });
  void stored.read().then(state => { if (!settingsChanged && !stopped) apply(state); }).catch(err => console.error('collector settings', String(err)));
  const timer = setInterval(refresh, 10_000);
  return async () => {
    stopped = true;
    analysis.stop();
    removeStewardHook();
    clearInterval(timer);
    await unsubscribe();
    await current;
    try { await Promise.all([...workers].map(([id, w]) => stop(id, w))); }
    finally {
      await starting;
      await storage?.stop();
      try { await center?.stop(); } finally { await local.close(); }
    }
  };
}

/** Runs the synthetic tool call every provider gets as its test, the way a digest would run. */
async function testProvider(center: RunningCenter, provider: ModelProvider, model?: string): Promise<Probe> {
  const chosen = await probeModel(center, provider, model);
  if (!chosen) return { status: 'failed', message: 'No model to test with. Load the provider’s models first.' };
  const token = randomUUID();
  const result = await center.run({ role: 'digest', model: modelRef({ provider, model: chosen.id }), maxTurns: 5, timeoutMs: 120_000,
    system: 'This is a synthetic connection test. Read the token using read_probe, then return it.',
    prompt: 'Call read_probe to get the token, then return it as the result.',
    tools: [{ name: 'read_probe', description: 'Read the synthetic test token.', input: {}, handler: async () => ({ text: token }) }],
    outputSchema: { type: 'object', properties: { token: { type: 'string' } }, required: ['token'], additionalProperties: false },
  });
  const passed = result.ok && (result.structured as { token?: string } | null)?.token === token;
  return passed ? { status: 'passed', message: `${chosen.label} connected, called its tool and returned a validated result.` }
    : { status: 'failed', message: result.ok ? 'The model returned an incorrect test result.' : result.message };
}
