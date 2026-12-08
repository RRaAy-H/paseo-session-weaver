import type { PluginRpcContract, RpcOutput, SubscriptionEvent } from '@getpaseo/plugin';
import { useRpc, useSubscription, type PluginClientContext, type PluginHostProps, type PluginSurfaceProps } from '@getpaseo/plugin/client';
import { useQuery, useQueryClient, type QueryClient, type QueryFilters, type UseQueryResult } from '@tanstack/react-query';
import { createContext, createElement, useContext, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import type { z } from 'zod';

import { baseChanges, baseOperate } from '../../shared/base.ts';
import { BASE_QUERY_PREFIX } from '../center-state.ts';

/** What a base screen is given by the host, and how it leaves for another screen. */
export type Surface = PluginHostProps & Pick<PluginClientContext, 'openScreen' | 'openSettings'> & Pick<PluginSurfaceProps, 'navigation'>;
type Change = SubscriptionEvent<typeof baseChanges>;
type RpcCall<I extends z.ZodType, O extends z.ZodType> = ReturnType<typeof useRpc<I, O>>;
type Applied = Extract<RpcOutput<typeof baseOperate>, { status: 'applied' }>;

// Health, greying and the briefing's waiting times change as time passes, with no event to announce it.
const CLOCK_MS = 60_000;
const CLOCKED_READS = ['home', 'briefing', 'project'];

/** Normalizes a `base.*` or `board.*` RPC contract name into its canonical React Query read segment. */
export function baseReadName(contractName: string): string {
  return contractName.replace(/^(?:base|board)\./, '');
}

const BaseContext = createContext<Surface | null>(null);
/** Lightweight provider for contexts (like native timeline rows) that share the host query cache without a screen-wide subscription. */
export const BaseProvider = BaseContext.Provider;
export const useBase = (): Surface => useContext(BaseContext)!;

/** Overrides `openScreen` for a nested surface (such as Steward's split pane). */
export function BaseNavigationProvider({ openScreen, children }: Pick<Surface, 'openScreen'> & { children: ReactNode }): ReactElement {
  const surface = useBase();
  return createElement(BaseContext.Provider, { value: { ...surface, openScreen } }, children);
}

function resolvedSessionOf(data: unknown): string | undefined {
  if (!data || typeof data !== 'object' || !('value' in data)) return undefined;
  const value = (data as { value?: unknown }).value;
  if (!value || typeof value !== 'object' || !('session' in value)) return undefined;
  const session = (value as { session?: unknown }).session;
  return typeof session === 'string' && session !== '' ? session : undefined;
}

/**
 * Whether a `base.changes` event makes the read cached under `queryKey` (`[BASE_QUERY_PREFIX, host, read, input]`) stale. The
 * sessions of no project have no id to be named by, so any change of the home page covers them, and so does a search,
 * which reads across projects; a record follows the session it quotes, since a chapter still open and a turn in
 * progress grow. An agent-keyed session map narrows to its exact resolved session address once loaded so unrelated
 * agents streaming on other hosts never trigger unnecessary refetches.
 */
export function isStale(change: Change, queryKey: readonly unknown[], cachedData?: unknown): boolean {
  if (change === 'ready') return true;
  const read = String(queryKey[2]);
  const input = queryKey[3] as { id?: string; project?: string; session?: string; address?: string };
  if (read === 'home' || read === 'briefing' || read === 'areas' || read === 'search' || read === 'workspace') return change.home;
  if (read === 'overview') return change.home || change.sessions.length > 0;
  if (read === 'citation.labels') return change.home || change.projects.length > 0 || change.sessions.length > 0;
  if (read === 'project') return change.projects.includes(input.id!);
  if (read === 'sessions' && input.project === undefined) return change.home;
  if (read === 'module' || read === 'sessions' || read === 'project-changes') return change.projects.includes(input.project!);
  if (read === 'session-map') {
    if (input.session !== undefined) return change.sessions.includes(input.session);
    const resolved = resolvedSessionOf(cachedData);
    return resolved !== undefined ? change.sessions.includes(resolved) : change.sessions.length > 0;
  }
  if (read === 'map-queue') return change.sessions.length > 0;
  if (read === 'record') return change.sessions.some((session) => input.address!.startsWith(session + '#'));
  return false;
}

/**
 * Applies a `base.changes` invalidation to `cache` while protecting in-flight `session-map` reads from cancellation
 * loops: active agents emit `sessions` every ~1s, so cancelling an in-flight Session Map fetch would strand slower or
 * remote loads on "Loading…" indefinitely. Instead, in-flight `session-map` queries finish normally and run at most
 * one coalesced trailing refetch once they settle.
 */
export function applyBaseChange(
  cache: QueryClient,
  hostId: string,
  change: Change,
  trailingMapRefetch: Set<string>,
): void {
  const otherStale: QueryFilters = {
    queryKey: [BASE_QUERY_PREFIX, hostId],
    predicate: (query) => String(query.queryKey[2]) !== 'session-map' && isStale(change, query.queryKey, query.state.data),
  };
  // A read in flight may hold a snapshot from before the change; it is dropped, not waited for.
  void cache.cancelQueries(otherStale).then(() => cache.invalidateQueries(otherStale, { cancelRefetch: false }));

  const mapQueries = cache.getQueryCache().findAll({
    queryKey: [BASE_QUERY_PREFIX, hostId, 'session-map'],
    predicate: (query) => isStale(change, query.queryKey, query.state.data),
  });
  for (const query of mapQueries) {
    if (query.state.fetchStatus === 'fetching') {
      trailingMapRefetch.add(query.queryHash);
    } else {
      void cache.invalidateQueries({ queryKey: query.queryKey, exact: true }, { cancelRefetch: false });
    }
  }
}

/** Around every base screen: gives it the host's surface and keeps its reads current. */
export function BaseSurface({ surface, children }: { surface: Surface; children: ReactNode }): ReactElement {
  const cache = useQueryClient();
  const hostId = surface.host.id;
  const trailingMapRefetch = useRef(new Set<string>());
  useEffect(() => {
    const trailing = trailingMapRefetch.current;
    const unsubscribe = cache.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated') return;
      const hash = event.query.queryHash;
      if (!trailing.has(hash) || event.query.state.fetchStatus === 'fetching') return;
      trailing.delete(hash);
      void cache.invalidateQueries({ queryKey: event.query.queryKey, exact: true }, { cancelRefetch: false });
    });
    return () => {
      unsubscribe();
      trailing.clear();
    };
  }, [cache]);
  useSubscription(baseChanges, {}, (change) => {
    applyBaseChange(cache, hostId, change, trailingMapRefetch.current);
  });
  useEffect(() => {
    const clocked: QueryFilters = { queryKey: [BASE_QUERY_PREFIX, hostId], predicate: (query) => CLOCKED_READS.includes(String(query.queryKey[2])) };
    const timer = setInterval(() => void cache.invalidateQueries(clocked, { cancelRefetch: false }), CLOCK_MS);
    return () => clearInterval(timer);
  }, [cache, hostId]);
  return createElement(BaseContext.Provider, { value: surface }, children);
}

/** A base read, cached until `base.changes` says it is stale. */
export function useBaseQuery<I extends z.ZodType, O extends z.ZodType>(
  contract: PluginRpcContract<I, O>, input: Parameters<RpcCall<I, O>>[0], isEnabled = true,
): UseQueryResult<z.output<O>> {
  const read = useRpc(contract);
  const { host } = useBase();
  return useQuery({
    queryKey: [BASE_QUERY_PREFIX, host.id, baseReadName(contract.name), input], queryFn: () => read(input), enabled: isEnabled, staleTime: Infinity, retry: false,
  });
}

/** The time, renewed with the clocked reads: an age shown as "12m" must not stand still while the data does. */
export function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

type Write = {
  /** Resolves with the applied operation (its `event_id` is what Undo reverts), or `undefined` once `error` says why not. */
  run(operation: Parameters<RpcCall<typeof baseOperate.input, typeof baseOperate.output>>[0]): Promise<Applied | undefined>;
  isRunning: boolean;
  /** The refusal's own message, or the failure of the call; empty while there is none. */
  error: string;
};

/** The user's own change through `base.operate`. Nothing is refreshed here: the change comes back over `base.changes`. */
export function useOperate(): Write {
  const write = useRpc(baseOperate);
  const [progress, setProgress] = useState({ isRunning: false, error: '' });
  return {
    ...progress,
    async run(operation) {
      setProgress({ isRunning: true, error: '' });
      try {
        const outcome = await write(operation);
        // Only a model's operation is ever held back as a proposal.
        setProgress({ isRunning: false, error: outcome.status === 'rejected' ? outcome.message : '' });
        return outcome.status === 'applied' ? outcome : undefined;
      } catch (error) {
        // The center can stop between the press and the write; the control that was pressed says so.
        setProgress({ isRunning: false, error: error instanceof Error ? error.message : String(error) });
        return undefined;
      }
    },
  };
}
