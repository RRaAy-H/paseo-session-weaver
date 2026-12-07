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

type Rect = { left: number; right: number; width: number };
type ScrollContainer = {
  scrollWidth: number;
  clientWidth: number;
  scrollLeft: number;
  parentElement?: ScrollContainer | null;
  getBoundingClientRect?: () => Rect;
  scrollTo?: (options: { left: number; behavior?: string }) => void;
};
type TabNode = {
  parentElement?: ScrollContainer | null;
  getBoundingClientRect?: () => Rect;
};
type TabDoc = {
  querySelector(selector: string): (TabNode & Partial<ScrollContainer>) | null;
};

export const tabStripSelector = '[data-testid="plugin-settings-tabs"]';
export const tabSelector = (screenId: string): string =>
  `${tabStripSelector} [data-testid="plugin-settings-tab-${screenId}"]`;

/**
 * Reveals the selected tab strictly within Paseo's horizontal tab strip when (and only when) the strip itself
 * overflows horizontally (e.g. narrow/mobile viewports). Avoids `Element.scrollIntoView`, which in Chromium can
 * also horizontally scroll outer page / `overflow: hidden` containers when selecting the rightmost `System` tab.
 */
export function revealTab(doc: TabDoc | undefined, screenId: string): boolean {
  const node = doc?.querySelector(tabSelector(screenId));
  if (!node || typeof node.getBoundingClientRect !== 'function') return false;
  const stripRoot = doc?.querySelector(tabStripSelector);

  let strip: ScrollContainer | null = null;
  let cursor: ScrollContainer | null | undefined = node.parentElement;
  while (cursor) {
    if (cursor.scrollWidth > cursor.clientWidth + 1 && typeof cursor.getBoundingClientRect === 'function') {
      strip = cursor;
      break;
    }
    if (cursor === stripRoot) break;
    cursor = cursor.parentElement;
  }
  if (
    !strip
    && stripRoot
    && typeof stripRoot.scrollWidth === 'number'
    && typeof stripRoot.clientWidth === 'number'
    && stripRoot.scrollWidth > stripRoot.clientWidth + 1
    && typeof stripRoot.getBoundingClientRect === 'function'
  ) {
    strip = stripRoot as ScrollContainer;
  }
  if (!strip) return false;

  const stripRect = strip.getBoundingClientRect!();
  const tabRect = node.getBoundingClientRect();
  if (tabRect.left >= stripRect.left && tabRect.right <= stripRect.right) return false;

  const maxScroll = Math.max(0, strip.scrollWidth - strip.clientWidth);
  const targetLeft = Math.min(
    maxScroll,
    Math.max(0, strip.scrollLeft + (tabRect.left - stripRect.left) - (stripRect.width - tabRect.width) / 2),
  );
  if (typeof strip.scrollTo === 'function') {
    strip.scrollTo({ left: targetLeft, behavior: 'auto' });
  } else {
    strip.scrollLeft = targetLeft;
  }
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
