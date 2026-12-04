import { createElement, useEffect, type ComponentType } from 'react';
import type { PluginClientContext, PluginSurfaceProps } from '@getpaseo/plugin/client';

import {
  categoryScreenId, deviceStorage, isSettingsCategory, PRIMARY_SETTINGS_SCREEN, readCategory,
  resolveSettingsCategory, SETTINGS_CATEGORIES, writeCategory, type KeyValue, type SettingsCategory,
} from '../shared/settings-nav.ts';
import { SESSION_WEAVER_ICON } from './brand.ts';

/**
 * Registers Session Weaver's settings screens using Paseo's native plugin settings tabs (Paseo 0.16+/0.17+),
 * mirroring Follow-up's `settings-screens.ts`:
 * - Each category (`General`, `Sources`, `Projects`, `Models`, `System`) is its own native tab in Paseo's
 *   top plugin tab strip (`General` retains screen id `'collection'` for backwards compatibility with all
 *   `openSettings('collection')` links).
 * - On hosts without native tabs, falls back gracefully to a single `'collection'` screen with internal tabs.
 */

export const hasNativeSettingsTabs = (client: object): boolean => {
  const c = client as { subscribe?: unknown; addSidebarView?: unknown };
  return typeof c.subscribe === 'function' && typeof c.addSidebarView === 'function';
};

export type SettingsScreenComponent = ComponentType<PluginSurfaceProps & {
  category?: SettingsCategory;
  embedded?: boolean;
}>;

type TabNode = { scrollIntoView?: (options: { block: string; inline: string }) => void };
type TabDoc = { querySelector(selector: string): TabNode | null };

export const tabSelector = (screenId: string): string =>
  `[data-testid="plugin-settings-tabs"] [data-testid="plugin-settings-tab-${screenId}"]`;

export function revealTab(doc: TabDoc | undefined, screenId: string): boolean {
  const node = doc?.querySelector(tabSelector(screenId));
  if (typeof node?.scrollIntoView !== 'function') return false;
  node.scrollIntoView({ block: 'nearest', inline: 'center' });
  return true;
}

function TabReveal({
  screen: Screen,
  tab,
  category,
  ...props
}: PluginSurfaceProps & {
  category: SettingsCategory;
  screen: SettingsScreenComponent;
  tab: string;
}) {
  useEffect(() => {
    const timer = setTimeout(() => revealTab((globalThis as { document?: TabDoc }).document, tab), 0);
    return () => clearTimeout(timer);
  }, [tab]);
  return createElement(Screen, { ...props, category, embedded: true });
}

export function createSettings(
  client: Pick<PluginClientContext, 'addSettingsScreen' | 'openSettings'>,
  Screen: SettingsScreenComponent,
  store: KeyValue = deviceStorage,
) {
  const native = hasNativeSettingsTabs(client);
  const removers = native
    ? SETTINGS_CATEGORIES.map(cat => client.addSettingsScreen({
        id: cat.screenId,
        title: cat.title,
        icon: cat.icon,
        Component: (props: PluginSurfaceProps) =>
          createElement(TabReveal, { ...props, category: cat.id, screen: Screen, tab: cat.screenId }),
      }))
    : [client.addSettingsScreen({
        id: PRIMARY_SETTINGS_SCREEN,
        title: 'Session Weaver',
        icon: SESSION_WEAVER_ICON,
        Component: (props: PluginSurfaceProps) => createElement(Screen, { ...props, embedded: true }),
      })];

  const open = (requested?: unknown) => {
    const resolved = isSettingsCategory(requested)
      ? requested
      : typeof requested === 'string' && requested.trim() !== ''
        ? resolveSettingsCategory(requested)
        : undefined;
    if (resolved) writeCategory(resolved, store);
    client.openSettings(native ? categoryScreenId(resolved ?? readCategory(store)) : PRIMARY_SETTINGS_SCREEN);
  };

  return {
    native,
    open,
    remove: async () => {
      for (const remove of removers.reverse()) await remove();
    },
  };
}
