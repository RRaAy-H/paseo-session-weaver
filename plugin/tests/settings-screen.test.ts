import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { findSvgIconProblem } from '@getpaseo/plugin';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Image: 'Image', Platform: { OS: 'web' }, Pressable: 'Pressable', ScrollView: 'ScrollView', Switch: 'Switch', Text: 'Text', TextInput: 'TextInput', View: 'View' }));
vi.mock('@getpaseo/plugin/client', () => ({
  defineTranslations: (def: unknown) => def,
  useHosts: vi.fn(() => []),
  usePaseo: vi.fn(),
  useRpc: vi.fn(),
  useSettings: vi.fn(),
  useSubscription: vi.fn(),
  useTranslation: vi.fn(),
}));
vi.mock('@getpaseo/plugin/client/ui', () => ({ ExternalLink: 'ExternalLink', Icon: 'Icon', Markdown: 'Markdown', SettingsRow: 'SettingsRow' }));
vi.mock('../OVERVIEW.md', () => ({ default: '# task-manager\n\nBody text. See [setup guide](README.md).\n![old](assets/x.png)\n' }));
vi.mock('../CHANGELOG.md', () => ({ default: '# Changelog\n' }));
vi.mock('../assets/icon-64.png', () => ({ default: 'data:image/png;base64,AA==' }));

type SettingsTabName = 'Sources' | 'Projects' | 'Models' | 'System' | 'Version';
type SettingsTone = 'muted' | 'accent' | 'success' | 'warning' | 'danger';
type SettingsScreenExports = {
  SETTINGS_TABS: ReadonlyArray<{ name: SettingsTabName; icon: string; heading: string; hint: string }>;
  CLIENT_SETTINGS_TABS: ReadonlyArray<{ name: 'Connection' | 'Version'; icon: string; heading: string; hint: string }>;
  CORE_FEATURES: ReadonlyArray<{ id: string; icon: string; title: string; short: string; where: string; tab: SettingsTabName; tabCta: string; summary: string }>;
  SECTION_MIN_HEIGHTS: { showcaseWide: number; tabPanelDesktop: number };
  resolveSettingsTab(requested?: string): SettingsTabName;
  formatOverviewBody(raw: string): string;
  deriveSettingsStatus(input: {
    center?: { running: boolean; reason: string; mode?: 'local' | 'remote'; remoteUrl?: string; remoteConnected?: boolean };
    selectedHostsCount?: number;
    machines?: ReadonlyArray<{ state: string }>;
    stoppedMaps?: number;
  }): { pill: { label: string; tone: SettingsTone }; tabAlerts: Partial<Record<SettingsTabName, SettingsTone>> };
};

// Keep react-native and *.md client imports out of server tsconfig while still exercising the live client module in Vitest.
const settingsScreenPath = ['..', 'client', 'settings-screen.tsx'].join('/');
const brandPath = ['..', 'client', 'brand.ts'].join('/');
const releaseNotesPath = ['..', 'client', 'release-notes.tsx'].join('/');
const guidePath = ['..', 'client', 'guide.tsx'].join('/');
const { CLIENT_SETTINGS_TABS, CORE_FEATURES, SECTION_MIN_HEIGHTS, deriveSettingsStatus, formatOverviewBody, resolveSettingsTab, SETTINGS_TABS } =
  (await import(/* @vite-ignore */ settingsScreenPath)) as SettingsScreenExports;
const { SESSION_WEAVER_ICON } = (await import(/* @vite-ignore */ brandPath)) as { SESSION_WEAVER_ICON: { svg: string } };
const { RELEASE_NOTES_MAX_HEIGHT } = (await import(/* @vite-ignore */ releaseNotesPath)) as { RELEASE_NOTES_MAX_HEIGHT: { desktop: number; compact: number } };
const { deriveQuickStartState, guideMessages, shouldShowSidebarRow } = (await import(/* @vite-ignore */ guidePath)) as {
  shouldShowSidebarRow(input: {
    mode?: 'local' | 'remote';
    remoteServerId?: string | null;
    showSidebarInRemote?: boolean;
    appHosts?: ReadonlyArray<{ serverId: string }>;
  }): boolean;
  deriveQuickStartState(input: {
    isRemoteMode: boolean;
    remoteConnected: boolean;
    selectedHostsCount?: number;
    hasReadyProvider?: boolean;
    otherHosts: ReadonlyArray<{ serverId: string; label: string }>;
  }): { hostsDone: boolean; modelsDone: boolean; doneCount: number; totalCore: number; isComplete: boolean; showCompanionBanner: boolean };
  guideMessages: { resources: { en: Record<string, string>; 'zh-CN': Record<string, string>; zh: Record<string, string> } };
};

const PLUGIN_DIR = resolve(import.meta.dirname, '..');
const readPluginFile = (relativePath: string) => readFileSync(resolve(PLUGIN_DIR, relativePath), 'utf8');

describe('settings screen metadata & helpers', () => {
  it('exposes the five Host Mode tabs and two Client Mode tabs in order and resolves tab params cleanly', () => {
    expect(SETTINGS_TABS.map(tab => tab.name)).toEqual(['Sources', 'Projects', 'Models', 'System', 'Version']);
    expect(CLIENT_SETTINGS_TABS.map(tab => tab.name)).toEqual(['Connection', 'Version']);
    expect(resolveSettingsTab()).toBe('Sources');
    expect(resolveSettingsTab('Version')).toBe('Version');
    expect(resolveSettingsTab('projects')).toBe('Projects');
    expect(resolveSettingsTab('MODELS')).toBe('Models');
    expect(resolveSettingsTab('unknown-tab')).toBe('Sources');
  });

  it('showcases all four core Task Manager capabilities and links each to a valid settings tab', () => {
    const validTabs = new Set(SETTINGS_TABS.map(tab => tab.name));
    expect(CORE_FEATURES.map(feature => feature.id)).toEqual(['home', 'projects', 'session-map', 'review-steward']);
    for (const feature of CORE_FEATURES) {
      expect(validTabs.has(feature.tab)).toBe(true);
      expect(feature.title.length).toBeGreaterThan(0);
      expect(feature.summary.length).toBeGreaterThan(20);
      expect(feature.where.length).toBeGreaterThan(0);
    }
    expect(SECTION_MIN_HEIGHTS.showcaseWide).toBeGreaterThanOrEqual(300);
    expect(SECTION_MIN_HEIGHTS.tabPanelDesktop).toBeGreaterThanOrEqual(400);
    expect(RELEASE_NOTES_MAX_HEIGHT.desktop).toBeGreaterThan(200);
    expect(RELEASE_NOTES_MAX_HEIGHT.desktop).toBeLessThan(SECTION_MIN_HEIGHTS.tabPanelDesktop);
    expect(RELEASE_NOTES_MAX_HEIGHT.compact).toBeGreaterThan(180);
    expect(findSvgIconProblem(SESSION_WEAVER_ICON.svg)).toBeNull();
    expect(existsSync(resolve(PLUGIN_DIR, 'assets/icon-64.png'))).toBe(true);
  });

  it('formats overview markdown by removing top heading, images, and expanding README links', () => {
    const formatted = formatOverviewBody('# task-manager\n\nHello.\n![img](assets/foo.png)\nSee [guide](README.md).\n');
    expect(formatted).not.toContain('# task-manager');
    expect(formatted).not.toContain('assets/foo.png');
    expect(formatted).toContain('https://github.com/yiju-zhao/paseo-session-weaver/blob/main/plugin/README.md');
  });

  it('derives live status pills and tab alerts accurately from host, center, and map states', () => {
    expect(deriveSettingsStatus({ center: { running: false, reason: 'db missing' }, selectedHostsCount: 2 }))
      .toEqual({ pill: { label: 'Center offline', tone: 'warning' }, tabAlerts: { System: 'warning' } });

    expect(deriveSettingsStatus({ center: { running: true, reason: '' }, selectedHostsCount: 0 }))
      .toEqual({ pill: { label: 'Select a host', tone: 'warning' }, tabAlerts: { Sources: 'warning' } });

    expect(deriveSettingsStatus({
      center: { running: true, reason: '' },
      selectedHostsCount: 2,
      machines: [{ state: 'ok' }, { state: 'ok' }],
      stoppedMaps: 0,
    })).toEqual({ pill: { label: 'Online · 2 hosts', tone: 'success' }, tabAlerts: {} });

    expect(deriveSettingsStatus({
      center: { running: true, reason: '' },
      selectedHostsCount: 2,
      machines: [{ state: 'ok' }, { state: 'offline' }],
      stoppedMaps: 3,
    })).toEqual({ pill: { label: '1/2 hosts online', tone: 'warning' }, tabAlerts: { Sources: 'warning', Projects: 'warning' } });

    expect(deriveSettingsStatus({ center: { running: true, reason: '' }, selectedHostsCount: 1 }))
      .toEqual({ pill: { label: 'Center online', tone: 'success' }, tabAlerts: {} });

    expect(deriveSettingsStatus({
      center: { running: true, reason: '', mode: 'remote', remoteUrl: 'http://mac-mini:7718', remoteConnected: true },
      selectedHostsCount: 0,
      stoppedMaps: 0,
    })).toEqual({ pill: { label: 'Client mode · online', tone: 'success' }, tabAlerts: {} });

    expect(deriveSettingsStatus({
      center: { running: false, reason: 'ECONNREFUSED', mode: 'remote', remoteUrl: 'http://mac-mini:7718', remoteConnected: false },
      selectedHostsCount: 0,
      stoppedMaps: 2,
    })).toEqual({ pill: { label: 'Client mode · offline', tone: 'warning' }, tabAlerts: { System: 'warning', Projects: 'warning' } });
  });

  it('auto-hides duplicate sidebar rows on remote companion hosts and drives Quick Start state', () => {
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

    expect(deriveQuickStartState({
      isRemoteMode: false,
      remoteConnected: false,
      selectedHostsCount: 0,
      hasReadyProvider: false,
      otherHosts: [{ serverId: 'srv_primary', label: 'Mac mini' }],
    })).toEqual({ hostsDone: false, modelsDone: false, doneCount: 0, totalCore: 2, isComplete: false, showCompanionBanner: true });

    expect(deriveQuickStartState({
      isRemoteMode: false,
      remoteConnected: false,
      selectedHostsCount: 2,
      hasReadyProvider: true,
      otherHosts: [{ serverId: 'srv_gx10', label: 'gx10' }],
    })).toEqual({ hostsDone: true, modelsDone: true, doneCount: 2, totalCore: 2, isComplete: true, showCompanionBanner: false });

    expect(deriveQuickStartState({
      isRemoteMode: true,
      remoteConnected: true,
      selectedHostsCount: 0,
      hasReadyProvider: false,
      otherHosts: [{ serverId: 'srv_primary', label: 'Mac mini' }],
    })).toEqual({ hostsDone: true, modelsDone: true, doneCount: 1, totalCore: 1, isComplete: true, showCompanionBanner: false });

    expect(Object.keys(guideMessages.resources['zh-CN']).sort()).toEqual(Object.keys(guideMessages.resources.en).sort());
  });
});

describe('OVERVIEW.md, OVERVIEW.zh-CN.md, manifest, and React Native compatibility', () => {
  it('documents current core capabilities, Steward confirmations, Remote Center mode, and all five tabs without retired copy', () => {
    const overview = readPluginFile('OVERVIEW.md');
    for (const phrase of [
      'Home & Areas',
      'Focus',
      'Later',
      'Modular Project Pages',
      'Build',
      'Research',
      'Decision',
      'Pipeline',
      'Operations',
      'Recurring',
      'Session Map',
      'Weekly Review',
      'Ask Steward',
      'Remote center',
      'explicit confirmation',
      'administrator authentication',
      '**Sources**',
      '**Projects**',
      '**Models**',
      '**System**',
      '**Version**',
    ]) {
      expect(overview).toContain(phrase);
    }
    for (const retired of [
      'Inbox',
      'snooze',
      'Needs attention, In progress',
      'assets/project-board.png',
      'all four tabs',
      'read-only advisor',
      'runs read-only Q&A',
      'paseo plugin add',
      'npm install',
      'npm i ',
    ]) {
      expect(overview).not.toContain(retired);
    }

    const overviewZh = readPluginFile('OVERVIEW.zh-CN.md');
    for (const phrase of [
      '# Session Weaver',
      'Session Map',
      'Weekly Review',
      'Ask Steward',
      'Remote center',
      '**Sources**',
      '**Projects**',
      '**Models**',
      '**System**',
      '**Version**',
      '确认',
    ]) {
      expect(overviewZh).toContain(phrase);
    }
    for (const stale of ['task-manager', 'Task Manager', 'paseo plugin add', 'npm install', 'npm i ']) {
      expect(overviewZh).not.toContain(stale);
    }
  });

  it('keeps manifest metadata, zh-CN translations, icon, and gallery media intact while reflecting current capabilities', () => {
    const manifest = JSON.parse(readPluginFile('paseo-plugin.json')) as {
      id: string;
      name: string;
      icon: string;
      media: string[];
      requirements: { paseo: string };
      description: string;
      translations?: Record<string, { name?: string; description?: string }>;
    };
    expect(manifest.id).toBe('task-manager');
    expect(manifest.name).toBe('Session Weaver');
    expect(manifest.translations?.['zh-CN']?.name).toBe('Session Weaver');
    expect(manifest.translations?.['zh-CN']?.description).toContain('Session Map');
    expect(manifest.icon).toBe('assets/icon.png');
    expect(existsSync(resolve(PLUGIN_DIR, manifest.icon))).toBe(true);
    expect(manifest.media[0]).toBe('assets/session-map.png');
    expect(manifest.media).toEqual([
      'assets/session-map.png',
      'assets/home-areas.png',
      'assets/project-page.png',
      'assets/weekly-review.png',
    ]);
    for (const asset of manifest.media) {
      expect(existsSync(resolve(PLUGIN_DIR, asset))).toBe(true);
    }
    expect(manifest.requirements.paseo).toBe('>=0.17.0');
    expect(manifest.description).not.toMatch(/blockers|inbox/i);
    expect(manifest.description).toMatch(/project pages/i);
    expect(manifest.description).toMatch(/session maps/i);
  });

  it('keeps all edited settings files React Native compatible and free of stale previews or private names', () => {
    const files = [
      'client/brand.ts',
      'client/guide.tsx',
      'client/release-notes.tsx',
      'client/settings-screen.tsx',
      'client/settings-look.tsx',
      'client/settings-controls.tsx',
      'client/source-settings.tsx',
      'client/base/settings.tsx',
      'client/base/home.tsx',
      'client/base/project.tsx',
      'client/base/hosts.tsx',
      'client/base/modules.tsx',
      'OVERVIEW.md',
    ];
    for (const file of files) {
      const content = readPluginFile(file);
      expect(content).not.toMatch(/<(?:div|span|button|input|section|header|footer|ul|li|p|a)[\s>]/);
      expect(content).not.toMatch(/\bclassName=|\bonClick=/);
      expect(content).not.toMatch(/assets\/previews\/(?:board|inbox|steward)\.jpg/);
      expect(content).not.toMatch(/\b(?:OneSent|OneHome)\b/);
    }
    const releaseNotesSource = readPluginFile('client/release-notes.tsx');
    expect(releaseNotesSource).toContain('<ScrollView nestedScrollEnabled');
  });

  it('summarizes Map queue progress into a compact high-level bar and status line', async () => {
    const baseSettingsPath = ['..', 'client', 'base', 'settings.tsx'].join('/');
    const { summarizeMapQueue } = await import(/* @vite-ignore */ baseSettingsPath) as {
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
        warning?: string;
        shouldPoll: boolean;
      };
    };

    const now = new Date('2026-12-03T20:15:00Z');
    const queuedBehind = summarizeMapQueue({
      due: 32,
      stopped: 0,
      unmapped: 0,
      progress: {
        mapped: 128,
        total: 160,
        dueLive: 0,
        dueBackfill: 32,
        enabled: true,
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
    expect(queuedBehind.percent).toBe(80);
    expect(queuedBehind.badge).toEqual({ label: '80% mapped', tone: 'accent' });
    expect(queuedBehind.countsLabel).toBe('128 / 160');
    expect(queuedBehind.statusLine).toBe('Processing 35 earlier background tasks first · Open any chat’s Map to prioritize it.');
    expect(queuedBehind.shouldPoll).toBe(true);

    const activelyMapping = summarizeMapQueue({
      due: 5,
      stopped: 0,
      unmapped: 0,
      progress: {
        mapped: 95,
        total: 100,
        dueLive: 1,
        dueBackfill: 4,
        enabled: true,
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
    expect(activelyMapping.badge).toEqual({ label: 'Mapping · 95%', tone: 'accent' });
    expect(activelyMapping.statusLine).toBe('Mapping sessions now…');
    expect(activelyMapping.shouldPoll).toBe(true);

    const paused = summarizeMapQueue({
      due: 10,
      stopped: 0,
      unmapped: 0,
      progress: {
        mapped: 90,
        total: 100,
        dueLive: 0,
        dueBackfill: 10,
        enabled: true,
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
    expect(paused.badge).toEqual({ label: 'Paused', tone: 'warning' });
    expect(paused.statusLine).toContain('Paused until ');
    expect(paused.statusLine).toContain('resumes automatically.');
    expect(paused.shouldPoll).toBe(true);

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
    expect(allDone.badge).toEqual({ label: 'All mapped', tone: 'success' });
    expect(allDone.statusLine).toBe('All 160 sessions mapped.');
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
    expect(remainingUnmapped.statusLine).toBe('1 session has not been queued for mapping yet · Click Generate now below.');
  });
});
