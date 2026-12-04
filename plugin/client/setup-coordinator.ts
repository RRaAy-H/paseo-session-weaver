import { useRpc } from '@getpaseo/plugin/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';

import {
  onboardingAct, onboardingStatus, setupEntryState, setupOwner, SETUP_CLOSED_KEY,
  type OnboardingView, type SetupMode,
} from '../shared/onboarding.ts';
import { deviceStorage, type KeyValue } from '../shared/settings-nav.ts';
import { queryKeys } from './center-state.ts';

/**
 * Unified setup wizard state across surfaces (Home & Settings):
 * - `owner`: single mounted surface drawing the modal right now.
 * - `done`: holds the "You're set up" summary open after Finish while the server settles.
 * - `forcedSurface`: opens the modal on demand from Settings without auto-popping over Settings.
 * - `closed`: per-device Close state persisted in `deviceStorage`.
 */
export type SetupState = {
  owner: string | null;
  done: boolean;
  forcedSurface: string | null;
  closed: boolean;
};

export function isSetupClosed(store: KeyValue = deviceStorage): boolean {
  return store.get(SETUP_CLOSED_KEY) === '1';
}

export function markSetupClosed(store: KeyValue = deviceStorage): void {
  store.set(SETUP_CLOSED_KEY, '1');
}

export function clearSetupClosed(store: KeyValue = deviceStorage): void {
  if (store.get(SETUP_CLOSED_KEY) === '1') store.set(SETUP_CLOSED_KEY, '');
}

export interface SetupCoordinator {
  get(): SetupState;
  subscribe(listener: () => void): () => void;
  set(patch: Partial<Omit<SetupState, 'closed'>>): void;
  close(): void;
  reopen(): void;
  openOnSurface(surface: string): void;
  claimOwner(surface: string): void;
  releaseOwner(surface: string, clearForced?: boolean): void;
  reset(): void;
}

export function createSetupCoordinator(store: KeyValue = deviceStorage): SetupCoordinator {
  let state: SetupState = {
    owner: null,
    done: false,
    forcedSurface: null,
    closed: isSetupClosed(store),
  };
  const listeners = new Set<() => void>();

  function commit(next: SetupState): void {
    if (
      next.owner === state.owner
      && next.done === state.done
      && next.forcedSurface === state.forcedSurface
      && next.closed === state.closed
    ) {
      return;
    }
    state = next;
    for (const listener of listeners) listener();
  }

  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    set(patch) {
      commit({ ...state, ...patch });
    },
    close() {
      markSetupClosed(store);
      commit({ ...state, closed: true, forcedSurface: null, done: false });
    },
    reopen() {
      clearSetupClosed(store);
      commit({ ...state, closed: false });
    },
    openOnSurface(surface) {
      clearSetupClosed(store);
      commit({ owner: surface, forcedSurface: surface, done: false, closed: false });
    },
    claimOwner(surface) {
      const nextOwner = setupOwner(state.owner, surface);
      if (nextOwner !== state.owner) commit({ ...state, owner: nextOwner });
    },
    releaseOwner(surface, clearForced = false) {
      if (state.owner !== surface) return;
      commit({
        ...state,
        owner: null,
        forcedSurface: clearForced && state.forcedSurface === surface ? null : state.forcedSurface,
      });
    },
    reset() {
      clearSetupClosed(store);
      commit({ owner: null, done: false, forcedSurface: null, closed: false });
    },
  };
}

export const setupCoordinator = createSetupCoordinator(deviceStorage);

export const useSetupState = (): SetupState =>
  useSyncExternalStore(setupCoordinator.subscribe, setupCoordinator.get, setupCoordinator.get);

export function useOnboarding(hostId: string) {
  const read = useRpc(onboardingStatus);
  return useQuery({
    queryKey: queryKeys.onboarding(hostId),
    queryFn: () => read({}),
    staleTime: Infinity,
    retry: 1,
  });
}

type LaunchRequest =
  | { kind: 'open-settings'; view: OnboardingView | undefined; mode: SetupMode }
  | { kind: 'restart'; surface?: string }
  | { kind: 'dismiss-offer' };

/** Single setup launch/restart/dismiss entry point used by Home, Settings, and SetupOffer. */
export function useSetupLauncher(hostId: string) {
  const act = useRpc(onboardingAct);
  const cache = useQueryClient();
  const mutation = useMutation({
    mutationFn: async (request: LaunchRequest) => {
      if (request.kind === 'dismiss-offer') {
        return { request, view: await act({ action: 'dismiss-offer' }) };
      }
      if (request.kind === 'open-settings') {
        const entry = setupEntryState(request.view, request.mode);
        const view = entry.resume
          ? (request.view ?? await act({ action: 'start' }))
          : await act({ action: 'restart' });
        return { request, view };
      }
      return { request, view: await act({ action: 'restart' }) };
    },
    onSuccess: ({ request, view }) => {
      cache.setQueryData(queryKeys.onboarding(hostId), view);
      if (request.kind === 'open-settings') {
        setupCoordinator.openOnSurface('settings');
      } else if (request.kind === 'restart') {
        if (request.surface) setupCoordinator.openOnSurface(request.surface);
        else if (view.show) setupCoordinator.reopen();
      }
    },
  });

  return {
    isPending: mutation.isPending,
    activeKind: mutation.variables?.kind,
    openFromSettings: (view: OnboardingView | undefined, mode: SetupMode) =>
      mutation.mutate({ kind: 'open-settings', view, mode }),
    restart: (surface?: string) => {
      if (!surface) setupCoordinator.reopen();
      mutation.mutate({ kind: 'restart', surface });
    },
    dismissOffer: () => mutation.mutate({ kind: 'dismiss-offer' }),
  };
}
