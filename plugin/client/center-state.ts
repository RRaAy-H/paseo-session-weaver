import type { HostDirectory } from '@getpaseo/client';
import type { RpcInput, RpcOutput } from '@getpaseo/plugin';
import { usePaseo, useRpc } from '@getpaseo/plugin/client';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { ModelProvider } from '../../src/shared/model-settings.ts';
import { modelCatalog, modelSettings, workerCheck } from '../shared/models.ts';
import { centerStatus, importProgress, remoteCenterConfig } from '../shared/settings.ts';

export const BASE_QUERY_PREFIX = 'task-base';
export const CENTER_STATUS_STALE_MS = 10_000;
export const MODELS_READY_STALE_MS = 15_000;
export const MODELS_POLL_MS = 30_000;
export const PROBE_POLL_MS = 1_500;
export const HOST_DIRECTORY_POLL_MS = 10_000;

export type CenterStatusData = RpcOutput<typeof centerStatus>;
export type RemoteCenterData = RpcOutput<typeof remoteCenterConfig>;
export type ModelSettingsData = RpcOutput<typeof modelSettings>;
export type ModelChange = NonNullable<RpcInput<typeof modelSettings>['change']>;
export type ModelProviderState = ModelSettingsData['providers'][number];
export type ModelCatalogEntry = RpcOutput<typeof modelCatalog>['providers'][number];
export type LastSyncEntry = RpcOutput<typeof importProgress>['lastSync'][number];

export type RemoteDraft = {
  manual: boolean;
  pairingCode: string;
  url: string;
  token: string;
};

export type RemoteConnectPayload = { pairingCode: string } | { url: string; token?: string };

/**
 * Canonical React Query keys shared across Base screens, Settings, and Onboarding so
 * reads deduplicate automatically and `base.changes` invalidations reach every subscriber.
 */
export const queryKeys = {
  basePrefix: [BASE_QUERY_PREFIX] as const,
  base: (hostId: string, read: string, input: object = {}) => [BASE_QUERY_PREFIX, hostId, read, input] as const,
  centerStatusPrefix: ['task-manager-center-status'] as const,
  centerStatus: (hostId?: string) => (hostId ? ['task-manager-center-status', hostId] : ['task-manager-center-status']) as readonly string[],
  remoteConfigPrefix: ['task-manager-remote-config'] as const,
  remoteConfig: (hostId?: string) => (hostId ? ['task-manager-remote-config', hostId] : ['task-manager-remote-config']) as readonly string[],
  modelsPrefix: ['task-manager-models-ready'] as const,
  models: (hostId?: string) => (hostId ? ['task-manager-models-ready', hostId] : ['task-manager-models-ready']) as readonly string[],
  modelCatalog: (signature: string | undefined) => ['task-manager-model-catalog', signature] as const,
  providerProbe: (provider: ModelProvider, scope: string) => ['task-manager-probe', provider, scope] as const,
  onboarding: (hostId: string) => ['task-manager-onboarding', hostId] as const,
  catalogOverview: (hostId: string) => ['task-manager-catalog-overview', hostId] as const,
};

/** Invalidates all center-dependent caches after mode, network, or recovery transitions. */
export function invalidateCenterQueries(cache: Pick<QueryClient, 'invalidateQueries'>): void {
  void cache.invalidateQueries({ queryKey: queryKeys.centerStatusPrefix });
  void cache.invalidateQueries({ queryKey: queryKeys.basePrefix });
  void cache.invalidateQueries({ queryKey: queryKeys.modelsPrefix });
  void cache.invalidateQueries({ queryKey: queryKeys.remoteConfigPrefix });
}

export function useInvalidateCenter(): () => void {
  const cache = useQueryClient();
  return useCallback(() => invalidateCenterQueries(cache), [cache]);
}

export function isLoopbackListen(listen: string | null | undefined): boolean {
  if (!listen) return false;
  return listen === '127.0.0.1' || listen === '::1' || listen === 'localhost';
}

export function buildRemoteDraftPayload(draft: RemoteDraft): RemoteConnectPayload {
  if (!draft.manual && draft.pairingCode.trim()) {
    return { pairingCode: draft.pairingCode.trim() };
  }
  return { url: draft.url, token: draft.token || undefined };
}

export function canSubmitRemoteDraft(draft: RemoteDraft & { isConnectedClient: boolean }): boolean {
  if (draft.manual) {
    return Boolean(draft.url.trim() && (draft.isConnectedClient || draft.token.trim()));
  }
  return Boolean(draft.pairingCode.trim());
}

/** Stable cache key signature that changes whenever a provider's credentials or endpoint change. */
export function providerCatalogSignature(providers: ReadonlyArray<ModelProviderState>): string {
  return providers
    .map((p) => [p.provider, p.enabled, p.account, p.baseUrl, p.stored.api_key, p.stored.oauth_token].join(':'))
    .join('|');
}

export function useCenterStatus(
  hostId?: string,
  options: { pollMs?: number; staleTime?: number; enabled?: boolean } = {},
) {
  const read = useRpc(centerStatus);
  const cache = useQueryClient();
  const key = queryKeys.centerStatus(hostId);
  const query = useQuery({
    queryKey: key,
    queryFn: () => read({}),
    enabled: options.enabled ?? true,
    staleTime: options.staleTime ?? CENTER_STATUS_STALE_MS,
    refetchInterval: options.pollMs ?? false,
    retry: false,
  });
  const recover = useMutation({
    mutationFn: (action: 'retry' | 'fresh') => read({ action }),
    onSuccess: (next) => {
      cache.setQueryData(key, next);
      invalidateCenterQueries(cache);
    },
  });
  return { ...query, recover };
}

export function useRemoteConnection(options: {
  hostId?: string;
  onConnected?(next: RemoteCenterData): void;
  onSwitchedToHost?(next: RemoteCenterData): void;
} = {}) {
  const { hostId, onConnected, onSwitchedToHost } = options;
  const remoteRpc = useRpc(remoteCenterConfig);
  const cache = useQueryClient();
  const key = useMemo(() => queryKeys.remoteConfig(hostId), [hostId]);
  const callbacksRef = useRef({ onConnected, onSwitchedToHost });
  callbacksRef.current = { onConnected, onSwitchedToHost };
  const query = useQuery({
    queryKey: key,
    queryFn: () => remoteRpc({ action: 'get' }),
    staleTime: CENTER_STATUS_STALE_MS,
    retry: false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const clearMessages = useCallback(() => {
    setError('');
    setNotice('');
  }, []);

  const runAction = useCallback(async (
    input: RpcInput<typeof remoteCenterConfig>,
    fallbackError: string,
    invalidate: boolean,
  ): Promise<RemoteCenterData | undefined> => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const next = await remoteRpc(input);
      cache.setQueryData(key, next);
      if (invalidate) invalidateCenterQueries(cache);
      return next;
    } catch (err) {
      setError(err instanceof Error ? err.message : fallbackError);
      return undefined;
    } finally {
      setBusy(false);
    }
  }, [cache, key, remoteRpc]);

  const test = useCallback(async (payload?: RemoteConnectPayload): Promise<RemoteCenterData | undefined> => {
    const next = await runAction({ action: 'test', ...(payload ?? {}) }, 'Connection test failed.', false);
    if (next && !next.remoteConnected) {
      setError(next.remoteError || 'Could not reach Host Mode center.');
    }
    return next;
  }, [runAction]);

  const connect = useCallback(async (payload: RemoteConnectPayload): Promise<RemoteCenterData | undefined> => {
    const next = await runAction({ action: 'save', ...payload }, 'Could not connect to Host Mode center.', true);
    if (next) callbacksRef.current.onConnected?.(next);
    return next;
  }, [runAction]);

  const switchToHost = useCallback(async (): Promise<RemoteCenterData | undefined> => {
    const next = await runAction({ action: 'clear' }, 'Could not switch to Host Mode.', true);
    if (next) callbacksRef.current.onSwitchedToHost?.(next);
    return next;
  }, [runAction]);

  const setNetwork = useCallback((allowNetwork: boolean): Promise<RemoteCenterData | undefined> => (
    runAction({ action: 'set_network', allowNetwork }, 'Could not update network listening.', true)
  ), [runAction]);

  const revealPairing = useCallback((): Promise<RemoteCenterData | undefined> => (
    runAction({ action: 'reveal_pairing' }, 'Could not build pairing code.', false)
  ), [runAction]);

  const revealLocalToken = useCallback((): Promise<RemoteCenterData | undefined> => (
    runAction({ action: 'reveal_local_token' }, 'Could not load bearer token.', false)
  ), [runAction]);

  return {
    state: query.data,
    isLoading: query.isPending,
    loadError: query.isError ? (query.error instanceof Error ? query.error.message : 'Could not load connection settings.') : '',
    busy,
    error,
    notice,
    setError,
    setNotice,
    clearMessages,
    test,
    connect,
    switchToHost,
    setNetwork,
    revealPairing,
    revealLocalToken,
  };
}

export function useHostDirectory(options: {
  enabled?: boolean;
  pollMs?: number;
  includeSync?: boolean;
} = {}) {
  const { enabled = true, pollMs = HOST_DIRECTORY_POLL_MS, includeSync = false } = options;
  const api = usePaseo();
  const readProgress = useRpc(importProgress);
  const [directory, setDirectory] = useState<HostDirectory>();
  const [lastSync, setLastSync] = useState<LastSyncEntry[]>();
  const [failed, setFailed] = useState(false);

  const reload = useCallback(async (): Promise<boolean> => {
    try {
      const next = await api.hosts.list();
      setDirectory(next);
      setFailed(false);
      return true;
    } catch {
      setFailed(true);
      return false;
    }
  }, [api]);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const load = () => {
      void api.hosts.list()
        .then((next) => { if (active) { setDirectory(next); setFailed(false); } })
        .catch(() => { if (active) setFailed(true); });
      if (includeSync) {
        void readProgress({})
          .then((status) => { if (active) setLastSync(status.lastSync); })
          .catch(() => {});
      }
    };
    load();
    const timer = setInterval(load, pollMs);
    return () => { active = false; clearInterval(timer); };
  }, [api, enabled, includeSync, pollMs, readProgress]);

  const known = useMemo(() => (directory ? [directory.self, ...directory.hosts] : []), [directory]);
  const selectableIds = useMemo(() => known.flatMap((h) => (h.serverId ? [h.serverId] : [])), [known]);

  return { directory, known, selectableIds, lastSync, failed, reload };
}

export function useModelProviders(options: {
  hostId?: string;
  enabled?: boolean;
  pollMs?: number;
  loadCatalog?: boolean;
} = {}) {
  const { hostId, enabled = true, pollMs, loadCatalog = true } = options;
  const readSettings = useRpc(modelSettings);
  const readCatalog = useRpc(modelCatalog);
  const cache = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [reloadFailed, setReloadFailed] = useState(false);

  const settingsKey = useMemo(() => queryKeys.models(hostId), [hostId]);
  const settingsQuery = useQuery({
    queryKey: settingsKey,
    queryFn: () => readSettings({}),
    enabled,
    staleTime: MODELS_READY_STALE_MS,
    refetchInterval: saving ? false : (pollMs ?? false),
    retry: false,
  });

  const signature = settingsQuery.data ? providerCatalogSignature(settingsQuery.data.providers) : undefined;
  const catalogKey = useMemo(() => queryKeys.modelCatalog(signature), [signature]);
  const catalogQuery = useQuery({
    queryKey: catalogKey,
    queryFn: () => readCatalog({}),
    enabled: loadCatalog && signature !== undefined,
    retry: false,
  });

  const save = useCallback(async (change: ModelChange): Promise<{ ok: true; data: ModelSettingsData } | { ok: false; error: unknown }> => {
    setSaving(true);
    try {
      const next = await readSettings({ change });
      cache.setQueryData(settingsKey, next);
      // Keep every mounted models-ready summary (Settings overview, Setup wizard, ModelSettings) in sync.
      void cache.invalidateQueries({ queryKey: queryKeys.modelsPrefix });
      return { ok: true, data: next };
    } catch (error) {
      return { ok: false, error };
    } finally {
      setSaving(false);
    }
  }, [cache, readSettings, settingsKey]);

  const reloadCatalog = useCallback((): void => {
    void readCatalog({ refresh: true }).then(
      (fresh) => {
        cache.setQueryData(catalogKey, fresh);
        setReloadFailed(false);
      },
      () => setReloadFailed(true),
    );
  }, [cache, catalogKey, readCatalog]);

  const catalogFor = useCallback(
    (id: ModelProvider): ModelCatalogEntry | undefined => catalogQuery.data?.providers.find((item) => item.provider === id),
    [catalogQuery.data],
  );

  return {
    state: settingsQuery.data,
    isLoading: settingsQuery.isPending,
    readFailed: settingsQuery.isError,
    saving,
    save,
    catalog: catalogQuery,
    catalogFor,
    reloadCatalog,
    reloadFailed,
  };
}

export function useProviderProbe(provider: ModelProvider, scope: string) {
  const check = useRpc(workerCheck);
  const cache = useQueryClient();
  const [started, setStarted] = useState(false);
  const key = queryKeys.providerProbe(provider, scope);
  const probe = useQuery({
    queryKey: key,
    queryFn: () => check({ provider }),
    enabled: started,
    retry: false,
    refetchInterval: (query) => (query.state.data?.status === 'running' ? PROBE_POLL_MS : false),
  });
  const start = useMutation({
    mutationFn: () => check({ provider, start: true }),
    onSuccess: (data) => {
      cache.setQueryData(key, data);
      setStarted(true);
    },
  });
  return {
    started,
    probe,
    start,
    isRunning: start.isPending || probe.data?.status === 'running',
  };
}
