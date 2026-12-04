import type { PluginTheme } from '@getpaseo/plugin';
import { useEffect, type ReactElement } from 'react';

import { setupOwner, setupPopup } from '../shared/onboarding.ts';
import type { SettingsCategory } from '../shared/settings-nav.ts';
import { Setup, useOnboarding } from './onboarding.tsx';
import { reopenSetup, setupClosed, setupSession, useSetupSession, useViewVersion } from './setup-ui.ts';

/**
 * Mounts Session Weaver's setup wizard modal on a surface (Home or Settings), enforcing a single
 * popup owner at a time:
 * - On Home (`autoOpen: true`), opens automatically on fresh installs or after "Set up again"
 *   until finished, skipped, or put away with Close.
 * - On Settings (`autoOpen: false`), opens only when explicitly requested via `openSetupOnSurface('settings')`
 *   so users tweaking Settings are never ambushed by an auto-popup.
 */
export function SetupGate({
  surface,
  hostId,
  colors,
  compact,
  autoOpen = true,
  openSettings,
  openHome,
}: {
  surface: string;
  hostId: string;
  colors: PluginTheme['colors'];
  compact: boolean;
  autoOpen?: boolean;
  openSettings(category?: SettingsCategory): void;
  openHome?(): void;
}): ReactElement | null {
  const onboarding = useOnboarding(hostId);
  const session = useSetupSession();
  useViewVersion();
  const closed = setupClosed();
  const view = onboarding.data;
  const forced = session.forcedSurface === surface;
  const decision = setupPopup({
    view: autoOpen || forced ? view : undefined,
    closed: forced ? false : closed,
    done: session.done && session.owner === surface,
    forced,
  });

  // Once setup settles (finished or skipped), clear device-local Close so a later "Set up again" opens automatically.
  useEffect(() => {
    if (view && !view.show && !session.done) reopenSetup();
  }, [view, session.done]);

  useEffect(() => {
    if (decision === 'open' && session.owner == null) {
      setupSession.set({ owner: setupOwner(session.owner, surface) });
    } else if (decision !== 'open' && session.owner === surface) {
      setupSession.set({ owner: null });
    }
  }, [decision, session.owner, surface]);

  useEffect(() => () => {
    const current = setupSession.get();
    if (current.owner === surface) {
      setupSession.set({ owner: null, forcedSurface: current.forcedSurface === surface ? null : current.forcedSurface });
    }
  }, [surface]);

  if (decision !== 'open' || session.owner !== surface || !view) return null;

  return <Setup
    colors={colors}
    compact={compact}
    view={view}
    deps={{
      hostId,
      openSettings,
      openHome,
      fromSettings: !autoOpen,
    }}
  />;
}
