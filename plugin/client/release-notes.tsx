import type { PluginTheme } from '@getpaseo/plugin';
import { openExternalUrl } from '@getpaseo/plugin/client';
import { Icon, Modal } from '@getpaseo/plugin/client/ui';
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactElement, type ReactNode } from 'react';
import { Modal as RNModal, Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native';

import notes from '../CHANGELOG.md';
import pkg from '../package.json' with { type: 'json' };
import {
  GITHUB_RELEASES_URL, buildReportIssueUrl, inlineRuns, latestReleaseIsoDate, parseChangelog, shouldShowWhatsNew,
  type InlineRun, type ReleaseEntry,
} from '../shared/changelog.ts';
import {
  readWhatsNewEnabled, readWhatsNewSeen, writeWhatsNewEnabled, writeWhatsNewSeen,
} from '../shared/settings-nav.ts';
import { SettingsAction, SettingsSection, SettingsSwitch, useSettingsLook } from './settings-look.tsx';
import { useViewVersion } from './settings-shell.tsx';
import { useOnboarding } from './setup-coordinator.ts';

type Colors = PluginTheme['colors'];

/** Bounded scroll height preserved for inline previews and layout guardrails. */
export const RELEASE_NOTES_MAX_HEIGHT = {
  desktop: 340,
  compact: 280,
} as const;

export const CHANGELOG_ENTRIES: readonly ReleaseEntry[] = parseChangelog(notes);
export const LATEST_RELEASE_DATE: string | null = latestReleaseIsoDate(CHANGELOG_ENTRIES);

const NOTES_COLUMN_WIDTH = 720;
const DIALOG_INSET = 24;
const SHEET_INSET = 20;

const openUrlQuietly = (url: string): void => {
  void openExternalUrl(url).catch(() => undefined);
};

function renderInlineRuns(runs: readonly InlineRun[], colors: Colors): ReactNode {
  return runs.map((run, idx) => {
    if (run.bold) {
      return <Text key={idx} style={{ fontWeight: '600', color: colors.foreground }}>{run.text}</Text>;
    }
    if (run.code) {
      return <Text key={idx} style={{ fontFamily: 'monospace', fontSize: 12.5, color: colors.foreground }}>{run.text}</Text>;
    }
    return run.text;
  });
}

function ReleaseEntryBlock({
  entry,
  installedVersion,
  colors,
  compact,
}: {
  entry: ReleaseEntry;
  installedVersion: string;
  colors: Colors;
  compact: boolean;
}): ReactElement {
  const isInstalled = entry.version === installedVersion;
  const headingLabel = entry.version ?? entry.title ?? entry.id;
  return <View style={{ gap: compact ? 12 : 14 }}>
    <View
      accessibilityRole="header"
      accessibilityLabel={[headingLabel, isInstalled ? 'installed' : null, entry.date].filter(Boolean).join(', ')}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingBottom: compact ? 10 : 12,
        borderBottomWidth: 1,
        borderBottomColor: colors.border,
      }}
    >
      <Text style={{
        color: colors.foreground,
        fontSize: compact ? 18 : 17,
        lineHeight: compact ? 24 : 23,
        fontWeight: '600',
        fontVariant: ['tabular-nums'],
      }}>
        {headingLabel}
      </Text>
      {isInstalled && (
        <View style={{
          paddingHorizontal: 8,
          paddingVertical: 1,
          borderRadius: 999,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.surface2,
        }}>
          <Text style={{ fontSize: 11.5, lineHeight: 16, color: colors.foregroundMuted, fontWeight: '500' }}>Installed</Text>
        </View>
      )}
      <View style={{ flex: 1 }} />
      {!!entry.date && (
        <Text numberOfLines={1} style={{ fontSize: 12.5, lineHeight: 18, color: colors.foregroundMuted, flexShrink: 1 }}>
          {entry.date}
        </Text>
      )}
    </View>
    {!!entry.version && !!entry.title && (
      <Text style={{ fontSize: 13.5, lineHeight: 20, fontWeight: '600', color: colors.foreground }}>
        {entry.title}
      </Text>
    )}
    <View style={{ gap: 9 }}>
      {entry.items.map((item, idx) => (
        <View key={idx} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 9 }}>
          <View style={{
            width: 4,
            height: 4,
            borderRadius: 2,
            marginTop: 8,
            backgroundColor: colors.foregroundMuted,
            flexShrink: 0,
          }} />
          <Text style={{ flex: 1, fontSize: 13.5, lineHeight: 20, color: colors.foreground }}>
            {renderInlineRuns(inlineRuns(item), colors)}
          </Text>
        </View>
      ))}
    </View>
  </View>;
}

/**
 * Full-feed release notes modal ("What's new in Session Weaver"), modeled on Follow-up's dialog:
 * newest version first, Installed pill on the active version, and a header link to GitHub releases.
 */
export function ReleaseNotesSheet({
  open,
  colors,
  compact,
  onClose,
}: {
  open: boolean;
  colors: Colors;
  compact: boolean;
  onClose(): void;
}): ReactElement | null {
  const win = useWindowDimensions();
  if (!open || CHANGELOG_ENTRIES.length === 0) return null;

  const title = "What's new in Session Weaver";
  const feed = (
    <View style={{ gap: compact ? 28 : 34 }}>
      {CHANGELOG_ENTRIES.map((entry) => (
        <ReleaseEntryBlock
          key={entry.id}
          entry={entry}
          installedVersion={pkg.version}
          colors={colors}
          compact={compact}
        />
      ))}
    </View>
  );

  if (!compact) {
    const width = Math.max(320, Math.min(NOTES_COLUMN_WIDTH + 2 * DIALOG_INSET, win.width - 48));
    return <RNModal transparent visible={open} animationType="fade" onRequestClose={onClose}>
      <View style={{
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
        backgroundColor: 'rgba(0,0,0,0.55)',
      }}>
        <Pressable
          accessible={false}
          focusable={false}
          importantForAccessibility="no"
          onPress={onClose}
          style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
        />
        <View
          role="dialog"
          aria-modal
          aria-label={title}
          style={{
            width,
            maxHeight: '85%',
            flexShrink: 1,
            minHeight: 0,
            overflow: 'hidden',
            backgroundColor: colors.surface0,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: colors.border,
          }}
        >
          <View style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
            paddingLeft: DIALOG_INSET,
            paddingRight: DIALOG_INSET - 8,
            paddingVertical: 14,
            borderBottomWidth: 1,
            borderBottomColor: colors.border,
          }}>
            <Icon name="Gift" size={16} color={colors.foregroundMuted} />
            <Text role="heading" numberOfLines={1} style={{ flex: 1, minWidth: 0, color: colors.foreground, fontSize: 14, fontWeight: '500' }}>
              {title}
            </Text>
            <Pressable
              accessibilityRole="link"
              accessibilityLabel="Release notes on GitHub"
              accessibilityHint="Opens GitHub releases in your browser"
              onPress={() => openUrlQuietly(GITHUB_RELEASES_URL)}
              style={({ pressed }) => ({ padding: 8, borderRadius: 8, opacity: pressed ? 0.72 : 1 })}
            >
              <Icon name="ExternalLink" size={16} color={colors.foregroundMuted} />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close"
              onPress={onClose}
              style={({ pressed }) => ({ padding: 8, borderRadius: 8, opacity: pressed ? 0.72 : 1 })}
            >
              <Icon name="X" size={16} color={colors.foregroundMuted} />
            </Pressable>
          </View>
          <ScrollView
            nestedScrollEnabled
            showsVerticalScrollIndicator
            style={{ flexShrink: 1, minHeight: 0 }}
            contentContainerStyle={{ paddingHorizontal: DIALOG_INSET, paddingTop: 22, paddingBottom: 32 }}
          >
            {feed}
          </ScrollView>
        </View>
      </View>
    </RNModal>;
  }

  return <Modal title={title} open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
    <Modal.Content scrollable={false} contentContainerStyle={{ padding: 0, gap: 0 }} style={{ flex: 1 }}>
      <ScrollView
        nestedScrollEnabled
        showsVerticalScrollIndicator
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingHorizontal: SHEET_INSET, paddingTop: 16, paddingBottom: 24 }}
      >
        {feed}
      </ScrollView>
      <View style={{
        borderTopWidth: 1,
        borderTopColor: colors.border,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'flex-end',
        gap: 8,
        backgroundColor: colors.surface1,
        paddingHorizontal: SHEET_INSET,
        paddingVertical: 10,
      }}>
        <Pressable
          accessibilityRole="link"
          accessibilityLabel="Release notes on GitHub"
          onPress={() => openUrlQuietly(GITHUB_RELEASES_URL)}
          style={({ pressed }) => ({
            minHeight: 34,
            paddingHorizontal: 12,
            borderRadius: 6,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface0,
            justifyContent: 'center',
            opacity: pressed ? 0.72 : 1,
          })}
        >
          <Text style={{ fontSize: 13, fontWeight: '500', color: colors.foreground }}>On GitHub</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close"
          onPress={onClose}
          style={({ pressed }) => ({
            minHeight: 34,
            paddingHorizontal: 14,
            borderRadius: 6,
            borderWidth: 1,
            borderColor: colors.accent,
            backgroundColor: colors.accent,
            justifyContent: 'center',
            opacity: pressed ? 0.72 : 1,
          })}
        >
          <Text style={{ fontSize: 13, fontWeight: '500', color: colors.accentForeground }}>Close</Text>
        </Pressable>
      </View>
    </Modal.Content>
  </Modal>;
}

/** Settings → General → Release notes section (switch + "See all" dialog trigger). */
export function ReleaseNotesSection(): ReactElement {
  const { colors, compact } = useSettingsLook();
  useViewVersion();
  const [open, setOpen] = useState(false);
  const whatsNewEnabled = readWhatsNewEnabled();

  return <>
    <SettingsSection title="Release notes">
      <SettingsSwitch
        label="Show What's new after updates"
        hint="Opens once after an update that brings new release notes. Betas stay quiet."
        value={whatsNewEnabled}
        onValueChange={(next) => writeWhatsNewEnabled(next)}
      />
      <SettingsAction
        label="Release notes"
        hint={`Every version up to ${pkg.version}, newest first.`}
        actionLabel="See all"
        onPress={() => setOpen(true)}
      />
    </SettingsSection>
    <ReleaseNotesSheet open={open} colors={colors} compact={compact} onClose={() => setOpen(false)} />
  </>;
}

/** Backwards-compatible alias for `ReleaseNotesSection`. */
export const ReleaseNotes = ReleaseNotesSection;

/** Settings → General → Help section (Report an issue via prefilled GitHub issue). */
export function HelpSection({
  mode,
  revision,
}: {
  mode: 'host' | 'client';
  revision: string | null;
}): ReactElement {
  return <SettingsSection title="Help">
    <SettingsAction
      label="Report an issue"
      hint="Or an idea or feedback. Opens a prefilled GitHub issue in your browser."
      actionLabel="Report"
      onPress={() => openUrlQuietly(buildReportIssueUrl({ version: pkg.version, revision, mode }))}
    />
  </SettingsSection>;
}

// One What's new dialog per app session across Home & Settings surfaces.
let claimedBy: string | null = null;
const claimListeners = new Set<() => void>();
const getClaim = () => claimedBy;
const subscribeClaim = (listener: () => void) => {
  claimListeners.add(listener);
  return () => { claimListeners.delete(listener); };
};

/**
 * Automatically shows "What's new in Session Weaver" once per device after a stable update with release notes.
 * Never opens on first install, on betas, when disabled in Settings → General, or while onboarding is active.
 */
export function WhatsNewGate({
  surface,
  hostId,
  colors,
  compact,
}: {
  surface: string;
  hostId: string;
  colors: Colors;
  compact: boolean;
}): ReactElement | null {
  const onboarding = useOnboarding(hostId);
  const onboardingActive = onboarding.isPending || !!onboarding.data?.show;
  const viewVersion = useViewVersion();
  const owner = useSyncExternalStore(subscribeClaim, getClaim, getClaim);
  const [closed, setClosed] = useState(false);

  const decision = useMemo(() => shouldShowWhatsNew({
    installed: pkg.version,
    lastSeen: readWhatsNewSeen(),
    enabled: readWhatsNewEnabled(),
    onboarding: onboardingActive,
    entries: CHANGELOG_ENTRIES,
  }), [onboardingActive, viewVersion]);

  useEffect(() => {
    if (!decision.show) {
      if (decision.record) writeWhatsNewSeen(decision.record);
      return;
    }
    if (claimedBy == null) {
      claimedBy = surface;
      claimListeners.forEach((listener) => listener());
    }
  }, [decision, surface]);

  useEffect(() => () => {
    if (claimedBy === surface) {
      claimedBy = null;
      claimListeners.forEach((listener) => listener());
    }
  }, [surface]);

  if (!decision.show || owner !== surface || closed) return null;

  const dismiss = () => {
    writeWhatsNewSeen(pkg.version);
    setClosed(true);
  };

  return <ReleaseNotesSheet open colors={colors} compact={compact} onClose={dismiss} />;
}
