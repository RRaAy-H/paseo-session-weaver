import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { findSvgIconProblem } from '@getpaseo/plugin';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Animated: { Value: vi.fn(), timing: vi.fn(() => ({ start: vi.fn(), stop: vi.fn() })), View: 'AnimatedView' },
  Easing: { out: vi.fn(), cubic: vi.fn() },
  Image: 'Image',
  Modal: 'Modal',
  Platform: { OS: 'web' },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  Switch: 'Switch',
  Text: 'Text',
  TextInput: 'TextInput',
  useWindowDimensions: () => ({ width: 1200, height: 800 }),
  View: 'View',
}));
vi.mock('@getpaseo/plugin/client', () => ({
  defineTranslations: (def: unknown) => def,
  useHosts: vi.fn(() => []),
  usePaseo: vi.fn(),
  useRpc: vi.fn(),
  useSettings: vi.fn(),
  useSubscription: vi.fn(),
  useTranslation: vi.fn(),
}));
vi.mock('@getpaseo/plugin/client/ui', () => ({
  ExternalLink: 'ExternalLink',
  Icon: 'Icon',
  Markdown: 'Markdown',
  Modal: Object.assign('Modal', { Content: 'ModalContent' }),
  SettingsRow: 'SettingsRow',
}));
vi.mock('../OVERVIEW.md', () => ({ default: '# task-manager\n\nBody text. See [setup guide](README.md).\n![old](assets/x.png)\n' }));
vi.mock('../CHANGELOG.md', () => ({ default: '# Changelog\n' }));
vi.mock('../assets/icon-64.png', () => ({ default: 'data:image/png;base64,AA==' }));

type SettingsCategory = 'general' | 'sources' | 'projects' | 'models' | 'system';
type SettingsTone = 'muted' | 'accent' | 'success' | 'warning' | 'danger';
type SettingsScreenExports = {
  SETTINGS_CATEGORIES: ReadonlyArray<{ id: SettingsCategory; screenId: string; title: string; icon: string; blurb: string }>;
  resolveSettingsCategory(requested?: string): SettingsCategory;
  formatOverviewBody(raw: string): string;
  deriveSettingsStatus(input: {
    center?: { running: boolean; reason: string; mode?: 'local' | 'remote'; remoteUrl?: string; remoteConnected?: boolean };
    selectedHostsCount?: number;
    machines?: ReadonlyArray<{ state: string }>;
    stoppedMaps?: number;
  }): { pill: { label: string; tone: SettingsTone }; categoryAlerts: Partial<Record<SettingsCategory, 'warning' | 'danger' | 'accent'>> };
};

// Keep react-native and *.md client imports out of server tsconfig while still exercising live client modules in Vitest.
const settingsScreenPath = ['..', 'client', 'settings-screen.tsx'].join('/');
const settingsScreensPath = ['..', 'client', 'settings-screens.ts'].join('/');
const brandPath = ['..', 'client', 'brand.ts'].join('/');
const releaseNotesPath = ['..', 'client', 'release-notes.tsx'].join('/');
const guidePath = ['..', 'client', 'guide.tsx'].join('/');
const { SETTINGS_CATEGORIES, deriveSettingsStatus, formatOverviewBody, resolveSettingsCategory } =
  (await import(/* @vite-ignore */ settingsScreenPath)) as SettingsScreenExports;
const { createSettings, hasNativeSettingsTabs, revealTab, tabSelector } = (await import(/* @vite-ignore */ settingsScreensPath)) as {
  hasNativeSettingsTabs(client: object): boolean;
  tabSelector(screenId: string): string;
  revealTab(doc: { querySelector(q: string): unknown } | undefined, screenId: string): boolean;
  createSettings(
    client: { addSettingsScreen: (c: { id: string; title: string; icon: unknown; Component: unknown }) => () => void; openSettings: (id: string) => void; subscribe?: () => void; addSidebarView?: () => void },
    Screen: unknown,
  ): { native: boolean; open(category?: unknown): void; remove(): Promise<void> };
};
const { SESSION_WEAVER_ICON } = (await import(/* @vite-ignore */ brandPath)) as { SESSION_WEAVER_ICON: { svg: string } };
const { RELEASE_NOTES_MAX_HEIGHT } = (await import(/* @vite-ignore */ releaseNotesPath)) as { RELEASE_NOTES_MAX_HEIGHT: { desktop: number; compact: number } };
const { guideMessages, shouldShowSidebarRow } = (await import(/* @vite-ignore */ guidePath)) as {
  shouldShowSidebarRow(input: {
    mode?: 'local' | 'remote';
    remoteServerId?: string | null;
    showSidebarInRemote?: boolean;
    appHosts?: ReadonlyArray<{ serverId: string }>;
  }): boolean;
  guideMessages: { resources: { en: Record<string, string>; 'zh-CN': Record<string, string>; zh: Record<string, string> } };
};

const PLUGIN_DIR = resolve(import.meta.dirname, '..');
const readPluginFile = (relativePath: string) => readFileSync(resolve(PLUGIN_DIR, relativePath), 'utf8');

describe('settings screen metadata, native tabs & helpers', () => {
  it('registers five Paseo-native settings tabs with collection mapped to General and resolves params cleanly', async () => {
    expect(SETTINGS_CATEGORIES.map(cat => cat.id)).toEqual(['general', 'sources', 'projects', 'models', 'system']);
    expect(SETTINGS_CATEGORIES.map(cat => cat.screenId)).toEqual(['collection', 'sources', 'projects', 'models', 'system']);
    expect(resolveSettingsCategory()).toBe('general');
    expect(resolveSettingsCategory('collection')).toBe('general');
    expect(resolveSettingsCategory('Version')).toBe('general');
    expect(resolveSettingsCategory('projects')).toBe('projects');
    expect(resolveSettingsCategory('MODELS')).toBe('models');
    expect(resolveSettingsCategory('unknown-tab')).toBe('general');

    const added: string[] = [];
    const opened: string[] = [];
    const removed: string[] = [];
    const nativeClient = {
      subscribe: () => {},
      addSidebarView: () => {},
      addSettingsScreen: (c: { id: string }) => {
        added.push(c.id);
        return () => { removed.push(c.id); };
      },
      openSettings: (id: string) => { opened.push(id); },
    };
    expect(hasNativeSettingsTabs(nativeClient)).toBe(true);
    const native = createSettings(nativeClient, () => null);
    expect(native.native).toBe(true);
    expect(added).toEqual(['collection', 'sources', 'projects', 'models', 'system']);
    native.open('models');
    native.open('collection');
    expect(opened).toEqual(['models', 'collection']);
    await native.remove();
    expect(removed).toEqual(['system', 'models', 'projects', 'sources', 'collection']);

    const legacyAdded: string[] = [];
    const legacyOpened: string[] = [];
    const legacyClient = {
      addSettingsScreen: (c: { id: string }) => { legacyAdded.push(c.id); return () => {}; },
      openSettings: (id: string) => { legacyOpened.push(id); },
    };
    expect(hasNativeSettingsTabs(legacyClient)).toBe(false);
    const legacy = createSettings(legacyClient, () => null);
    expect(legacy.native).toBe(false);
    expect(legacyAdded).toEqual(['collection']);
    legacy.open('models');
    expect(legacyOpened).toEqual(['collection']);

    expect(tabSelector('models')).toBe('[data-testid="plugin-settings-tabs"] [data-testid="plugin-settings-tab-models"]');
    expect(revealTab(undefined, 'models')).toBe(false);

    // Non-overflowing desktop tab strip (including rightmost `system` tab) must not scroll anything.
    const desktopScrollTo = vi.fn();
    const outerPageScrollTo = vi.fn();
    const outerPage = {
      scrollWidth: 900, clientWidth: 700, scrollLeft: 0, scrollTo: outerPageScrollTo,
      getBoundingClientRect: () => ({ left: 0, right: 700, width: 700 }),
    };
    const desktopStrip = {
      scrollWidth: 420, clientWidth: 420, scrollLeft: 0, parentElement: outerPage, scrollTo: desktopScrollTo,
      getBoundingClientRect: () => ({ left: 0, right: 420, width: 420 }),
    };
    const desktopSystemTab = {
      parentElement: desktopStrip,
      getBoundingClientRect: () => ({ left: 340, right: 420, width: 80 }),
    };
    const desktopDoc = {
      querySelector: (q: string) => (q === '[data-testid="plugin-settings-tabs"]' ? desktopStrip : q === tabSelector('system') ? desktopSystemTab : null),
    };
    expect(revealTab(desktopDoc, 'system')).toBe(false);
    expect(desktopScrollTo).not.toHaveBeenCalled();
    expect(outerPageScrollTo).not.toHaveBeenCalled();

    // Overflowing narrow/mobile tab strip scrolls ONLY the tab strip container to reveal a clipped tab.
    const mobileScrollTo = vi.fn();
    const mobileStrip = {
      scrollWidth: 500, clientWidth: 320, scrollLeft: 0, parentElement: outerPage, scrollTo: mobileScrollTo,
      getBoundingClientRect: () => ({ left: 0, right: 320, width: 320 }),
    };
    const clippedSystemTab = {
      parentElement: mobileStrip,
      getBoundingClientRect: () => ({ left: 420, right: 500, width: 80 }),
    };
    const mobileDoc = {
      querySelector: (q: string) => (q === '[data-testid="plugin-settings-tabs"]' ? mobileStrip : q === tabSelector('system') ? clippedSystemTab : null),
    };
    expect(revealTab(mobileDoc, 'system')).toBe(true);
    expect(mobileScrollTo).toHaveBeenCalledWith({ left: 180, behavior: 'auto' });
    expect(outerPageScrollTo).not.toHaveBeenCalled();
  });

  it('keeps brand icon, release notes scroll bounds, and overview markdown formatting intact', () => {
    expect(RELEASE_NOTES_MAX_HEIGHT.desktop).toBeGreaterThan(200);
    expect(RELEASE_NOTES_MAX_HEIGHT.compact).toBeGreaterThan(180);
    expect(findSvgIconProblem(SESSION_WEAVER_ICON.svg)).toBeNull();
    expect(existsSync(resolve(PLUGIN_DIR, 'assets/icon-64.png'))).toBe(true);

    const formatted = formatOverviewBody('# task-manager\n\nHello.\n![img](assets/foo.png)\nSee [guide](README.md).\n');
    expect(formatted).not.toContain('# task-manager');
    expect(formatted).not.toContain('assets/foo.png');
    expect(formatted).toContain('https://github.com/yiju-zhao/paseo-session-weaver/blob/main/plugin/README.md');
  });

  it('derives live status pills and category alerts accurately from host, center, and map states', () => {
    expect(deriveSettingsStatus({ center: { running: false, reason: 'db missing' }, selectedHostsCount: 2 }))
      .toEqual({ pill: { label: 'Center offline', tone: 'warning' }, categoryAlerts: { system: 'warning' } });

    expect(deriveSettingsStatus({ center: { running: true, reason: '' }, selectedHostsCount: 0 }))
      .toEqual({ pill: { label: 'Select a host', tone: 'warning' }, categoryAlerts: { sources: 'warning' } });

    expect(deriveSettingsStatus({
      center: { running: true, reason: '' },
      selectedHostsCount: 2,
      machines: [{ state: 'ok' }, { state: 'ok' }],
      stoppedMaps: 0,
    })).toEqual({ pill: { label: 'Online · 2 hosts', tone: 'success' }, categoryAlerts: {} });

    expect(deriveSettingsStatus({
      center: { running: true, reason: '' },
      selectedHostsCount: 2,
      machines: [{ state: 'ok' }, { state: 'offline' }],
      stoppedMaps: 3,
    })).toEqual({ pill: { label: '1/2 hosts online', tone: 'warning' }, categoryAlerts: { sources: 'warning', projects: 'warning' } });

    expect(deriveSettingsStatus({ center: { running: true, reason: '' }, selectedHostsCount: 1 }))
      .toEqual({ pill: { label: 'Center online', tone: 'success' }, categoryAlerts: {} });

    expect(deriveSettingsStatus({
      center: { running: true, reason: '', mode: 'remote', remoteUrl: 'http://mac-mini:7718', remoteConnected: true },
      selectedHostsCount: 0,
      stoppedMaps: 0,
    })).toEqual({ pill: { label: 'Client mode · online', tone: 'success' }, categoryAlerts: {} });

    expect(deriveSettingsStatus({
      center: { running: false, reason: 'ECONNREFUSED', mode: 'remote', remoteUrl: 'http://mac-mini:7718', remoteConnected: false },
      selectedHostsCount: 0,
      stoppedMaps: 2,
    })).toEqual({ pill: { label: 'Client mode · offline', tone: 'warning' }, categoryAlerts: { general: 'warning', system: 'warning', projects: 'warning' } });
  });

  it('auto-hides duplicate sidebar rows on remote companion hosts and keeps EN/zh-CN guide translations in sync', () => {
    expect(shouldShowSidebarRow({ mode: 'local', appHosts: [{ serverId: 'srv_primary' }] })).toBe(true);
    expect(shouldShowSidebarRow({
      mode: 'remote',
      remoteServerId: 'srv_primary',
      showSidebarInRemote: false,
      appHosts: [{ serverId: 'srv_primary' }, { serverId: 'srv_mbp' }],
    })).toBe(false);
    expect(shouldShowSidebarRow({
      mode: 'remote',
      remoteServerId: 'srv_primary',
      showSidebarInRemote: true,
      appHosts: [{ serverId: 'srv_primary' }],
    })).toBe(true);
    expect(shouldShowSidebarRow({
      mode: 'remote',
      remoteServerId: 'srv_primary',
      showSidebarInRemote: false,
      appHosts: [{ serverId: 'srv_mbp' }],
    })).toBe(true);

    expect(Object.keys(guideMessages.resources['zh-CN']).sort()).toEqual(Object.keys(guideMessages.resources.en).sort());
    expect(guideMessages.resources.en.modelsPaseoDesc).toContain('Codex');
    expect(guideMessages.resources['zh-CN'].modelsPaseoDesc).toContain('Codex');
  });
});

function collectClientFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectClientFiles(full));
    } else if (/\.(?:ts|tsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results.sort();
}

describe('Client React Native compatibility and Models UI contracts', () => {
  it('keeps every plugin/client TypeScript module React Native compatible and free of stale previews or private names', () => {
    const clientFiles = collectClientFiles(resolve(PLUGIN_DIR, 'client'));
    expect(clientFiles.length).toBeGreaterThanOrEqual(40);
    for (const file of clientFiles) {
      const content = readFileSync(file, 'utf8');
      if (file.endsWith('.tsx')) {
        expect(content, `${file} contains web HTML JSX`).not.toMatch(/<(?:div|span|button|input|section|header|footer|ul|li|p|a)[\s>]/);
      }
      expect(content, `${file} contains web event/class props`).not.toMatch(/\bclassName=|\bonClick=/);
      expect(content, `${file} references retired preview assets`).not.toMatch(/assets\/previews\/(?:board|inbox|steward)\.jpg/);
      expect(content, `${file} contains private brand names`).not.toMatch(/\b(?:OneSent|OneHome)\b/);
    }
    const releaseNotesSource = readPluginFile('client/release-notes.tsx');
    expect(releaseNotesSource).toContain('<ScrollView nestedScrollEnabled');
    expect(releaseNotesSource).not.toContain('Version & updates');
    expect(releaseNotesSource).not.toContain('Check for updates');
  });

  it('keeps Models UI provider chevrons clickable inside Pressable, tests on selected models only, and allows manual custom model IDs when /models fails', () => {
    const modelsSource = readPluginFile('client/models.tsx');
    // Provider row chevron must sit inside the <Pressable> button so clicking the arrow expands the row.
    const providerSection = modelsSource.slice(modelsSource.indexOf('function Provider('), modelsSource.indexOf('function ModelPicker('));
    const pressableStart = providerSection.indexOf('<Pressable');
    const pressableEnd = providerSection.indexOf('</Pressable>');
    const chevronIndex = providerSection.indexOf("name={open ? 'ChevronDown' : 'ChevronRight'}");
    expect(pressableStart).toBeGreaterThan(-1);
    expect(chevronIndex).toBeGreaterThan(pressableStart);
    expect(chevronIndex).toBeLessThan(pressableEnd);
    // Provider rows stay focused on toggles/credentials without redundant provider-level Test controls.
    expect(providerSection).not.toContain('useProviderProbe');

    // ModelPicker carries direct per-role live testing and allows custom model ID entry when custom /models returns error.
    const pickerSection = modelsSource.slice(modelsSource.indexOf('function ModelPicker('));
    expect(pickerSection).toContain('useProviderProbe(hostId, value.provider, probeVersion, value.model)');
    expect(pickerSection).toContain("provider === 'custom' && catalog.status === 'error'");
  });

  it('summarizes context weaving & map queue states including Auto, On-demand, Paused, and Cooling down', async () => {
    const baseSettingsPath = ['..', 'client', 'base', 'settings.tsx'].join('/');
    const { formatPauseCause, summarizeMapQueue } = await import(/* @vite-ignore */ baseSettingsPath) as {
      formatPauseCause(reason: string | null | undefined): string | null;
      summarizeMapQueue(counts: {
        due: number;
        stopped: number;
        unmapped: number;
        progress?: {
          mapped: number;
          total: number;
          dueLive: number;
          dueBackfill: number;
          enabled: boolean;
          weavingMode?: 'auto' | 'on_demand' | 'paused';
          activeKind: 'map' | 'digest' | 'curate' | 'module' | 'turn_headers' | 'review' | 'restage' | null;
          activeLabel: string | null;
          aheadReviews: number;
          aheadCurates: number;
          aheadRealtimeDigests: number;
          aheadModules: number;
          aheadBackfillDigests: number;
          pausedUntil: string | null;
          pauseReason: string | null;
          lastError: string | null;
          lastMappedAt: string | null;
        };
      }, now?: Date): {
        badge: { label: string; tone: SettingsTone };
        percent: number | null;
        countsLabel: string;
        statusLine: string;
        statusTone: SettingsTone;
        weavingMode: 'auto' | 'on_demand' | 'paused';
        isCoolingDown: boolean;
        warning?: string;
        shouldPoll: boolean;
      };
    };

    expect(formatPauseCause('限流（429），2026-12-03T20:20:00Z 恢复')).toBe('Rate limited (429)');
    expect(formatPauseCause('模型过载（529），2026-12-03T20:20:00Z 恢复')).toBe('Model overloaded (529)');
    expect(formatPauseCause('鉴权失败（OAuth token 无效或已过期），2026-12-03T20:20:00Z 恢复')).toBe('Auth expired');

    const now = new Date('2026-12-03T20:15:00Z');
    const weavingContext = summarizeMapQueue({
      due: 32,
      stopped: 0,
      unmapped: 0,
      progress: {
        mapped: 128,
        total: 160,
        dueLive: 0,
        dueBackfill: 32,
        enabled: true,
        weavingMode: 'auto',
        activeKind: 'module',
        activeLabel: 'Session Weaver',
        aheadReviews: 0,
        aheadCurates: 0,
        aheadRealtimeDigests: 0,
        aheadModules: 10,
        aheadBackfillDigests: 25,
        pausedUntil: null,
        pauseReason: null,
        lastError: null,
        lastMappedAt: '2026-12-03T20:02:00Z',
      },
    }, now);
    expect(weavingContext.percent).toBe(80);
    expect(weavingContext.badge).toEqual({ label: 'Weaving context · 80%', tone: 'accent' });
    expect(weavingContext.countsLabel).toBe('128 / 160');
    expect(weavingContext.statusLine).toBe('Weaving context & memory (Session Weaver) · Open any chat’s Map to prioritize it.');
    expect(weavingContext.shouldPoll).toBe(true);

    const weavingMap = summarizeMapQueue({
      due: 5,
      stopped: 0,
      unmapped: 0,
      progress: {
        mapped: 95,
        total: 100,
        dueLive: 1,
        dueBackfill: 4,
        enabled: true,
        weavingMode: 'auto',
        activeKind: 'map',
        activeLabel: 'Fix auth token',
        aheadReviews: 0,
        aheadCurates: 0,
        aheadRealtimeDigests: 0,
        aheadModules: 0,
        aheadBackfillDigests: 0,
        pausedUntil: null,
        pauseReason: null,
        lastError: null,
        lastMappedAt: null,
      },
    }, now);
    expect(weavingMap.badge).toEqual({ label: 'Weaving map · 95%', tone: 'accent' });
    expect(weavingMap.statusLine).toBe('Weaving session map (Fix auth token)…');
    expect(weavingMap.shouldPoll).toBe(true);

    const coolingDown = summarizeMapQueue({
      due: 10,
      stopped: 0,
      unmapped: 0,
      progress: {
        mapped: 90,
        total: 100,
        dueLive: 0,
        dueBackfill: 10,
        enabled: true,
        weavingMode: 'auto',
        activeKind: null,
        activeLabel: null,
        aheadReviews: 0,
        aheadCurates: 0,
        aheadRealtimeDigests: 0,
        aheadModules: 0,
        aheadBackfillDigests: 0,
        pausedUntil: '2026-12-03T20:20:00Z',
        pauseReason: '限流（429），2026-12-03T20:20:00Z 恢复',
        lastError: null,
        lastMappedAt: null,
      },
    }, now);
    expect(coolingDown.badge).toEqual({ label: 'Cooling down', tone: 'warning' });
    expect(coolingDown.isCoolingDown).toBe(true);
    expect(coolingDown.statusLine).toContain('Auto-paused until ');
    expect(coolingDown.statusLine).toContain('Rate limited (429)');
    expect(coolingDown.shouldPoll).toBe(true);

    const manualPaused = summarizeMapQueue({
      due: 10,
      stopped: 0,
      unmapped: 0,
      progress: {
        mapped: 90,
        total: 100,
        dueLive: 0,
        dueBackfill: 10,
        enabled: true,
        weavingMode: 'paused',
        activeKind: null,
        activeLabel: null,
        aheadReviews: 0,
        aheadCurates: 0,
        aheadRealtimeDigests: 0,
        aheadModules: 0,
        aheadBackfillDigests: 0,
        pausedUntil: null,
        pauseReason: null,
        lastError: null,
        lastMappedAt: null,
      },
    }, now);
    expect(manualPaused.badge).toEqual({ label: 'Paused', tone: 'muted' });
    expect(manualPaused.weavingMode).toBe('paused');
    expect(manualPaused.isCoolingDown).toBe(false);
    expect(manualPaused.shouldPoll).toBe(false);

    const onDemand = summarizeMapQueue({
      due: 3,
      stopped: 0,
      unmapped: 1,
      progress: {
        mapped: 160,
        total: 164,
        dueLive: 0,
        dueBackfill: 3,
        enabled: true,
        weavingMode: 'on_demand',
        activeKind: null,
        activeLabel: null,
        aheadReviews: 0,
        aheadCurates: 0,
        aheadRealtimeDigests: 0,
        aheadModules: 0,
        aheadBackfillDigests: 0,
        pausedUntil: null,
        pauseReason: null,
        lastError: null,
        lastMappedAt: null,
      },
    }, now);
    expect(onDemand.badge).toEqual({ label: 'On-demand · 97%', tone: 'muted' });
    expect(onDemand.weavingMode).toBe('on_demand');
    expect(onDemand.shouldPoll).toBe(false);

    const allDone = summarizeMapQueue({
      due: 0,
      stopped: 0,
      unmapped: 0,
      progress: {
        mapped: 160,
        total: 160,
        dueLive: 0,
        dueBackfill: 0,
        enabled: true,
        weavingMode: 'auto',
        activeKind: null,
        activeLabel: null,
        aheadReviews: 0,
        aheadCurates: 0,
        aheadRealtimeDigests: 0,
        aheadModules: 0,
        aheadBackfillDigests: 0,
        pausedUntil: null,
        pauseReason: null,
        lastError: null,
        lastMappedAt: '2026-12-03T20:14:00Z',
      },
    }, now);
    expect(allDone.percent).toBe(100);
    expect(allDone.countsLabel).toBe('160 / 160');
    expect(allDone.badge).toEqual({ label: 'Memory woven', tone: 'success' });
    expect(allDone.statusLine).toBe('All 160 sessions woven into memory & maps.');
    expect(allDone.shouldPoll).toBe(false);

    const remainingUnmapped = summarizeMapQueue({
      due: 0,
      stopped: 0,
      unmapped: 1,
      progress: {
        mapped: 161,
        total: 162,
        dueLive: 0,
        dueBackfill: 0,
        enabled: true,
        weavingMode: 'auto',
        activeKind: null,
        activeLabel: null,
        aheadReviews: 0,
        aheadCurates: 0,
        aheadRealtimeDigests: 0,
        aheadModules: 0,
        aheadBackfillDigests: 0,
        pausedUntil: null,
        pauseReason: null,
        lastError: null,
        lastMappedAt: '2026-12-03T20:14:00Z',
      },
    }, now);
    expect(remainingUnmapped.percent).toBe(99);
    expect(remainingUnmapped.statusLine).toBe('1 session has not been woven yet · Click Weave now below.');
  });
});
