import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createPaseoClient } from '@getpaseo/client';
import type { PluginServerContext } from '@getpaseo/plugin/server';

import { startCenter, type RunningCenter } from '../../src/server/center.ts';
import type { PaseoSource } from '../../src/server/ingest-repo.ts';
import { ToolStorage } from '../../src/server/tool-storage.ts';
import { askSteward, modelCatalog, modelSettings, workerCheck } from '../shared/models.ts';
import { listCatalog, manageModels, probeModel, type Probe } from './models.ts';
import { modelRef, type CatalogModel, type ModelProvider } from '../../src/shared/model-settings.ts';
import { catalogOverview, centerStatus, importProgress, storageState, settings, type Preferences } from '../shared/settings.ts';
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
import { StateDir } from './collector/state-store.ts';
import { pluginPaths } from './config.ts';
import { DatabaseProblem, openPluginDatabase, pluginConfig } from './database.ts';
import { inProcessClient } from './in-process.ts';
import { analysisAgents } from './analysis-agent.ts';
import { createSteward, openSteward } from './steward.ts';
import { latestRelease } from '../shared/releases.ts';
import { readLatestRelease } from './releases.ts';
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
  let center: RunningCenter | undefined;
  let config: ReturnType<typeof pluginConfig>;
  let reason = '';
  let canStartFresh = false;
  let starting: Promise<void> | undefined;
  function boot(fresh = false) {
    if (center || stopped) return;
    starting ??= (async () => {
      config = pluginConfig(cfg);
      center = await startCenter({
        config, configDir: dirname(cfg.configPath), webDir: checkoutWebDir(), log, upstream,
        plugin: { paseoHostSelection }, paseoRunner: analysis.run, claudeModels,
        afterBatch: enforceLimit, toolUsage: () => storage?.status(),
        openDatabase: path => openPluginDatabase(cfg, path, fresh),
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
  void boot();
  const deps = defaultDeps();
  const writer = async () => {
    await starting;
    if (!center || stopped) throw new Error(reason || 'The center is not ready yet.');
    return { ...center, deps, sources: { config: { ...config, paseoHostSelection }, startedAt } };
  };
  registerBoardWrites(server, writer);
  const reads = {
    center: async () => {
      await starting;
      return center ? { db: center.db, feed: center.feed, sources: { config: { ...config, paseoHostSelection }, startedAt, upstream, toolUsage: () => storage?.status() } }
        : { reason: reason || 'The center is not ready yet.' };
    },
    now: () => new Date(),
    whenReady: (listen: () => void) => { centerReady.add(listen); return () => { centerReady.delete(listen); }; },
  };
  registerBoard(server, reads);
  registerBase(server, {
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
    if (!center || stopped) throw new Error(reason || 'The center is not ready yet.');
    return { db: center.db, deps, sources: { config: { ...config, paseoHostSelection }, startedAt, upstream, toolUsage: () => storage?.status() } };
  }));
  server.handle(askSteward, async input => {
    await starting;
    if (!center || stopped) throw new Error(reason || 'The center is not ready yet.');
    await local.connect();
    return createSteward(options => local.agents.create(options), cfg.stateRoot, cfg.daemonServerId, center.settings.stewardModel(), input);
  });
  server.handle(modelSettings, input => {
    if (!center) throw new Error('The center is not ready yet.');
    return manageModels(center, input);
  });
  server.handle(modelCatalog, input => {
    if (!center) throw new Error('The center is not ready yet.');
    return listCatalog(center, input);
  });
  server.handle(storageState, async ({ previewLimit }) => {
    if (!storage || !settingsReady) return null;
    const preview = previewLimit === undefined ? undefined : await storage.preview(previewLimit);
    return { ...storage.status(), preview };
  });
  server.handle(centerStatus, async ({ action }) => {
    if (action === 'retry' || (action === 'fresh' && canStartFresh)) await boot(action === 'fresh');
    return { configPath: cfg.configPath, running: Boolean(center), reason, canStartFresh };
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
    await starting;
    const running = center;
    if (!running) return;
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
      const source = selectSource(running.db, id, host.label || id, Object.keys(config.paseoCollectors ?? {}));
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
