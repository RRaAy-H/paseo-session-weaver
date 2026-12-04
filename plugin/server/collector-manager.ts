import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

import type { PaseoClient } from '@getpaseo/client';
import type { RpcOutput } from '@getpaseo/plugin';

import type { PaseoSource } from '../../src/server/ingest-repo.ts';
import { importProgress, settings, type Preferences } from '../shared/settings.ts';
import type { CenterClient } from './collector/client.ts';
import { PaseoCollectorConfig } from './collector/config.ts';
import { HistoryImport } from './collector/history-import.ts';
import { PaseoCollector, type CollectorDeps } from './collector/loop.ts';
import { Outbox } from './collector/outbox.ts';
import { isLoaded, type PaseoSdk } from './collector/sdk.ts';
import { StateDir } from './collector/state-store.ts';
import {
  executeIngestOp, inProcessClient, parseIngestPayload,
  type ExecuteIngestOptions, type IngestOp, type IngestOpKind,
} from './in-process.ts';
import {
  createRemoteCollectorClient, enrollRemoteCollector,
  type RemoteCenterSettings, type RemoteCollectorHandlers,
} from './remote-center.ts';
import { openSource, optionalFileCounter, type repositoryReads } from './route.ts';
import { selectSource } from './sources.ts';
import { RemoteWorkspaces, type UnknownFileCount } from './workspaces.ts';

export { executeIngestOp, parseIngestPayload, type ExecuteIngestOptions, type IngestOp, type IngestOpKind };

export const RECONCILE_INTERVAL_MS = 10_000;

export type RemoteCollectionMode = 'push' | 'collected_by_primary' | 'pending';

export type LocalCenterTarget = {
  db: DatabaseSync;
  reservedSources: string[];
};

export type CollectorWorker = Pick<PaseoCollector, 'start' | 'stop' | 'historyInventoryReady'>;

export type OpenedSource = {
  sdk: PaseoSdk;
  repository?: ReturnType<typeof repositoryReads>;
};

export type CollectorHostDirectory = {
  self: { serverId: string; label?: string | null };
  hosts: ReadonlyArray<{ serverId: string | null; label?: string | null; enabled: boolean; status: string }>;
};

export type StartWorkerOptions = {
  mode: 'local' | 'remote-push';
  stateDir: string;
  stateServer: string;
  isActive: () => boolean;
  useRemoteWorkspaces: boolean;
  logLine: string;
};

export type CollectorManagerDeps = {
  daemonUrl: string;
  daemonServerId: string;
  configPath: string;
  stateRoot: string;
  localClient: PaseoClient;
  getRemoteTarget: () => RemoteCenterSettings | null;
  checkRemote: (target: RemoteCenterSettings) => Promise<boolean>;
  getLocalCenter: () => Promise<LocalCenterTarget | null>;
  afterBatch: () => void;
  log: (line: string) => void;
  now?: () => Date;
  reconcileIntervalMs?: number;
  openSource?: (
    origin: PaseoClient,
    serverId: string,
    selected: () => boolean,
    readClosed: () => boolean,
    count: (cwd: string) => Promise<number | null>,
  ) => Promise<OpenedSource>;
  optionalFileCounter?: typeof optionalFileCounter;
  createCollector?: (config: PaseoCollectorConfig, deps: CollectorDeps) => CollectorWorker;
  createRemoteClient?: typeof createRemoteCollectorClient;
  enrollRemoteCollector?: typeof enrollRemoteCollector;
  listHosts?: () => Promise<CollectorHostDirectory>;
};

export class CollectorManager {
  private readonly deps: CollectorManagerDeps;
  private readonly now: () => Date;
  private readonly reconcileIntervalMs: number;
  private readonly writers = new Map<string, string>();
  private readonly workers = new Map<string, CollectorWorker>();
  private readonly ledgers = new Map<string, HistoryImport>();
  private readonly unknownFiles = new Map<string, Map<string, UnknownFileCount>>();
  private prefs: Preferences = settings.schema.parse({});
  private registered: Set<string>;
  private unidentifiedHosts = 0;
  private collectionMode: RemoteCollectionMode = 'pending';
  private remotePushSource: PaseoSource | null = null;
  private remotePushTargetUrl = '';
  private stopped = false;
  private pending = false;
  private current: Promise<void> | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  // Incremented on mode/lifecycle resets so an in-flight startWorker rolls back instead of attaching to a closed center.
  private generation = 0;

  constructor(deps: CollectorManagerDeps) {
    this.deps = deps;
    this.now = deps.now ?? (() => new Date());
    this.reconcileIntervalMs = deps.reconcileIntervalMs ?? RECONCILE_INTERVAL_MS;
    this.registered = new Set([deps.daemonServerId]);
  }

  get preferences(): Preferences {
    return this.prefs;
  }

  get remoteCollectionMode(): RemoteCollectionMode {
    return this.collectionMode;
  }

  activeWorkerIds(): string[] {
    return [...this.workers.keys()];
  }

  isSelected(serverId: string): boolean {
    return !this.stopped && this.registered.has(serverId) && this.prefs.selectedHosts.includes(serverId);
  }

  hostSelection(): { selected: string[]; total: number } {
    return {
      selected: [...this.registered].filter((id) => this.isSelected(id)),
      total: this.registered.size + this.unidentifiedHosts,
    };
  }

  applyPreferences(next: Preferences): void {
    this.prefs = next;
    this.refresh();
  }

  startPolling(): void {
    if (this.stopped || this.timer !== undefined) return;
    this.timer = setInterval(() => this.refresh(), this.reconcileIntervalMs);
  }

  /** Schedules a single-flight reconcile pass without blocking the caller. */
  refresh(): void {
    void this.reconcile();
  }

  /** Runs a serialized reconcile pass, coalescing cleanly with any in-flight refresh(). */
  reconcile(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    this.pending = true;
    if (!this.current) {
      this.current = (async () => {
        while (!this.stopped && this.pending) {
          this.pending = false;
          try {
            await this.runReconcile();
          } catch (err) {
            console.error('collector directory', String(err));
          }
        }
      })().finally(() => {
        this.current = undefined;
        if (this.pending && !this.stopped) this.refresh();
      });
    }
    return this.current;
  }

  /** Unified worker lifecycle for both local in-process collection and remote-push collection. */
  async startWorker(
    source: PaseoSource,
    client: CenterClient,
    opts: StartWorkerOptions,
    expectedGeneration = this.generation,
  ): Promise<boolean> {
    const { serverId, sourceId } = source;
    const writerKey = `${opts.mode}:${serverId}`;
    let writerId = this.writers.get(writerKey);
    if (!writerId) {
      writerId = (opts.mode === 'remote-push' ? 'paseo-push-' : 'paseo-') + randomUUID();
      this.writers.set(writerKey, writerId);
    }

    const fileCounter = (this.deps.optionalFileCounter ?? optionalFileCounter)(
      this.deps.daemonUrl,
      this.deps.daemonServerId,
      serverId,
    );
    const opened = await (this.deps.openSource ?? openSource)(
      this.deps.localClient,
      serverId,
      opts.isActive,
      () => this.prefs.readClosed,
      fileCounter,
    );
    if (this.stopped || this.generation !== expectedGeneration) {
      await opened.sdk.close();
      return false;
    }

    let state: StateDir | undefined;
    let ledger: HistoryImport | undefined;
    let worker: CollectorWorker | undefined;
    try {
      const collectorConfig = PaseoCollectorConfig.parse({
        ...source,
        paseo: { url: this.deps.daemonUrl, serverId },
        stateDir: opts.stateDir,
        readArchivedTracked: true,
        includeArchivedHistory: true,
      });
      state = StateDir.open(
        collectorConfig.stateDir,
        { sourceId, serverId, server: opts.stateServer },
        writerId,
      );
      ledger = new HistoryImport(join(collectorConfig.stateDir, 'history.sqlite'));
      const remoteWorkspaces = opts.useRemoteWorkspaces && opened.repository
        ? new RemoteWorkspaces(opened.repository, collectorConfig.stateDir)
        : null;
      const createCollector = this.deps.createCollector ?? ((cfg, collectorDeps) => new PaseoCollector(cfg, collectorDeps));
      worker = createCollector(collectorConfig, {
        state,
        sdk: opened.sdk,
        client,
        outbox: new Outbox(collectorConfig.stateDir),
        now: this.now,
        log: this.deps.log,
        history: { ledger, enabled: () => opts.isActive() && this.prefs.readClosed },
        readContent: (agent) => opts.isActive() && (this.prefs.readClosed || isLoaded(agent)),
        workspaceById: remoteWorkspaces ? (id, now) => remoteWorkspaces.read(id, now) : undefined,
      });
      await worker.start();
      if (this.stopped || this.generation !== expectedGeneration) {
        await worker.stop();
        ledger.close();
        return false;
      }
      this.workers.set(serverId, worker);
      this.ledgers.set(serverId, ledger);
      if (remoteWorkspaces) {
        this.unknownFiles.set(serverId, remoteWorkspaces.unknownCounts);
      }
      this.deps.log(opts.logLine);
      return true;
    } catch (err) {
      if (worker) {
        await worker.stop();
      } else {
        await opened.sdk.close();
        state?.release();
      }
      ledger?.close();
      throw err;
    }
  }

  async stopWorker(serverId: string): Promise<void> {
    const worker = this.workers.get(serverId);
    if (!worker) return;
    this.workers.delete(serverId);
    try {
      await worker.stop();
    } finally {
      this.ledgers.get(serverId)?.close();
      this.ledgers.delete(serverId);
      this.unknownFiles.delete(serverId);
    }
  }

  /** Stops all active workers and drains any in-flight reconcile before mode/listener transitions. */
  async stopAllWorkers(): Promise<void> {
    this.generation += 1;
    this.pending = false;
    await this.current;
    await Promise.all([...this.workers.keys()].map((id) => this.stopWorker(id)));
    this.collectionMode = 'pending';
    this.remotePushSource = null;
    this.remotePushTargetUrl = '';
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    await this.stopAllWorkers();
  }

  private async runReconcile(): Promise<void> {
    const gen = this.generation;
    const remoteTarget = this.deps.getRemoteTarget();
    if (remoteTarget) {
      await this.reconcileRemote(remoteTarget, gen);
    } else {
      await this.reconcileLocal(gen);
    }
  }

  createRemoteCollectorHandlers(getLocalCenter: () => LocalCenterTarget | null): RemoteCollectorHandlers {
    return {
      enroll: ({ serverId, label }) => {
        const local = getLocalCenter();
        if (!local || this.stopped) {
          throw new Error('Primary center is not ready yet.');
        }
        if (this.isSelected(serverId) || this.workers.has(serverId)) {
          return { mode: 'collected_by_primary' };
        }
        const source = selectSource(local.db, serverId, label || serverId, local.reservedSources);
        return { mode: 'push', ...source };
      },
      ingest: (op, { serverId, label, payload }) => {
        const local = getLocalCenter();
        if (!local || this.stopped) {
          throw new Error('Primary center is not ready yet.');
        }
        const source = selectSource(local.db, serverId, label || serverId, local.reservedSources);
        return executeIngestOp(local.db, source, parseIngestPayload(op, payload), {
          now: this.now(),
          afterBatch: this.deps.afterBatch,
        });
      },
    };
  }

  importProgress(db: DatabaseSync | undefined): RpcOutput<typeof importProgress> {
    const lastSync = (db?.prepare("SELECT server_id, last_snapshot_at FROM ingest_sources WHERE kind='paseo' AND server_id IS NOT NULL").all() ?? [])
      .map((row) => ({ serverId: String(row.server_id), at: row.last_snapshot_at ? String(row.last_snapshot_at) : null }));
    const sources = this.prefs.selectedHosts
      .filter((id) => this.isSelected(id))
      .map((serverId) => {
        const counts = this.ledgers.get(serverId)?.counts() ?? this.savedCounts(db, serverId);
        return {
          serverId,
          ...counts,
          ready: this.workers.get(serverId)?.historyInventoryReady ?? false,
        };
      });
    const unknownFileCounts = [...this.unknownFiles].flatMap(([serverId, entries]) =>
      [...entries].map(([workspaceId, fields]) => ({ serverId, workspaceId, ...fields })),
    );
    return { lastSync, sources, unknownFileCounts };
  }

  private isRemotePushActive(): boolean {
    return !this.stopped && Boolean(this.deps.getRemoteTarget()) && this.collectionMode === 'push';
  }

  private async listHostDirectory(): Promise<CollectorHostDirectory> {
    if (this.deps.listHosts) {
      return this.deps.listHosts();
    }
    await this.deps.localClient.connect();
    return this.deps.localClient.hosts.list();
  }

  private async reconcileRemote(target: RemoteCenterSettings, gen: number): Promise<void> {
    for (const id of [...this.workers.keys()]) {
      if (id !== this.deps.daemonServerId) {
        await this.stopWorker(id);
      }
    }
    const connected = await this.deps.checkRemote(target);
    if (!connected || this.stopped || this.generation !== gen) return;

    let label = hostname() || this.deps.daemonServerId;
    try {
      const hosts = await this.listHostDirectory();
      if (hosts.self.label) label = hosts.self.label;
    } catch {
      // Fall back to OS hostname when the local daemon directory is temporarily unreachable.
    }
    if (this.stopped || this.generation !== gen) return;

    const enroll = this.deps.enrollRemoteCollector ?? enrollRemoteCollector;
    const createRemoteClient = this.deps.createRemoteClient ?? createRemoteCollectorClient;
    try {
      const enrolled = await enroll(target, { serverId: this.deps.daemonServerId, label });
      if (this.stopped || this.generation !== gen) return;
      if (enrolled.mode === 'collected_by_primary') {
        this.collectionMode = 'collected_by_primary';
        this.remotePushSource = null;
        this.remotePushTargetUrl = '';
        await this.stopWorker(this.deps.daemonServerId);
      } else {
        this.collectionMode = 'push';
        const sameSource = this.remotePushSource?.sourceId === enrolled.sourceId && this.remotePushTargetUrl === target.url;
        if (this.workers.has(this.deps.daemonServerId) && !sameSource) {
          await this.stopWorker(this.deps.daemonServerId);
        }
        if (!this.workers.has(this.deps.daemonServerId) && !this.stopped && this.generation === gen) {
          const source: PaseoSource = {
            sourceId: enrolled.sourceId,
            serverId: enrolled.serverId,
            machine: enrolled.machine,
          };
          const started = await this.startWorker(
            source,
            createRemoteClient(target, { serverId: source.serverId, label }),
            {
              mode: 'remote-push',
              stateDir: join(this.deps.stateRoot, 'remote-push', source.sourceId),
              stateServer: target.url,
              isActive: () => this.isRemotePushActive(),
              useRemoteWorkspaces: false,
              logLine: `auto-pushing ${source.sourceId} sessions to remote center ${target.url}`,
            },
            gen,
          );
          if (started) {
            this.remotePushSource = source;
            this.remotePushTargetUrl = target.url;
          }
        }
      }
    } catch (err) {
      console.error('remote collector enroll', String(err));
    }
  }

  private async reconcileLocal(gen: number): Promise<void> {
    const localCenter = await this.deps.getLocalCenter();
    if (!localCenter || this.stopped || this.generation !== gen) return;
    // Apply deselections even if daemon host directory lookup subsequently fails.
    for (const id of [...this.workers.keys()]) {
      if (!this.isSelected(id)) {
        await this.stopWorker(id);
      }
    }
    if (this.stopped || this.generation !== gen) return;

    const hosts = await this.listHostDirectory();
    if (this.stopped || this.generation !== gen) return;
    if (hosts.self.serverId !== this.deps.daemonServerId) {
      throw new Error('local daemon serverId mismatch');
    }
    this.registered = new Set([
      hosts.self.serverId,
      ...hosts.hosts.flatMap((host) => (host.serverId ? [host.serverId] : [])),
    ]);
    this.unidentifiedHosts = hosts.hosts.filter((host) => host.serverId === null).length;
    const online = new Set([
      hosts.self.serverId,
      ...hosts.hosts.flatMap((host) => (host.enabled && host.status === 'online' && host.serverId ? [host.serverId] : [])),
    ]);

    await Promise.all(this.prefs.selectedHosts.map(async (id) => {
      if (this.workers.has(id) && !online.has(id)) {
        await this.stopWorker(id);
      }
      if (this.workers.has(id) || !this.isSelected(id) || this.generation !== gen) return;
      const host = [hosts.self, ...hosts.hosts].find((entry) => entry.serverId === id);
      if (!host) return;
      // Register selected offline sources in ingest_sources so coverage and overview reflect them accurately.
      const source = selectSource(localCenter.db, id, host.label || id, localCenter.reservedSources);
      if (!online.has(id) || this.generation !== gen) return;
      try {
        await this.startWorker(
          source,
          inProcessClient(localCenter.db, source, this.now, this.deps.afterBatch),
          {
            mode: 'local',
            stateDir: join(this.deps.stateRoot, source.sourceId),
            stateServer: this.deps.configPath,
            isActive: () => this.isSelected(id),
            useRemoteWorkspaces: id !== this.deps.daemonServerId,
            logLine: 'collecting ' + source.sourceId + ' via ' + this.deps.daemonServerId,
          },
          gen,
        );
      } catch (err) {
        console.error(source.sourceId, String(err));
      }
    }));
  }

  private savedCounts(db: DatabaseSync | undefined, serverId: string): { total: number; completed: number } {
    const row = db?.prepare('SELECT source_id FROM ingest_sources WHERE server_id = ?').get(serverId);
    if (!row) return { total: 0, completed: 0 };
    return HistoryImport.savedCounts(join(this.deps.stateRoot, String(row.source_id), 'history.sqlite'));
  }
}
