import { useSyncExternalStore } from 'react';
import {
  clearSetupClosed, isSetupClosed, markSetupClosed, subscribeView, viewSnapshot,
} from '../shared/settings-nav.ts';

/**
 * In-session setup popup coordination across surfaces (Home & Settings), adapted from Follow-up's
 * `setup-ui.ts`:
 * - `owner`: the single mounted surface drawing the modal right now.
 * - `done`: holds the "You're set up" summary page open after Finish while the server marks setup done.
 * - `forcedSurface`: lets Settings → General open the modal on demand without auto-popping over Settings.
 */
type Session = {
  owner: string | null;
  done: boolean;
  forcedSurface: string | null;
};

let state: Session = { owner: null, done: false, forcedSurface: null };
const listeners = new Set<() => void>();

export const setupSession = {
  get: () => state,
  set(patch: Partial<Session>): void {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};

export const useSetupSession = (): Session =>
  useSyncExternalStore(setupSession.subscribe, setupSession.get, setupSession.get);

export const useViewVersion = (): number =>
  useSyncExternalStore(subscribeView, viewSnapshot, viewSnapshot);

export const resetSetupSession = (): void => {
  setupSession.set({ owner: null, done: false, forcedSurface: null });
};

export const setupClosed = (): boolean => isSetupClosed();
export const closeSetup = (): void => {
  markSetupClosed();
  setupSession.set({ forcedSurface: null, done: false });
};
export const reopenSetup = (): void => {
  clearSetupClosed();
};

/** Explicitly opens the setup popup over the calling surface (e.g. clicking "Open setup" in Settings). */
export const openSetupOnSurface = (surface: string): void => {
  clearSetupClosed();
  setupSession.set({ forcedSurface: surface, owner: surface, done: false });
};
