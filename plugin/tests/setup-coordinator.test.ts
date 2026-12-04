import { describe, expect, it, vi } from 'vitest';

import { createSetupCoordinator, isSetupClosed } from '../client/setup-coordinator.ts';
import type { KeyValue } from '../shared/settings-nav.ts';

function memoryStore(initial: Record<string, string> = {}): KeyValue {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    get: (k) => map.get(k) ?? null,
    set: (k, v) => {
      if (v === '') map.delete(k);
      else map.set(k, v);
    },
  };
}

describe('SetupCoordinator', () => {
  it('hydrates closed state from storage and persists close/reopen transitions atomically', () => {
    const store = memoryStore();
    const coord = createSetupCoordinator(store);
    const listener = vi.fn();
    const unsub = coord.subscribe(listener);

    expect(coord.get()).toEqual({ owner: null, done: false, forcedSurface: null, closed: false });

    coord.openOnSurface('settings');
    expect(coord.get()).toEqual({ owner: 'settings', done: false, forcedSurface: 'settings', closed: false });
    expect(listener).toHaveBeenCalledTimes(1);

    coord.set({ done: true });
    expect(coord.get().done).toBe(true);
    expect(listener).toHaveBeenCalledTimes(2);

    coord.close();
    expect(isSetupClosed(store)).toBe(true);
    expect(coord.get()).toEqual({ owner: 'settings', done: false, forcedSurface: null, closed: true });
    expect(listener).toHaveBeenCalledTimes(3);

    // Repeating close is a no-op and does not fire redundant notifications.
    coord.close();
    expect(listener).toHaveBeenCalledTimes(3);

    // A fresh coordinator instance reads persisted closed=true from storage.
    const reloaded = createSetupCoordinator(store);
    expect(reloaded.get().closed).toBe(true);

    coord.reopen();
    expect(isSetupClosed(store)).toBe(false);
    expect(coord.get().closed).toBe(false);
    expect(listener).toHaveBeenCalledTimes(4);

    unsub();
    coord.reset();
    expect(listener).toHaveBeenCalledTimes(4);
  });

  it('enforces single popup owner across Home and Settings surfaces', () => {
    const store = memoryStore();
    const coord = createSetupCoordinator(store);

    coord.claimOwner('home');
    expect(coord.get().owner).toBe('home');

    // Settings cannot steal ownership while Home holds it.
    coord.claimOwner('settings');
    expect(coord.get().owner).toBe('home');

    // Non-owner release is ignored.
    coord.releaseOwner('settings', true);
    expect(coord.get().owner).toBe('home');

    // Owner release frees ownership for the next surface.
    coord.releaseOwner('home');
    expect(coord.get().owner).toBeNull();

    coord.openOnSurface('settings');
    expect(coord.get()).toEqual({ owner: 'settings', done: false, forcedSurface: 'settings', closed: false });

    // Unmounting clears both owner and matching forcedSurface.
    coord.releaseOwner('settings', true);
    expect(coord.get()).toEqual({ owner: null, done: false, forcedSurface: null, closed: false });
  });
});
