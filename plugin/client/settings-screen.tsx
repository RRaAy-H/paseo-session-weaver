import type { PluginTheme } from '@getpaseo/plugin';
import { useHosts, useRpc, useSettings, type PluginSurfaceProps } from '@getpaseo/plugin/client';
import { Icon, Markdown, SettingsRow as HostRow } from '@getpaseo/plugin/client/ui';
import { useQuery } from '@tanstack/react-query';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { Platform, Pressable, ScrollView, Text, View } from 'react-native';

import manifest from '../paseo-plugin.json' with { type: 'json' };
import pkg from '../package.json' with { type: 'json' };
import overview from '../OVERVIEW.md';
import { baseMapQueue } from '../shared/base.ts';
import { boardOverview } from '../shared/board.ts';
import { modelSettings } from '../shared/models.ts';
import { catalogOverview, centerStatus, settings } from '../shared/settings.ts';
import { AreaSettings, SessionMapSettings } from './base/settings.tsx';
import { useCatalogDetails } from './catalog-details.ts';
import { ModeSwitcher, SettingsQuickStart, type CenterUiMode } from './guide.tsx';
import { ModelSettings } from './models.tsx';
import { ReleaseNotes } from './release-notes.tsx';
import { ClientConnectionSettings, DatabaseSettings, HostPairingSettings, HostSettings, StoragePreferences, SwitchToHostCard } from './settings-controls.tsx';
import { SettingsBadge, SettingsLook, SettingsRow, SettingsSection, settingsLook, useSettingsLook, type SettingsTone } from './settings-look.tsx';
import { SourceSettings } from './source-settings.tsx';

declare const TASK_MANAGER_REVISION: string | null;
type Colors = PluginTheme['colors'];

export const SETTINGS_TABS = [
  {
    name: 'Sources',
    icon: 'Server',
    heading: 'Collection & Sync',
    hint: 'Choose which Paseo hosts to collect, optionally import past conversations, and inspect live sync coverage.',
  },
  {
    name: 'Projects',
    icon: 'FolderKanban',
    heading: 'Areas & Session Maps',
    hint: 'Name the areas Home filters between, queue existing sessions for maps, and retry stopped maps.',
  },
  {
    name: 'Models',
    icon: 'Cpu',
    heading: 'Providers & Models',
    hint: 'Enable analysis providers, load their model lists, and assign models to each analysis role and Steward.',
  },
  {
    name: 'System',
    icon: 'HardDrive',
    heading: 'Client Pairing, Database & Storage',
    hint: 'Share a sw-pair:// pairing code with Client Mode hosts, check database health, and control tool detail retention.',
  },
  {
    name: 'Version',
    icon: 'Info',
    heading: 'Build & Updates',
    hint: 'Read offline release notes for this installed build and check GitHub for newer releases.',
  },
] as const;

export const CLIENT_SETTINGS_TABS = [
  {
    name: 'Connection',
    icon: 'Link2',
    heading: 'Host Connection & Companion',
    hint: 'Pair with your Host Mode center via one sw-pair:// code, inspect live session push, and control companion sidebar display.',
  },
  {
    name: 'Version',
    icon: 'Info',
    heading: 'Build & Updates',
    hint: 'Read offline release notes for this installed build and check GitHub for newer releases.',
  },
] as const;

export type SettingsTab = (typeof SETTINGS_TABS)[number]['name'];
export type ClientSettingsTab = (typeof CLIENT_SETTINGS_TABS)[number]['name'];

export const CORE_FEATURES = [
  {
    id: 'home',
    icon: 'Columns3',
    title: 'Home & Areas',
    short: 'Focus & Later across hosts',
    where: 'Sidebar → Session Weaver',
    tab: 'Projects' as SettingsTab,
    tabCta: 'Configure areas',
    summary: 'Organizes active projects into Focus (P0/P1) and Later, filterable by your Areas and Templates, with live health, position, next step, and session attention marks.',
  },
  {
    id: 'projects',
    icon: 'Layers',
    title: 'Modular Project Pages',
    short: '6 template boards with citations',
    where: 'Open any project or Workspace Brief',
    tab: 'Models' as SettingsTab,
    tabCta: 'Configure models',
    summary: 'Gives every project structured cards tailored to its template (Build, Research, Decision, Pipeline, Operations, Recurring) with source citations, field locks, and undo.',
  },
  {
    id: 'session-map',
    icon: 'Map',
    title: 'Session Map & Records',
    short: '3-level roadmap that follows active tab',
    where: 'Map button in any agent composer',
    tab: 'Projects' as SettingsTab,
    tabCta: 'Manage map queue',
    summary: 'Adds a Map button in every agent composer to open one auto-following Explorer Session Map — Overview on top, recency-faded chapters, LLM-summarized turn headers, and direct jump anchors.',
  },
  {
    id: 'review-steward',
    icon: 'MessageCircle',
    title: 'Weekly Review & Steward',
    short: 'Guided review + cross-project Q&A',
    where: 'Home bar or Command Center',
    tab: 'Models' as SettingsTab,
    tabCta: 'Steward model',
    summary: 'Walk through Focus projects weekly to audit model changes, undo, or reprioritize — and Ask Steward cross-project questions backed by clickable citations, with user-confirmed Paseo agent actions.',
  },
] as const;

export type CoreFeatureId = (typeof CORE_FEATURES)[number]['id'];

const TEMPLATE_NAMES = ['Build', 'Research', 'Decision', 'Pipeline', 'Operations', 'Recurring'] as const;

/**
 * Reserved section heights on desktop to prevent layout jump when switching inside a section:
 * - `showcaseWide`: matches the tallest of the 4 feature previews so the guide card stays fixed-height across switches.
 * - `tabPanelDesktop`: stabilizes shorter settings tabs (`Sources`, `Projects`, `System`) while letting tall tabs
 *   (`Models`, `Version`) grow naturally inside Paseo's single outer scroll without nested scrollbars.
 */
export const SECTION_MIN_HEIGHTS = {
  showcaseWide: 332,
  tabPanelDesktop: 440,
} as const;

export function resolveSettingsTab(requested?: string): SettingsTab {
  if (!requested) return 'Sources';
  const lowered = requested.trim().toLowerCase();
  return SETTINGS_TABS.find(tab => tab.name.toLowerCase() === lowered)?.name ?? 'Sources';
}

// The gallery supplies the original media and resolves its relative links. Inside
// the settings screen the feature showcase is already visible and links need a full URL.
export function formatOverviewBody(raw: string): string {
  return raw
    .replace(/^# .*\n/, '')
    .replace(/^!\[.*?\]\(.*?\)\s*$/gm, '')
    .replace('(README.md)', '(https://github.com/yiju-zhao/paseo-session-weaver/blob/main/plugin/README.md)')
    .trim();
}

const overviewBody = formatOverviewBody(overview);

export function deriveSettingsStatus(input: {
  center?: { running: boolean; reason: string; mode?: 'local' | 'remote'; remoteUrl?: string; remoteConnected?: boolean };
  selectedHostsCount?: number;
  machines?: ReadonlyArray<{ state: string }>;
  stoppedMaps?: number;
}): { pill: { label: string; tone: SettingsTone }; tabAlerts: Partial<Record<SettingsTab, SettingsTone>> } {
  const tabAlerts: Partial<Record<SettingsTab, SettingsTone>> = {};
  if ((input.stoppedMaps ?? 0) > 0) tabAlerts.Projects = 'warning';

  if (input.center?.mode === 'remote') {
    if (input.center.remoteConnected) {
      return { pill: { label: 'Client mode · online', tone: 'success' }, tabAlerts };
    }
    tabAlerts.System = 'warning';
    return { pill: { label: 'Client mode · offline', tone: 'warning' }, tabAlerts };
  }
  if (input.center && !input.center.running) {
    tabAlerts.System = 'warning';
    return { pill: { label: 'Center offline', tone: 'warning' }, tabAlerts };
  }
  if (input.selectedHostsCount === 0) {
    tabAlerts.Sources = 'warning';
    return { pill: { label: 'Select a host', tone: 'warning' }, tabAlerts };
  }
  if (input.machines && input.machines.length > 0) {
    const online = input.machines.filter(m => m.state === 'ok').length;
    if (online === input.machines.length) {
      return { pill: { label: `Online · ${online} ${online === 1 ? 'host' : 'hosts'}`, tone: 'success' }, tabAlerts };
    }
    tabAlerts.Sources = 'warning';
    return { pill: { label: `${online}/${input.machines.length} hosts online`, tone: 'warning' }, tabAlerts };
  }
  if (input.center?.running) {
    return { pill: { label: 'Center online', tone: 'success' }, tabAlerts };
  }
  return { pill: { label: 'Checking status', tone: 'muted' }, tabAlerts };
}

function MiniTag({ label, colors, tone = 'muted', highlighted = false }: {
  label: string; colors: Colors; tone?: SettingsTone; highlighted?: boolean;
}) {
  const { font } = useSettingsLook();
  const color = {
    muted: colors.foregroundMuted,
    accent: colors.accent,
    success: colors.statusSuccess,
    warning: colors.statusWarning,
    danger: colors.statusDanger,
  }[tone];
  return <View style={{
    paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, borderWidth: 1,
    borderColor: highlighted ? colors.accent : tone === 'muted' ? colors.border : color,
    backgroundColor: highlighted ? colors.surface2 : 'transparent',
  }}>
    <Text numberOfLines={1} style={{ ...font(-3), fontWeight: highlighted ? '600' : '500', color: highlighted ? colors.foreground : color }}>{label}</Text>
  </View>;
}

function MiniSessionDot({ kind, count, colors }: { kind: 'needs_input' | 'running' | 'review'; count: number; colors: Colors }) {
  const { font } = useSettingsLook();
  const shape = kind === 'needs_input'
    ? { borderWidth: 2, borderColor: colors.statusWarning }
    : kind === 'review'
      ? { backgroundColor: colors.statusSuccess }
      : { borderWidth: 2, borderColor: colors.accent, borderRightColor: colors.surface2 };
  return <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
    <View style={[{ width: 8, height: 8, borderRadius: 4 }, shape]} />
    <Text style={{ ...font(-3), color: colors.foregroundMuted, fontVariant: ['tabular-nums'] }}>{count}</Text>
  </View>;
}

function HomePreview({ colors }: { colors: Colors }) {
  const { font } = useSettingsLook();
  const rows = [
    {
      title: 'Checkout API', template: 'Build', health: colors.statusWarning,
      position: 'Milestone 2 of 4', next: 'Approve token rate-limit guard',
      marks: [{ kind: 'needs_input' as const, count: 1 }, { kind: 'running' as const, count: 2 }],
    },
    {
      title: 'Latency Study', template: 'Research', health: colors.accent,
      position: '3 experiments · +18%', next: 'Compare cache warm-up trace',
      marks: [{ kind: 'review' as const, count: 1 }],
    },
  ];
  return <View style={{ gap: 8 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
      <View style={{ flexDirection: 'row', gap: 2, padding: 2, borderRadius: 6, backgroundColor: colors.surface2 }}>
        {[['All', '6', true], ['Product', '4', false], ['Infra', '2', false]].map(([name, count, active]) => (
          <View key={String(name)} style={{ flexDirection: 'row', gap: 4, paddingHorizontal: 7, paddingVertical: 2, borderRadius: 4, backgroundColor: active ? colors.surface0 : 'transparent' }}>
            <Text style={{ ...font(-3), fontWeight: active ? '600' : '400', color: active ? colors.foreground : colors.foregroundMuted }}>{name}</Text>
            <Text style={{ ...font(-3), color: colors.foregroundMuted, fontVariant: ['tabular-nums'] }}>{count}</Text>
          </View>
        ))}
      </View>
      <Text style={{ ...font(-3), color: colors.foregroundMuted }}>Focus · P0 & P1</Text>
    </View>
    <View style={{ borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1, overflow: 'hidden' }}>
      {rows.map((row, index) => (
        <View key={row.title} style={{
          flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, paddingVertical: 8,
          borderTopWidth: index === 0 ? 0 : 1, borderColor: colors.border,
        }}>
          <View style={{ width: 4, height: 16, borderRadius: 2, backgroundColor: row.health, flexShrink: 0 }} />
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <Text numberOfLines={1} style={{ ...font(-2), fontWeight: '600', color: colors.foreground }}>{row.title}</Text>
              <MiniTag label={row.template} colors={colors} />
              <Text numberOfLines={1} style={{ ...font(-3), color: colors.foregroundMuted }}>{row.position}</Text>
            </View>
            <Text numberOfLines={1} style={{ ...font(-3), color: colors.foregroundMuted }}>Next · {row.next}</Text>
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, flexShrink: 0 }}>
            {row.marks.map(m => <MiniSessionDot key={m.kind} kind={m.kind} count={m.count} colors={colors} />)}
          </View>
        </View>
      ))}
    </View>
  </View>;
}

function ProjectPreview({ colors, compact }: { colors: Colors; compact: boolean }) {
  const { font } = useSettingsLook();
  return <View style={{ gap: 8 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
      <View style={{ width: 4, height: 14, borderRadius: 2, backgroundColor: colors.accent }} />
      <Text style={{ ...font(-2), fontWeight: '600', color: colors.foreground }}>Checkout API</Text>
      <View style={{ paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, backgroundColor: colors.surface2 }}>
        <Text style={{ ...font(-3), fontWeight: '600', color: colors.foregroundMuted }}>P1</Text>
      </View>
      <Text style={{ ...font(-3), color: colors.foregroundMuted }}>Moving</Text>
    </View>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>
      {TEMPLATE_NAMES.map(name => <MiniTag key={name} label={name} colors={colors} highlighted={name === 'Build'} />)}
    </View>
    <View style={{ flexDirection: compact ? 'column' : 'row', gap: 8 }}>
      <View style={{ flex: 1, minWidth: 0, padding: 9, borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1, gap: 5 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <Text style={{ ...font(-3), fontWeight: '600', color: colors.foreground }}>Now / Next</Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <Icon name="Lock" size={11} color={colors.foregroundMuted} />
            <Text style={{ ...font(-3), color: colors.foregroundMuted }}>Locked</Text>
          </View>
        </View>
        <Text numberOfLines={2} style={{ ...font(-3), color: colors.foreground }}>Add idempotency check before retry rollout</Text>
        <View style={{ flexDirection: 'row', gap: 4, flexWrap: 'wrap' }}>
          <MiniTag label="s:a4f2#12" colors={colors} tone="accent" />
          <MiniTag label="2 sources" colors={colors} />
        </View>
      </View>
      <View style={{ flex: 1, minWidth: 0, padding: 9, borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1, gap: 4 }}>
        <Text style={{ ...font(-3), fontWeight: '600', color: colors.foreground }}>Path & Decisions</Text>
        <Text numberOfLines={1} style={{ ...font(-3), color: colors.statusSuccess }}>✓ Schema & migration ready</Text>
        <Text numberOfLines={1} style={{ ...font(-3), color: colors.foreground }}>● Exponential backoff in progress</Text>
        <Text numberOfLines={1} style={{ ...font(-3), color: colors.foregroundMuted }}>Decision · cap retries at 3</Text>
      </View>
    </View>
  </View>;
}

function SessionMapPreview({ colors }: { colors: Colors }) {
  const { font } = useSettingsLook();
  const chapters = [
    {
      num: '1',
      title: 'Diagnose duplicate retries',
      span: 't1–6',
      current: false,
      items: [
        { dot: colors.statusDanger, text: 'Timeout retry fired without idempotency key', turn: 't3' },
        { dot: colors.foreground, text: 'Persist deduplication key before dispatch', turn: 't5' },
      ],
    },
    {
      num: '2',
      title: 'Verify backoff & rollout',
      span: 't7–18',
      current: true,
      items: [
        { dot: colors.statusSuccess, text: 'Backoff guard passes replay suite', turn: 't16' },
      ],
    },
  ] as const;
  return <View style={{ gap: 8 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, borderWidth: 1, borderColor: colors.accent, backgroundColor: colors.surface1 }}>
        <Icon name="Map" size={11} color={colors.accent} />
        <Text style={{ ...font(-3), fontWeight: '600', color: colors.foreground }}>Map</Text>
        <Text style={{ ...font(-3), color: colors.foregroundMuted }}>in composer</Text>
      </View>
      <Text style={{ ...font(-3), color: colors.foregroundMuted, fontVariant: ['tabular-nums'] }}>Auto-follows active tab · Overview + Map</Text>
    </View>
    <View style={{ padding: 9, borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1, gap: 6 }}>
      <View style={{ gap: 2, paddingBottom: 6, borderBottomWidth: 1, borderBottomColor: colors.border }}>
        <Text style={{ ...font(-3), fontWeight: '700', letterSpacing: 0.7, color: colors.foregroundMuted }}>OVERVIEW</Text>
        <Text numberOfLines={1} style={{ ...font(-3), fontWeight: '500', color: colors.foreground }}>Eliminate duplicate webhook charges under timeout retries</Text>
      </View>
      {chapters.map(ch => (
        <View key={ch.num} style={{ gap: 3 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: ch.current ? colors.accent : colors.foregroundMuted }} />
            <Text numberOfLines={1} style={{ ...font(-3), fontWeight: '600', color: colors.foreground, flex: 1, minWidth: 0 }}>{ch.num} {ch.title}</Text>
            <Text style={{ ...font(-3), color: colors.foregroundMuted, fontVariant: ['tabular-nums'] }}>{ch.span} ›</Text>
          </View>
          {ch.items.map(item => (
            <View key={item.turn} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 12 }}>
              <View style={{ width: 5, height: 5, borderRadius: 2.5, backgroundColor: item.dot }} />
              <Text numberOfLines={1} style={{ ...font(-3), color: colors.foregroundMuted, flex: 1, minWidth: 0 }}>{item.text}</Text>
              <Text style={{ ...font(-3), color: colors.accent, fontVariant: ['tabular-nums'] }}>{item.turn} ›</Text>
            </View>
          ))}
        </View>
      ))}
    </View>
  </View>;
}

function ReviewStewardPreview({ colors, compact }: { colors: Colors; compact: boolean }) {
  const { font } = useSettingsLook();
  return <View style={{ flexDirection: compact ? 'column' : 'row', gap: 8 }}>
    <View style={{ flex: 1, minWidth: 0, padding: 9, borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1, gap: 6 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
        <Text style={{ ...font(-3), fontWeight: '600', color: colors.foreground }}>Weekly Review</Text>
        <Text style={{ ...font(-3), color: colors.foregroundMuted }}>Focus audit</Text>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <MiniTag label="Added" colors={colors} tone="accent" />
        <Text numberOfLines={1} style={{ ...font(-3), color: colors.foreground, flex: 1, minWidth: 0 }}>Idempotency check</Text>
        <Text style={{ ...font(-3), color: colors.foregroundMuted, textDecorationLine: 'underline' }}>Undo</Text>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <MiniTag label="Changed" colors={colors} />
        <Text numberOfLines={1} style={{ ...font(-3), color: colors.foreground, flex: 1, minWidth: 0 }}>Priority kept at P1</Text>
      </View>
    </View>
    <View style={{ flex: 1, minWidth: 0, padding: 9, borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1, gap: 5 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
        <Text style={{ ...font(-3), fontWeight: '600', color: colors.foreground }}>Ask Steward</Text>
        <MiniTag label="Cited" colors={colors} />
      </View>
      <Text numberOfLines={1} style={{ ...font(-3), color: colors.foregroundMuted }}>“What’s blocking Checkout API?”</Text>
      <Text numberOfLines={2} style={{ ...font(-3), color: colors.foreground }}>Token rate-limit check is awaiting review.</Text>
      <View style={{ flexDirection: 'row', gap: 4, flexWrap: 'wrap' }}>
        <MiniTag label="s:a4f2#18" colors={colors} tone="accent" />
        <MiniTag label="s:b91c#4" colors={colors} tone="accent" />
      </View>
    </View>
  </View>;
}

function FeaturePreview({ id, colors, stacked }: { id: CoreFeatureId; colors: Colors; stacked: boolean }) {
  if (id === 'home') return <HomePreview colors={colors} />;
  if (id === 'projects') return <ProjectPreview colors={colors} compact={stacked} />;
  if (id === 'session-map') return <SessionMapPreview colors={colors} />;
  return <ReviewStewardPreview colors={colors} compact={stacked} />;
}

const SettingsIntro = memo(function SettingsIntro({ colors, compact, wide, stackedPreview, statusPill, onSelectTab }: {
  colors: Colors;
  compact: boolean;
  wide: boolean;
  stackedPreview: boolean;
  statusPill: { label: string; tone: SettingsTone };
  onSelectTab(tab: SettingsTab): void;
}) {
  const { font } = useSettingsLook();
  const [selectedId, setSelectedId] = useState<CoreFeatureId>('home');
  const [guideOpen, setGuideOpen] = useState(true);
  const [previewOpen, setPreviewOpen] = useState(true);
  const active = CORE_FEATURES.find(f => f.id === selectedId) ?? CORE_FEATURES[0];

  return <View style={{ gap: 10 }}>
    {/* Compact live status & feature-guide toggle (avoids duplicating Paseo's own top plugin name & description) */}
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, paddingHorizontal: compact ? 0 : 4 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <SettingsBadge dot tone={statusPill.tone} label={statusPill.label} />
        <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 5, backgroundColor: colors.surface2 }}>
          <Text style={{ ...font(-2), color: colors.foregroundMuted, fontVariant: ['tabular-nums'] }}>{'v' + pkg.version}</Text>
        </View>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={guideOpen ? 'Hide feature guide' : 'Show feature guide'}
        accessibilityState={{ expanded: guideOpen }} onPress={() => setGuideOpen(!guideOpen)}
        hitSlop={compact ? 4 : 0}
        style={({ pressed }) => ({
          flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 3,
          borderRadius: 6, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1,
          opacity: pressed ? 0.72 : 1,
        })}>
        <Text style={{ ...font(-2), color: colors.foregroundMuted, fontWeight: '500' }}>{guideOpen ? 'Hide guide' : 'What it does'}</Text>
        <Icon name={guideOpen ? 'ChevronUp' : 'ChevronDown'} size={13} color={colors.foregroundMuted} />
      </Pressable>
    </View>

    {/* Core capabilities showcase: all 4 pillars visible at a glance + fixed-height desktop stage to prevent layout jump */}
    {guideOpen && (
      <View style={{
        flexDirection: wide ? 'row' : 'column', overflow: 'hidden', borderRadius: 10,
        borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1,
        minHeight: wide ? SECTION_MIN_HEIGHTS.showcaseWide : undefined,
      }}>
        {wide ? (
          <View accessibilityRole="tablist" accessibilityLabel="Session Weaver core features"
            style={{ width: '42%', minWidth: 268, maxWidth: 380, backgroundColor: colors.surface1 }}>
            {CORE_FEATURES.map((feature, index) => {
              const selected = feature.id === active.id;
              return <Pressable key={feature.id} accessibilityRole="tab" accessibilityLabel={feature.title}
                accessibilityState={{ selected }} onPress={() => setSelectedId(feature.id)}
                style={({ pressed }) => ({
                  flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 11, paddingRight: 14,
                  paddingLeft: selected ? 11 : 14,
                  borderLeftWidth: selected ? 3 : 0, borderLeftColor: colors.accent,
                  borderTopWidth: index === 0 ? 0 : 1, borderTopColor: colors.border,
                  backgroundColor: selected ? colors.surface0 : colors.surface1,
                  opacity: pressed ? 0.8 : 1,
                })}>
                <Icon name={feature.icon} size={15} color={selected ? colors.accent : colors.foregroundMuted} />
                <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                  <Text numberOfLines={1} style={{ ...font(-1), fontWeight: selected ? '600' : '500', color: selected ? colors.foreground : colors.foregroundMuted }}>{feature.title}</Text>
                  <Text numberOfLines={1} style={{ ...font(-2), color: colors.foregroundMuted }}>{feature.short}</Text>
                </View>
                {selected && <Icon name="ChevronRight" size={14} color={colors.foregroundMuted} />}
              </Pressable>;
            })}
          </View>
        ) : (
          <View style={{ borderBottomWidth: 1, borderColor: colors.border, paddingHorizontal: 10, paddingVertical: 8 }}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
              {CORE_FEATURES.map(feature => {
                const selected = feature.id === active.id;
                return <Pressable key={feature.id} accessibilityRole="tab" accessibilityLabel={feature.title}
                  accessibilityState={{ selected }} onPress={() => setSelectedId(feature.id)}
                  style={({ pressed }) => ({
                    flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 5,
                    borderRadius: 6, borderWidth: 1,
                    borderColor: selected ? colors.accent : colors.border,
                    backgroundColor: selected ? colors.surface0 : colors.surface2,
                    opacity: pressed ? 0.78 : 1,
                  })}>
                  <Icon name={feature.icon} size={13} color={selected ? colors.accent : colors.foregroundMuted} />
                  <Text numberOfLines={1} style={{ ...font(-2), fontWeight: selected ? '600' : '500', color: selected ? colors.foreground : colors.foregroundMuted }}>{feature.title}</Text>
                </Pressable>;
              })}
            </ScrollView>
          </View>
        )}

        <View style={{
          flex: 1, minWidth: 0, backgroundColor: colors.surface0,
          borderLeftWidth: wide ? 1 : 0, borderColor: colors.border,
          padding: compact ? 12 : 16, gap: 12,
        }}>
          <View style={{ gap: 6 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, flexShrink: 1 }}>
                <Text style={{ ...font(), fontWeight: '600', color: colors.foreground }}>{active.title}</Text>
                <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 4, backgroundColor: colors.surface2 }}>
                  <Text style={{ ...font(-3), color: colors.foregroundMuted }}>{active.where}</Text>
                </View>
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Pressable accessibilityRole="button" accessibilityLabel={`${active.tabCta} in ${active.tab} tab`}
                  onPress={() => onSelectTab(active.tab)} hitSlop={compact ? 4 : 0}
                  style={({ pressed }) => ({
                    flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 3,
                    borderRadius: 6, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1,
                    opacity: pressed ? 0.72 : 1,
                  })}>
                  <Text style={{ ...font(-2), color: colors.accent, fontWeight: '500' }}>{active.tabCta}</Text>
                  <Icon name="ArrowRight" size={12} color={colors.accent} />
                </Pressable>
                {!wide && <Pressable accessibilityRole="button" accessibilityLabel={previewOpen ? 'Hide preview' : 'Show preview'}
                  onPress={() => setPreviewOpen(!previewOpen)} hitSlop={4}
                  style={({ pressed }) => ({
                    paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, borderWidth: 1,
                    borderColor: colors.border, backgroundColor: colors.surface1, opacity: pressed ? 0.72 : 1,
                  })}>
                  <Text style={{ ...font(-2), color: colors.foregroundMuted }}>{previewOpen ? 'Hide preview' : 'Preview'}</Text>
                </Pressable>}
              </View>
            </View>
            <Text style={{ ...font(-1), color: colors.foregroundMuted }}>{active.summary}</Text>
          </View>

          {(wide || previewOpen) && <View style={wide ? { flex: 1, justifyContent: 'center' } : undefined}>
            <FeaturePreview id={active.id} colors={colors} stacked={stackedPreview} />
          </View>}
        </View>
      </View>
    )}
  </View>;
});

function Columns({ wide, left, right }: { wide: boolean; left: ReactNode; right: ReactNode }) {
  return <View style={{ flexDirection: wide ? 'row' : 'column', gap: wide ? 24 : 12 }}>
    {[left, right].map((content, i) => <View key={i} style={{ flex: wide && i === 0 ? 1 : undefined, width: wide && i === 1 ? '44%' : undefined, maxWidth: wide && i === 1 ? 640 : undefined, minWidth: 0 }}>{content}</View>)}
  </View>;
}

const SettingsFooter = memo(function SettingsFooter({ colors, host, embedded }: { colors: Colors; host: PluginSurfaceProps['host']; embedded: boolean }) {
  const { font } = useSettingsLook();
  const { source, attached } = useCatalogDetails(embedded);
  const readCatalog = useRpc(catalogOverview);
  const catalog = useQuery({ queryKey: ['task-manager-catalog-overview', host.id], queryFn: () => readCatalog({}),
    enabled: embedded, staleTime: Infinity, retry: false });
  const rows = [
    ['Package version', pkg.version], ['Source revision', TASK_MANAGER_REVISION ?? 'Unavailable'],
    ['Manifest ID', manifest.id], ['Paseo requirement', manifest.requirements.paseo],
    ['Node.js requirement', pkg.engines.node], ['Connected host', host.label || host.id],
  ];
  const value = (text: string) => <Text selectable numberOfLines={1} style={{ color: colors.foregroundMuted, maxWidth: 320, ...font() }}>{text}</Text>;
  const showOverview = !embedded || catalog.isError || catalog.data === false;
  return <>
    {/* Host rows for the gallery's Details card; each carries its own divider because the card adds none. */}
    {embedded && Platform.OS === 'web' && <View ref={source} style={{ display: 'none' }}>
      {rows.map(([label, text]) => <View key={label} style={{ borderTopWidth: 1, borderTopColor: colors.border }}>
        <HostRow label={label}>{value(text)}</HostRow></View>)}
    </View>}
    {(showOverview || !attached) && <View style={{ borderTopWidth: 1, borderColor: colors.border, paddingTop: 16, gap: 24 }}>
      {showOverview && <OverviewSection colors={colors} />}
      {!attached && <SettingsSection title="Details">
        {rows.map(([label, text]) => <SettingsRow key={label} label={label}>{value(text)}</SettingsRow>)}
      </SettingsSection>}
    </View>}
  </>;
});

/** Owns active tab state locally so switching settings tabs never re-renders sibling sections (`SettingsIntro` / `SettingsFooter`). */
const SettingsTabsSection = memo(function SettingsTabsSection({
  surfaceProps,
  colors,
  compact,
  wide,
  requestedTab,
  tabAlerts,
  selectTabRef,
  actualMode,
  viewMode,
  remoteUrl,
  onResetViewMode,
}: {
  surfaceProps: PluginSurfaceProps & { params?: Record<string, string>; embedded?: boolean };
  colors: Colors;
  compact: boolean;
  wide: boolean;
  requestedTab?: string;
  tabAlerts: Partial<Record<SettingsTab, SettingsTone>>;
  selectTabRef: MutableRefObject<(tab: SettingsTab) => void>;
  actualMode: CenterUiMode;
  viewMode: CenterUiMode;
  remoteUrl: string;
  onResetViewMode(): void;
}) {
  const { font } = useSettingsLook();
  const [hostTab, selectHostTab] = useState<SettingsTab>(() => resolveSettingsTab(requestedTab));
  const [clientTab, selectClientTab] = useState<ClientSettingsTab>(() =>
    requestedTab?.trim().toLowerCase() === 'version' ? 'Version' : 'Connection',
  );

  useEffect(() => {
    selectTabRef.current = selectHostTab;
  }, [selectTabRef]);
  useEffect(() => {
    if (!requestedTab) return;
    selectHostTab(resolveSettingsTab(requestedTab));
    if (requestedTab.trim().toLowerCase() === 'version') selectClientTab('Version');
  }, [requestedTab]);

  if (viewMode === 'client') {
    const activeClientTab = CLIENT_SETTINGS_TABS.find(s => s.name === clientTab) ?? CLIENT_SETTINGS_TABS[0];
    return <View style={{ gap: 20 }}>
      <View style={{ gap: 10, paddingHorizontal: compact ? 0 : 4 }}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <View accessibilityRole="tablist" accessibilityLabel="Client Mode settings sections"
            style={{ flexDirection: 'row', alignItems: 'stretch', gap: 2, borderRadius: 8, padding: 3, minHeight: compact ? 36 : 32, backgroundColor: colors.surface2 }}>
            {CLIENT_SETTINGS_TABS.map(s => {
              const selected = clientTab === s.name;
              const alertTone = s.name === 'Connection' ? tabAlerts.System : undefined;
              return <Pressable key={s.name} accessibilityRole="tab" accessibilityLabel={alertTone ? `${s.name}, needs attention` : s.name}
                accessibilityState={{ selected }} hitSlop={compact ? { top: 4, bottom: 4 } : undefined}
                onPress={() => selectClientTab(s.name)} style={({ pressed }) => ({
                  flexDirection: 'row', alignItems: 'center', gap: 6,
                  paddingHorizontal: compact ? 10 : 12, paddingVertical: 4,
                  borderWidth: 1, borderColor: selected ? colors.border : 'transparent',
                  borderRadius: 6, backgroundColor: selected ? colors.surface0 : 'transparent',
                  opacity: pressed ? 0.78 : 1,
                })}>
                <Icon name={s.icon} size={14} color={selected ? colors.foreground : colors.foregroundMuted} />
                <Text numberOfLines={1} style={{ ...font(-1), color: selected ? colors.foreground : colors.foregroundMuted, fontWeight: selected ? '600' : '400' }}>{s.name}</Text>
                {alertTone && <View style={{
                  width: 6, height: 6, borderRadius: 3,
                  backgroundColor: alertTone === 'danger' ? colors.statusDanger : alertTone === 'warning' ? colors.statusWarning : colors.accent,
                }} />}
              </Pressable>;
            })}
          </View>
        </ScrollView>
        <View style={{ gap: 2 }}>
          <Text accessibilityRole="header" style={{ color: colors.foreground, ...font(1), fontWeight: '600' }}>{activeClientTab.heading}</Text>
          <Text style={{ color: colors.foregroundMuted, ...font(-1) }}>{activeClientTab.hint}</Text>
        </View>
      </View>

      <View style={{ minHeight: compact ? undefined : SECTION_MIN_HEIGHTS.tabPanelDesktop }}>
        {clientTab === 'Connection' && <Columns wide={wide}
          left={<ClientConnectionSettings onConnected={onResetViewMode} />}
          right={actualMode === 'client'
            ? <SourceSettings hostId={surfaceProps.host.id} />
            : <SettingsSection title="What Client Mode does">
              <SettingsRow label="No local database or duplicate models" hint="All analysis, storage, and token usage stay on your single Host Mode machine." />
              <SettingsRow label="Native Map buttons on this host" hint="Adds the Map pill above every composer and auto-following Explorer Session Maps here." />
              <SettingsRow label="Automatic session sync & single sidebar" hint="Pushes this host’s sessions automatically and hides the duplicate sidebar dashboard while your Host Mode machine is in Paseo App." />
            </SettingsSection>} />}
        {clientTab === 'Version' && <ReleaseNotes colors={colors} />}
      </View>
    </View>;
  }

  if (actualMode === 'client') {
    return <View style={{ minHeight: compact ? undefined : SECTION_MIN_HEIGHTS.tabPanelDesktop }}>
      <SwitchToHostCard remoteUrl={remoteUrl} onSwitched={onResetViewMode} />
    </View>;
  }

  const activeTab = SETTINGS_TABS.find(s => s.name === hostTab) ?? SETTINGS_TABS[0];

  return <View style={{ gap: 20 }}>
    {/* Segmented tab bar + active tab title/intro, adapted from Better Paseo's settings pattern */}
    <View style={{ gap: 10, paddingHorizontal: compact ? 0 : 4 }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <View accessibilityRole="tablist" accessibilityLabel="Session Weaver settings sections"
          style={{ flexDirection: 'row', alignItems: 'stretch', gap: 2, borderRadius: 8, padding: 3, minHeight: compact ? 36 : 32, backgroundColor: colors.surface2 }}>
          {SETTINGS_TABS.map(s => {
            const selected = hostTab === s.name;
            const alertTone = tabAlerts[s.name];
            return <Pressable key={s.name} accessibilityRole="tab" accessibilityLabel={alertTone ? `${s.name}, needs attention` : s.name}
              accessibilityState={{ selected }} hitSlop={compact ? { top: 4, bottom: 4 } : undefined}
              onPress={() => selectHostTab(s.name)} style={({ pressed }) => ({
                flexDirection: 'row', alignItems: 'center', gap: 6,
                paddingHorizontal: compact ? 10 : 12, paddingVertical: 4,
                borderWidth: 1, borderColor: selected ? colors.border : 'transparent',
                borderRadius: 6, backgroundColor: selected ? colors.surface0 : 'transparent',
                opacity: pressed ? 0.78 : 1,
              })}>
              <Icon name={s.icon} size={14} color={selected ? colors.foreground : colors.foregroundMuted} />
              <Text numberOfLines={1} style={{ ...font(-1), color: selected ? colors.foreground : colors.foregroundMuted, fontWeight: selected ? '600' : '400' }}>{s.name}</Text>
              {alertTone && <View style={{
                width: 6, height: 6, borderRadius: 3,
                backgroundColor: alertTone === 'danger' ? colors.statusDanger : alertTone === 'warning' ? colors.statusWarning : colors.accent,
              }} />}
            </Pressable>;
          })}
        </View>
      </ScrollView>

      <View style={{ gap: 2 }}>
        <Text accessibilityRole="header" style={{ color: colors.foreground, ...font(1), fontWeight: '600' }}>{activeTab.heading}</Text>
        <Text style={{ color: colors.foregroundMuted, ...font(-1) }}>{activeTab.hint}</Text>
      </View>
    </View>

    <View style={{ minHeight: compact ? undefined : SECTION_MIN_HEIGHTS.tabPanelDesktop }}>
      {hostTab === 'Sources' && <Columns wide={wide} left={<HostSettings {...surfaceProps} />} right={<SourceSettings hostId={surfaceProps.host.id} />} />}
      {hostTab === 'Projects' && <Columns wide={wide} left={<AreaSettings hostId={surfaceProps.host.id} />} right={<SessionMapSettings hostId={surfaceProps.host.id} />} />}
      {hostTab === 'Models' && <ModelSettings wide={wide} />}
      {hostTab === 'System' && <Columns wide={wide}
        left={<View style={{ gap: 16 }}><HostPairingSettings /><DatabaseSettings /></View>}
        right={<StoragePreferences />} />}
      {hostTab === 'Version' && <ReleaseNotes colors={colors} />}
    </View>
  </View>;
});

function OverviewSection({ colors }: { colors: Colors }) {
  const { font } = useSettingsLook();
  const [expanded, setExpanded] = useState(true);
  return <View style={{ gap: 6 }}>
    <Pressable accessibilityRole="button" accessibilityLabel="Overview" accessibilityState={{ expanded }}
      onPress={() => setExpanded(!expanded)} style={{ flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 8, minHeight: 32 }}>
      <Text style={{ ...font(-1), fontWeight: '600', color: colors.foregroundMuted }}>Overview &amp; Reference</Text>
      <Icon name={expanded ? 'ChevronUp' : 'ChevronDown'} size={15} color={colors.foregroundMuted} />
    </Pressable>
    {expanded && <View style={{ padding: 16, backgroundColor: colors.surface1, borderRadius: 10, borderWidth: 1, borderColor: colors.border }}>
      <Markdown>{overviewBody}</Markdown>
    </View>}
  </View>;
}

export function SettingsScreen(props: PluginSurfaceProps & { params?: Record<string, string>; embedded?: boolean }) {
  const { theme: { colors } } = props;
  const [width, measure] = useState(0);
  const compact = props.layout.compact;
  const wide = !compact && width >= 960;
  const showcaseWide = !compact && width >= 820;
  const stackedPreview = compact || (width > 0 && width < 540);
  // Stabilize provider identity so internal section toggles never force unrelated subtrees to re-render.
  const look = useMemo(() => settingsLook(props.theme, compact), [props.theme, compact]);
  const root = useRef<View>(null);
  const selectTabRef = useRef<(tab: SettingsTab) => void>(() => {});
  const [selectedMode, setSelectedMode] = useState<CenterUiMode>();
  const handleSelectTab = useCallback((next: SettingsTab) => {
    setSelectedMode('host');
    selectTabRef.current(next);
  }, []);
  const handleConnectCompanion = useCallback(() => {
    setSelectedMode('client');
  }, []);
  const handleResetViewMode = useCallback(() => {
    setSelectedMode(undefined);
  }, []);

  // Share query keys with child panels so header status & tab badges add no duplicate requests.
  const appHosts = useHosts();
  const otherHosts = useMemo(() => appHosts.filter(h => h.serverId !== props.host.id), [appHosts, props.host.id]);
  const prefs = useSettings(settings);
  const readCenter = useRpc(centerStatus);
  const readOverview = useRpc(boardOverview);
  const readQueue = useRpc(baseMapQueue);
  const readModels = useRpc(modelSettings);
  const centerQuery = useQuery({ queryKey: ['task-manager-center-status', props.host.id], queryFn: () => readCenter({}), staleTime: 10_000, retry: false });
  const isRemoteMode = centerQuery.data?.mode === 'remote';
  const actualMode: CenterUiMode = isRemoteMode ? 'client' : 'host';
  const viewMode: CenterUiMode = selectedMode ?? actualMode;
  const overviewQuery = useQuery({ queryKey: ['task-board', props.host.id, 'overview', {}], queryFn: () => readOverview({}), staleTime: 10_000, retry: false });
  const queueQuery = useQuery({ queryKey: ['task-manager-map-queue', props.host.id], queryFn: () => readQueue({}), staleTime: Infinity, retry: false });
  const modelsQuery = useQuery({
    queryKey: ['task-manager-models-ready', props.host.id],
    queryFn: () => readModels({}),
    enabled: !isRemoteMode && centerQuery.data?.running === true,
    staleTime: 15_000,
    retry: false,
  });

  const machines = overviewQuery.data && 'value' in overviewQuery.data ? overviewQuery.data.value.machines : undefined;
  const stoppedMaps = queueQuery.data && 'value' in queueQuery.data ? queueQuery.data.value.stopped : undefined;
  const selectedHostsCount = prefs.status === 'ready' ? prefs.values.selectedHosts.length : undefined;
  const hasReadyProvider = modelsQuery.data?.providers.some(p => p.enabled && p.ready);
  const derived = deriveSettingsStatus({
    center: centerQuery.data,
    selectedHostsCount,
    machines,
    stoppedMaps,
  });
  const statusPill = useMemo(() => derived.pill, [derived.pill.label, derived.pill.tone]);
  const alertsKey = SETTINGS_TABS.map(s => `${s.name}:${derived.tabAlerts[s.name] ?? ''}`).join('|');
  const tabAlerts = useMemo(() => derived.tabAlerts, [alertsKey]);

  // The desktop gallery centres settings in a capped host column. Restore that
  // column on exit so the wider layout applies only while this plugin is open.
  useEffect(() => {
    if (!props.embedded || compact || Platform.OS !== 'web' || typeof getComputedStyle !== 'function') return;
    let el = (root.current as unknown as HTMLElement | null)?.parentElement;
    for (let i = 0; el && i < 12; i++, el = el.parentElement) {
      const max = /^(\d+(?:\.\d+)?)px$/.exec(getComputedStyle(el).maxWidth);
      if (!max) continue;
      if (Number(max[1]) >= 1440) return;
      const column = el, old = el.style.maxWidth;
      column.style.maxWidth = '1440px';
      return () => { if (column.style.maxWidth === '1440px') column.style.maxWidth = old; };
    }
  }, [props.embedded, compact]);

  const remoteUrl = centerQuery.data?.remoteUrl ?? '';

  const content = <SettingsLook.Provider value={look}>
    <SettingsIntro colors={colors} compact={compact} wide={showcaseWide} stackedPreview={stackedPreview} statusPill={statusPill} onSelectTab={handleSelectTab} />
    <ModeSwitcher colors={colors} compact={compact} actualMode={actualMode} selectedMode={viewMode} onSelectMode={setSelectedMode} />
    <SettingsQuickStart
      colors={colors}
      compact={compact}
      viewMode={viewMode}
      isRemoteMode={isRemoteMode}
      remoteConnected={Boolean(centerQuery.data?.remoteConnected)}
      remoteUrl={remoteUrl}
      selectedHostsCount={selectedHostsCount}
      hasReadyProvider={hasReadyProvider}
      otherHosts={otherHosts}
      onSelectTab={handleSelectTab}
      onConnectCompanion={handleConnectCompanion}
    />
    <SettingsTabsSection surfaceProps={props} colors={colors} compact={compact} wide={wide}
      requestedTab={props.params?.tab} tabAlerts={tabAlerts} selectTabRef={selectTabRef}
      actualMode={actualMode} viewMode={viewMode} remoteUrl={remoteUrl} onResetViewMode={handleResetViewMode} />
    <SettingsFooter colors={colors} host={props.host} embedded={!!props.embedded} />
  </SettingsLook.Provider>;

  if (props.embedded) {
    // The gallery already owns the vertical scroll view.
    return <View ref={root} onLayout={e => measure(e.nativeEvent.layout.width)} style={{ alignSelf: 'stretch', backgroundColor: colors.surface0, paddingVertical: 16, marginHorizontal: compact ? -4 : 0, gap: 20, minWidth: 0 }}>{content}</View>;
  }
  return <ScrollView style={{ flex: 1, backgroundColor: colors.surface0 }} keyboardShouldPersistTaps="handled"
    onLayout={e => measure(e.nativeEvent.layout.width)}
    contentContainerStyle={{ alignSelf: 'center', width: '100%', maxWidth: 1440, paddingHorizontal: compact ? 12 : 16, paddingVertical: 16, gap: 20 }}>
    {content}
  </ScrollView>;
}
