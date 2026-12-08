import type { RpcOutput } from '@getpaseo/plugin';
import { useRpc, useSubscription } from '@getpaseo/plugin/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactElement } from 'react';
import { Text, TextInput, View } from 'react-native';

import { localTime } from '../../../src/shared/board-time.ts';
import { baseAreas, baseAreasWrite, baseChanges, baseMapQueue, boardSessionMaps } from '../../shared/base.ts';
import { BASE_QUERY_PREFIX, queryKeys } from '../center-state.ts';
import { SettingsAction, SettingsBadge, SettingsButton, SettingsField, SettingsRow, SettingsSection, SettingsSegments, type SettingsTone, useSettingsLook } from '../settings-look.tsx';
import { hostColor } from './host-model.ts';

// The base's part of the settings screen: Areas and Context Weaving & Session Maps controls.
// Drawn in the settings screen's own look, beside its other sections.

/** The areas Home switches between. The server keeps the list whole, so a rename writes it with the old name replaced. */
export function AreaSettings({ hostId }: { hostId: string }): ReactElement {
  const { colors, font } = useSettingsLook();
  const read = useRpc(baseAreas);
  const write = useRpc(baseAreasWrite);
  const cache = useQueryClient();
  const key = queryKeys.base(hostId, 'areas', {});
  const areas = useQuery({ queryKey: key, queryFn: () => read({}), staleTime: Infinity, retry: false });
  const [renaming, setRenaming] = useState<{ from: string; to: string }>();
  const [error, setError] = useState('');
  const save = useMutation({
    mutationFn: write,
    onSuccess(answer) {
      if ('status' in answer) {
        setError(answer.message);
        return;
      }
      // Base screens learn of the change from `base.changes`; this screen is not one of them.
      cache.setQueryData(key, { value: answer.areas });
      setError('');
      setRenaming(undefined);
    },
    onError: (failure) => setError(failure.message),
  });
  const list = areas.data && 'value' in areas.data ? areas.data.value : undefined;
  const trailing = list ? <SettingsBadge label={`${list.length} ${list.length === 1 ? 'area' : 'areas'}`} /> : undefined;
  return <SettingsSection title="Areas" trailing={trailing}>
    {areas.isError && <SettingsRow label="Areas unavailable" error={areas.error.message} />}
    {areas.data && 'reason' in areas.data && <SettingsRow label="Center unavailable" hint={areas.data.reason} />}
    {list?.length === 0 && <SettingsRow label="No areas yet" hint="Home shows every project together until you add an area." />}
    {list?.map((area) => renaming?.from === area
      ? <SettingsRow key={area} label={'Rename ' + area}>
        <View style={{ flexDirection: 'row', flexShrink: 1, gap: 8 }}>
          <TextInput accessibilityLabel={'New name for ' + area} autoFocus value={renaming.to} onChangeText={(to) => setRenaming({ from: area, to })}
            style={{ ...font(), borderRadius: 6, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface0, color: colors.foreground, minHeight: 32, paddingHorizontal: 8, flexGrow: 1, flexBasis: 160 }} />
          <SettingsButton label="Save" disabled={save.isPending || renaming.to.trim() === ''}
            onPress={() => save.mutate({ areas: list.map((each) => (each === area ? renaming.to.trim() : each)) })} />
          <SettingsButton label="Cancel" onPress={() => setRenaming(undefined)} />
        </View>
      </SettingsRow>
      : <SettingsRow key={area} label={area}>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <SettingsButton label="Rename" accessibilityLabel={'Rename ' + area} disabled={save.isPending} onPress={() => setRenaming({ from: area, to: area })} />
          <SettingsButton label="Remove" accessibilityLabel={'Remove ' + area} disabled={save.isPending} onPress={() => save.mutate({ areas: list.filter((each) => each !== area) })} />
        </View>
      </SettingsRow>)}
    {list && <SettingsField label="Add an area" placeholder="Company, Personal…" saving={save.isPending}
      hint="Each project is filed under at most one area. Move a project elsewhere before removing or renaming its area."
      // A failed call is already shown by the mutation; the field keeps what was typed.
      onSave={(name) => save.mutateAsync({ areas: [...list, name] }).then((answer) => 'areas' in answer, () => false)} />}
    {error !== '' && <SettingsRow label="Not saved" error={error} />}
  </SettingsSection>;
}

export type MapQueueData = Extract<RpcOutput<typeof baseMapQueue>, { value: unknown }>['value'];
export type MapQueueProgressData = NonNullable<MapQueueData['progress']>;
export type MapQueueHostProgressData = NonNullable<MapQueueProgressData['byHost']>[number];
export type WeavingMode = 'auto' | 'on_demand' | 'paused';
export type MapLanguage = 'auto' | 'zh' | 'en';

export type HostProgressSummary = {
  host: string;
  color: string;
  percent: number | null;
  countsLabel: string;
  detail: string;
  tone: SettingsTone;
  isActive: boolean;
  online: boolean;
  paused: boolean;
};

/** Splits per-device weaving rows into currently connected devices vs historical offline/legacy devices. */
export function partitionHostProgress(items: readonly HostProgressSummary[]): {
  online: HostProgressSummary[];
  offline: HostProgressSummary[];
} {
  const online: HostProgressSummary[] = [];
  const offline: HostProgressSummary[] = [];
  for (const item of items) {
    if (item.online) online.push(item);
    else offline.push(item);
  }
  return { online, offline };
}

/** Formats one device's Session Map weaving status for the per-device breakdown in Settings → Projects. */
export function summarizeHostProgress(
  row: MapQueueHostProgressData,
  activeHost: string | null | undefined,
  activeKind: MapQueueProgressData['activeKind'],
): HostProgressSummary {
  const online = row.online !== false;
  const paused = Boolean(row.paused);
  const percent = row.total > 0 ? Math.min(100, Math.floor((100 * row.mapped) / row.total)) : null;
  const isActive = !paused && Boolean(activeKind && activeHost && activeHost === row.host);
  const countsLabel = row.total > 0 ? `${row.mapped} / ${row.total} · ${percent}%` : '0 / 0';
  const color = hostColor(row.host);

  const pending: string[] = [];
  const activeQueued = Math.max(0, row.due - row.stopped);
  if (activeQueued > 0) pending.push(`${activeQueued} queued`);
  if (row.unmapped > 0) pending.push(`${row.unmapped} unmapped`);
  if (row.stopped > 0) pending.push(`${row.stopped} stopped`);

  if (isActive) {
    return {
      host: row.host,
      color,
      percent,
      countsLabel,
      detail: activeKind === 'map' || activeKind === 'turn_headers' ? 'Weaving map now…' : 'Weaving context now…',
      tone: 'accent',
      isActive: true,
      online,
      paused,
    };
  }
  if (paused) {
    const detail = online
      ? (pending.length > 0 ? `Weaving paused · ${pending.join(' · ')}` : 'Weaving paused for this device')
      : (row.total === 0
        ? 'Offline · legacy source (0 sessions)'
        : pending.length > 0
          ? `Offline · weaving paused · ${pending.join(' · ')}`
          : 'Offline · weaving paused');
    return {
      host: row.host,
      color,
      percent,
      countsLabel,
      detail,
      tone: 'muted',
      isActive: false,
      online,
      paused: true,
    };
  }
  if (!online) {
    if (row.total === 0) {
      return {
        host: row.host,
        color,
        percent: null,
        countsLabel,
        detail: 'Offline · legacy source (0 sessions)',
        tone: 'muted',
        isActive: false,
        online: false,
        paused: false,
      };
    }
    return {
      host: row.host,
      color,
      percent,
      countsLabel,
      detail: pending.length === 0 ? 'Offline · all woven' : `Offline · ${pending.join(' · ')}`,
      tone: row.stopped > 0 ? 'warning' : 'muted',
      isActive: false,
      online: false,
      paused: false,
    };
  }
  if (row.total === 0) {
    return {
      host: row.host,
      color,
      percent: null,
      countsLabel,
      detail: 'Connected · no sessions with turns yet',
      tone: 'muted',
      isActive: false,
      online: true,
      paused: false,
    };
  }
  if (pending.length === 0) {
    return {
      host: row.host,
      color,
      percent,
      countsLabel,
      detail: 'All woven',
      tone: 'success',
      isActive: false,
      online: true,
      paused: false,
    };
  }
  return {
    host: row.host,
    color,
    percent,
    countsLabel,
    detail: pending.join(' · '),
    tone: row.stopped > 0 ? 'warning' : 'muted',
    isActive: false,
    online: true,
    paused: false,
  };
}

export type MapQueueSummary = {
  badge: { label: string; tone: SettingsTone };
  percent: number | null;
  /** Compact right-aligned counter line, e.g. "128 / 160" */
  countsLabel: string;
  /** Single high-level status line explaining current weaving state */
  statusLine: string;
  statusTone: SettingsTone;
  /** Current weaving mode (`auto`, `on_demand`, `paused`). */
  weavingMode: WeavingMode;
  /** True when the scheduler is temporarily cooling down after rate-limit/overload/auth error. */
  isCoolingDown: boolean;
  /** Optional warning text (only when an error occurred) */
  warning?: string;
  shouldPoll: boolean;
};

const MAP_QUEUE_POLL_MS = 5_000;
const MAP_QUEUE_STALE_MS = 4_000;
const MAX_BACKFILL_LIMIT = 500;

const WEAVING_MODE_OPTIONS: ReadonlyArray<{ id: WeavingMode; label: string; hint: string }> = [
  { id: 'auto', label: 'Auto', hint: 'Continuously weaves sessions into memory, project boards, and Session Maps in the background.' },
  { id: 'on_demand', label: 'On-demand', hint: 'Zero idle background token spend — weaves a Session Map only when you open it or click Weave now.' },
  { id: 'paused', label: 'Paused', hint: 'Pauses all context weaving and background model calls until you resume.' },
];

const MAP_LANGUAGE_OPTIONS: ReadonlyArray<{ id: MapLanguage; label: string; hint: string }> = [
  { id: 'auto', label: 'Auto', hint: 'Matches the language you write in each session. Click Re-weave on any map to refresh it.' },
  { id: 'zh', label: '中文', hint: 'Writes new Session Maps, topic tags, and turn headers in Simplified Chinese (click Re-weave on existing maps to refresh).' },
  { id: 'en', label: 'English', hint: 'Writes new Session Maps, topic tags, and turn headers in English (click Re-weave on existing maps to refresh).' },
];

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Extracts a concise human-readable cause from scheduler's `pauseReason`. */
export function formatPauseCause(reason: string | null | undefined): string | null {
  if (!reason) return null;
  const trimmed = reason.trim();
  if (!trimmed) return null;
  if (/限流|429|rate_limit/i.test(trimmed)) return 'Rate limited (429)';
  if (/过载|529|overloaded/i.test(trimmed)) return 'Model overloaded (529)';
  if (/鉴权|auth|token/i.test(trimmed)) return 'Auth expired';
  return trimmed.replace(/[，,]\s*\d{4}-\d{2}-\d{2}T[\d:]+Z\s*恢复$/, '').trim() || null;
}

function buildCountsLabel(counts: MapQueueData): string {
  const p = counts.progress;
  if (p && p.total > 0) {
    return counts.stopped > 0 ? `${p.mapped} / ${p.total} · ${counts.stopped} stopped` : `${p.mapped} / ${p.total}`;
  }
  const parts: string[] = [];
  if (counts.due > 0) parts.push(`${counts.due} queued`);
  if (counts.unmapped > 0) parts.push(`${counts.unmapped} unmapped`);
  if (counts.stopped > 0) parts.push(`${counts.stopped} stopped`);
  if (parts.length === 0) return 'No sessions yet';
  return parts.join(' · ');
}

/**
 * Turns a `base.map-queue` response into a high-level weaving progress summary (percentage, compact counters,
 * plain-language status using "Weaving context / memory", weaving mode, and polling flag) for Settings → Projects.
 */
export function summarizeMapQueue(counts: MapQueueData, now = new Date()): MapQueueSummary {
  const allCaughtUp = counts.due === 0 && counts.stopped === 0 && counts.unmapped === 0;
  const countsLabel = buildCountsLabel(counts);
  const p = counts.progress;

  if (!p) {
    const badge: MapQueueSummary['badge'] = allCaughtUp
      ? { label: 'Memory woven', tone: 'success' }
      : counts.stopped > 0
        ? { label: `${counts.stopped} stopped`, tone: 'warning' }
        : { label: `${counts.due} queued`, tone: 'accent' };
    return {
      badge,
      percent: null,
      countsLabel,
      statusLine: allCaughtUp ? 'All sessions woven into memory & maps.' : 'Weaving context automatically in the background.',
      statusTone: allCaughtUp ? 'success' : counts.due > 0 ? 'accent' : 'muted',
      weavingMode: 'auto',
      isCoolingDown: false,
      shouldPoll: counts.due > 0,
    };
  }

  const mode: WeavingMode = p.weavingMode ?? 'auto';
  const percent = p.total > 0 ? Math.min(100, Math.floor((100 * p.mapped) / p.total)) : null;
  const runnableDue = p.dueLive + p.dueBackfill;
  const warning = !p.pausedUntil && p.lastError ? p.lastError : undefined;

  if (!p.enabled) {
    return {
      badge: counts.due > 0 ? { label: percent !== null ? `${percent}% woven` : 'Model off', tone: 'warning' } : { label: 'Model off', tone: 'muted' },
      percent,
      countsLabel,
      statusLine: 'Enable an analysis provider in Models to start weaving context.',
      statusTone: 'warning',
      weavingMode: mode,
      isCoolingDown: false,
      warning,
      shouldPoll: false,
    };
  }

  if (mode === 'paused') {
    return {
      badge: { label: 'Paused', tone: 'muted' },
      percent,
      countsLabel,
      statusLine: 'Context weaving paused manually · No background model calls will run.',
      statusTone: 'muted',
      weavingMode: mode,
      isCoolingDown: false,
      warning,
      shouldPoll: false,
    };
  }

  if (p.pausedUntil) {
    const cause = formatPauseCause(p.pauseReason);
    return {
      badge: { label: 'Cooling down', tone: 'warning' },
      percent,
      countsLabel,
      statusLine: `Auto-paused until ${localTime(p.pausedUntil, now)}${cause ? ` (${cause})` : ''} — resumes automatically or click Resume now.`,
      statusTone: 'warning',
      weavingMode: mode,
      isCoolingDown: true,
      shouldPoll: true,
    };
  }

  const activeTarget = p.activeHost && (p.byHost?.length ?? 0) > 1
    ? [p.activeHost, p.activeLabel].filter(Boolean).join(' · ')
    : p.activeLabel;

  if (p.activeKind === 'map' || p.activeKind === 'turn_headers') {
    return {
      badge: { label: percent !== null ? `Weaving map · ${percent}%` : 'Weaving map', tone: 'accent' },
      percent,
      countsLabel,
      statusLine: activeTarget ? `Weaving session map (${activeTarget})…` : 'Weaving session map…',
      statusTone: 'accent',
      weavingMode: mode,
      isCoolingDown: false,
      warning,
      shouldPoll: true,
    };
  }

  if (p.activeKind !== null) {
    return {
      badge: { label: percent !== null ? `Weaving context · ${percent}%` : 'Weaving context', tone: 'accent' },
      percent,
      countsLabel,
      statusLine: activeTarget
        ? `Weaving context & memory (${activeTarget}) · Open any chat’s Map to prioritize it.`
        : 'Weaving context & memory · Open any chat’s Map to prioritize it.',
      statusTone: 'accent',
      weavingMode: mode,
      isCoolingDown: false,
      warning,
      shouldPoll: true,
    };
  }

  if (mode === 'on_demand') {
    if (allCaughtUp) {
      return {
        badge: { label: 'Memory woven', tone: 'success' },
        percent,
        countsLabel,
        statusLine: p.total > 0
          ? `All ${p.mapped} sessions woven · On-demand mode skips idle background calls.`
          : 'On-demand mode · Open any chat’s Map to weave it.',
        statusTone: 'success',
        weavingMode: mode,
        isCoolingDown: false,
        shouldPoll: false,
      };
    }
    return {
      badge: { label: percent !== null ? `On-demand · ${percent}%` : 'On-demand', tone: 'muted' },
      percent,
      countsLabel,
      statusLine: 'On-demand mode · Open any chat’s Map to weave it, or click Weave now below.',
      statusTone: 'muted',
      weavingMode: mode,
      isCoolingDown: false,
      warning,
      shouldPoll: false,
    };
  }

  if (allCaughtUp) {
    return {
      badge: { label: 'Memory woven', tone: 'success' },
      percent,
      countsLabel,
      statusLine: p.total > 0 ? `All ${p.mapped} sessions woven into memory & maps.` : 'No sessions with turns yet.',
      statusTone: 'success',
      weavingMode: mode,
      isCoolingDown: false,
      shouldPoll: false,
    };
  }

  const pausedHosts = (p.byHost ?? []).filter((h) => h.paused);
  const unpausedUnmapped = p.byHost
    ? p.byHost.reduce((sum, h) => sum + (h.paused ? 0 : h.unmapped), 0)
    : counts.unmapped;

  if (runnableDue === 0 && counts.stopped > 0) {
    return {
      badge: { label: `${counts.stopped} stopped`, tone: 'warning' },
      percent,
      countsLabel,
      statusLine: `${plural(counts.stopped, 'map', 'maps')} stopped after repeated failures. Click Retry below.`,
      statusTone: 'warning',
      weavingMode: mode,
      isCoolingDown: false,
      warning,
      shouldPoll: false,
    };
  }

  if (runnableDue === 0 && unpausedUnmapped === 0 && pausedHosts.length > 0) {
    return {
      badge: { label: percent !== null ? `${percent}% woven` : 'Device paused', tone: 'muted' },
      percent,
      countsLabel,
      statusLine: `Remaining sessions belong to ${plural(pausedHosts.length, 'paused device', 'paused devices')} · Resume a device below to weave them.`,
      statusTone: 'muted',
      weavingMode: mode,
      isCoolingDown: false,
      warning,
      shouldPoll: false,
    };
  }

  if (runnableDue === 0 && unpausedUnmapped > 0) {
    return {
      badge: { label: percent !== null ? `${percent}% woven` : `${unpausedUnmapped} unmapped`, tone: 'muted' },
      percent,
      countsLabel,
      statusLine: `${plural(unpausedUnmapped, 'session has', 'sessions have')} not been woven yet · Click Weave now below.`,
      statusTone: 'muted',
      weavingMode: mode,
      isCoolingDown: false,
      warning,
      shouldPoll: false,
    };
  }

  const aheadTotal = p.dueLive > 0
    ? p.aheadReviews + p.aheadCurates + p.aheadRealtimeDigests
    : p.aheadReviews + p.aheadCurates + p.aheadRealtimeDigests + p.aheadModules;
  const badge: MapQueueSummary['badge'] = counts.stopped > 0
    ? { label: `${counts.stopped} stopped`, tone: 'warning' }
    : { label: percent !== null ? `Weaving · ${percent}%` : `${counts.due} queued`, tone: 'accent' };
  const prioritize = 'Open any chat’s Map to prioritize it.';
  const statusLine = aheadTotal > 0
    ? `Weaving context (${plural(aheadTotal, 'earlier task', 'earlier tasks')} ahead) · ${prioritize}`
    : `Queued for context weaving · ${prioritize}`;

  return {
    badge,
    percent,
    countsLabel,
    statusLine,
    statusTone: 'accent',
    weavingMode: mode,
    isCoolingDown: false,
    warning,
    shouldPoll: true,
  };
}

export function isCurrentDeviceHost(
  host: string,
  currentHostLabel?: string | null,
  currentHostId?: string | null,
): boolean {
  const normalized = host.trim().toLowerCase();
  if (!normalized) return false;
  if (currentHostLabel && normalized === currentHostLabel.trim().toLowerCase()) return true;
  if (currentHostId && normalized === currentHostId.trim().toLowerCase()) return true;
  return false;
}

/** Context weaving & Session Map controls: Auto / On-demand / Paused modes, Resume now, Weave now, and Retry. */
export function SessionMapSettings({
  hostId,
  readOnly = false,
  currentHostLabel,
  currentHostId,
  remoteUrl,
}: {
  hostId: string;
  readOnly?: boolean;
  currentHostLabel?: string | null;
  currentHostId?: string | null;
  remoteUrl?: string;
}): ReactElement {
  const { colors, compact, font } = useSettingsLook();
  const readQueue = useRpc(baseMapQueue);
  const sessionMaps = useRpc(boardSessionMaps);
  const cache = useQueryClient();
  const key = queryKeys.base(hostId, 'map-queue', {});
  const queue = useQuery({
    queryKey: key,
    queryFn: () => readQueue({}),
    staleTime: MAP_QUEUE_STALE_MS,
    retry: false,
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data || !('value' in data)) return false;
      return summarizeMapQueue(data.value).shouldPoll ? MAP_QUEUE_POLL_MS : false;
    },
  });
  useSubscription(baseChanges, {}, (change) => {
    if (change === 'ready' || change.home || change.sessions.length > 0) void queue.refetch();
  });
  const [done, setDone] = useState('');
  const [showOfflineHosts, setShowOfflineHosts] = useState(false);
  const [confirmPurgeHost, setConfirmPurgeHost] = useState<string | null>(null);
  const syncCounts = ({ due, stopped, unmapped, weavingMode, mapLanguage }: { due: number; stopped: number; unmapped: number; weavingMode?: WeavingMode; mapLanguage?: MapLanguage }) => {
    cache.setQueryData(key, (prev: RpcOutput<typeof baseMapQueue> | undefined) => {
      const prevProgress = prev && 'value' in prev ? prev.value.progress : undefined;
      return {
        value: prevProgress
          ? {
              due,
              stopped,
              unmapped,
              progress: {
                ...prevProgress,
                dueBackfill: due,
                ...(weavingMode ? { weavingMode } : {}),
                ...(mapLanguage ? { mapLanguage } : {}),
              },
            }
          : { due, stopped, unmapped },
      };
    });
    void queue.refetch();
  };
  const backfill = useMutation({
    mutationFn: (limit: number) => sessionMaps({ action: 'backfill', limit }),
    onSuccess({ changed, ...rest }) {
      syncCounts(rest);
      setDone(changed > 0 ? `Queued ${plural(changed, 'remaining session', 'sessions')} for weaving.` : 'Started weaving queued sessions.');
    },
  });
  const retry = useMutation({
    mutationFn: () => sessionMaps({ action: 'retry' }),
    onSuccess({ changed, ...rest }) {
      syncCounts(rest);
      setDone(`${changed} stopped ${changed === 1 ? 'map gets' : 'maps get'} another round.`);
    },
  });
  const setMode = useMutation({
    mutationFn: (mode: WeavingMode) => sessionMaps({ action: 'set_mode', mode }),
    onSuccess({ changed: _changed, ...rest }) {
      syncCounts(rest);
      setDone('');
    },
  });
  const setLanguage = useMutation({
    mutationFn: (language: MapLanguage) => sessionMaps({ action: 'set_language', language }),
    onSuccess({ changed: _changed, ...rest }) {
      syncCounts(rest);
      setDone('');
    },
  });
  const resume = useMutation({
    mutationFn: () => sessionMaps({ action: 'resume' }),
    onSuccess({ changed: _changed, ...rest }) {
      syncCounts(rest);
      setDone('Resumed context weaving.');
    },
  });
  const setHostPaused = useMutation({
    mutationFn: ({ host, paused }: { host: string; paused: boolean }) =>
      sessionMaps({ action: 'set_host_paused', host, paused }),
    onSuccess({ changed: _changed, ...rest }, variables) {
      syncCounts(rest);
      setDone(variables.paused ? `Paused weaving for ${variables.host}.` : `Resumed weaving for ${variables.host}.`);
    },
  });
  const purgeOfflineHost = useMutation({
    mutationFn: (host: string) => sessionMaps({ action: 'purge_offline_host', host }),
    onSuccess({ changed: _changed, ...rest }, host) {
      setConfirmPurgeHost(null);
      syncCounts(rest);
      void cache.invalidateQueries({ queryKey: [BASE_QUERY_PREFIX, hostId] });
      setDone(`Removed local data for ${host}.`);
    },
  });

  const counts = queue.data && 'value' in queue.data ? queue.data.value : undefined;
  const summary = counts ? summarizeMapQueue(counts) : undefined;
  const dotColor = summary
    ? {
        muted: colors.foregroundMuted,
        accent: colors.accent,
        success: colors.statusSuccess,
        warning: colors.statusWarning,
        danger: colors.statusDanger,
      }[summary.statusTone]
    : colors.foregroundMuted;
  const trailing = summary ? <SettingsBadge dot tone={summary.badge.tone} label={summary.badge.label} /> : undefined;
  const busy = backfill.isPending || retry.isPending || setMode.isPending || setLanguage.isPending || resume.isPending || setHostPaused.isPending || purgeOfflineHost.isPending;
  const errorText = queue.isError
    ? queue.error.message
    : backfill.isError
      ? backfill.error.message
      : retry.isError
        ? retry.error.message
        : setMode.isError
          ? setMode.error.message
          : setLanguage.isError
            ? setLanguage.error.message
            : resume.isError
              ? resume.error.message
              : setHostPaused.isError
                ? setHostPaused.error.message
                : purgeOfflineHost.isError
                  ? purgeOfflineHost.error.message
                  : undefined;
  const activeMode = summary?.weavingMode ?? 'auto';
  const activeModeMeta = WEAVING_MODE_OPTIONS.find(m => m.id === activeMode) ?? WEAVING_MODE_OPTIONS[0];
  const activeLanguage: MapLanguage = counts?.progress?.mapLanguage ?? 'auto';
  const activeLanguageMeta = MAP_LANGUAGE_OPTIONS.find(l => l.id === activeLanguage) ?? MAP_LANGUAGE_OPTIONS[0];
  const rawByHost = counts?.progress?.byHost;
  const unpausedUnmapped = rawByHost
    ? rawByHost.reduce((sum, h) => sum + (h.paused ? 0 : h.unmapped), 0)
    : (counts?.unmapped ?? 0);
  const unpausedDue = rawByHost
    ? rawByHost.reduce((sum, h) => sum + (h.paused ? 0 : Math.max(0, h.due - h.stopped)), 0)
    : (counts?.due ?? 0);
  const canWeaveNow = counts !== undefined && (unpausedUnmapped > 0 || (activeMode === 'on_demand' && unpausedDue > 0));
  const pendingWeaveCount = Math.max(1, unpausedUnmapped || unpausedDue);
  const hostBreakdown = (rawByHost ?? []).map((row) =>
    summarizeHostProgress(row, counts?.progress?.activeHost, counts?.progress?.activeKind ?? null),
  );
  const { online: onlineHosts, offline: offlineHosts } = partitionHostProgress(hostBreakdown);
  const hostToneColor = (tone: SettingsTone) => ({
    muted: colors.foregroundMuted,
    accent: colors.accent,
    success: colors.statusSuccess,
    warning: colors.statusWarning,
    danger: colors.statusDanger,
  }[tone]);

  const deviceCountSummary = offlineHosts.length > 0
    ? `${onlineHosts.length} connected · ${offlineHosts.length} offline`
    : `${onlineHosts.length} connected`;

  return <SettingsSection title="Context weaving & maps" trailing={trailing}>
    {queue.data && 'reason' in queue.data ? (
      <SettingsRow label="Progress" hint={queue.data.reason} error={errorText} />
    ) : (
      <View style={{
        paddingHorizontal: 16,
        paddingVertical: compact ? 11 : 14,
        borderBottomWidth: 1,
        borderColor: colors.border,
        gap: 8,
      }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <Text style={{ ...font(), fontWeight: compact ? '400' : '500', color: colors.foreground }}>Memory &amp; map coverage</Text>
          {summary && <Text style={{ ...font(-1), color: colors.foregroundMuted, fontVariant: ['tabular-nums'] }}>{summary.countsLabel}</Text>}
        </View>
        {summary && summary.percent !== null && (
          <View
            accessibilityRole="progressbar"
            accessibilityLabel="Context weaving progress"
            accessibilityValue={{ min: 0, max: 100, now: summary.percent }}
            style={{ width: '100%', height: 6, borderRadius: 3, overflow: 'hidden', backgroundColor: colors.surface2 }}
          >
            <View style={{
              width: `${summary.percent}%`,
              height: 6,
              borderRadius: 3,
              backgroundColor: summary.percent === 100 ? colors.statusSuccess : summary.isCoolingDown ? colors.statusWarning : colors.accent,
            }} />
          </View>
        )}
        {summary && <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 7 }}>
          <View style={{ width: 6, height: 6, borderRadius: 3, marginTop: 6, flexShrink: 0, backgroundColor: dotColor }} />
          <Text style={{ flexShrink: 1, ...font(-1), color: colors.foregroundMuted }}>{done !== '' ? done : summary.statusLine}</Text>
        </View>}
        {(errorText || summary?.warning) && (
          <Text style={{ ...font(-1), color: colors.statusWarning }}>{errorText ?? summary?.warning}</Text>
        )}
      </View>
    )}

    {hostBreakdown.length > 0 && (
      <View style={{
        paddingHorizontal: 16,
        paddingVertical: compact ? 11 : 14,
        borderBottomWidth: 1,
        borderColor: colors.border,
        gap: 10,
      }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <Text style={{ ...font(-1), fontWeight: '500', color: colors.foregroundMuted }}>By device</Text>
          <Text style={{ ...font(-2), color: colors.foregroundMuted, fontVariant: ['tabular-nums'] }}>
            {deviceCountSummary}
          </Text>
        </View>

        {onlineHosts.length === 0 ? (
          <Text style={{ ...font(-2), color: colors.foregroundMuted }}>No devices currently connected.</Text>
        ) : (
          <View style={{ gap: 10 }}>
            {onlineHosts.map((item) => {
              const isCurrent = isCurrentDeviceHost(item.host, currentHostLabel, currentHostId);
              const canToggleHost = !readOnly || isCurrent;
              const togglingThis = setHostPaused.isPending && setHostPaused.variables?.host === item.host;
              return (
                <View key={item.host} style={{ gap: 4, minWidth: 0 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, flex: 1, minWidth: 0 }}>
                      <View style={{ width: 7, height: 7, borderRadius: 3.5, backgroundColor: item.paused ? colors.foregroundMuted : item.color, flexShrink: 0 }} />
                      <Text numberOfLines={1} style={{ ...font(-1), fontWeight: '500', color: colors.foreground, flexShrink: 1 }}>
                        {item.host}
                      </Text>
                      {isCurrent && <SettingsBadge tone="accent" label="This device" />}
                      {item.paused && <SettingsBadge tone="muted" label="Paused" />}
                    </View>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                      <Text style={{ ...font(-2), color: colors.foregroundMuted, fontVariant: ['tabular-nums'] }}>
                        {item.countsLabel}
                      </Text>
                      {canToggleHost && (
                        <SettingsButton
                          size="compact"
                          variant={item.paused ? 'accent' : 'default'}
                          label={togglingThis ? (item.paused ? 'Resuming…' : 'Pausing…') : item.paused ? 'Resume' : 'Pause'}
                          accessibilityLabel={`${item.paused ? 'Resume' : 'Pause'} weaving for ${item.host}`}
                          disabled={busy}
                          onPress={() => setHostPaused.mutate({ host: item.host, paused: !item.paused })}
                        />
                      )}
                    </View>
                  </View>
                  {item.percent !== null && (
                    <View
                      accessibilityRole="progressbar"
                      accessibilityLabel={`${item.host} session weaving progress`}
                      accessibilityValue={{ min: 0, max: 100, now: item.percent }}
                      style={{ width: '100%', height: 4, borderRadius: 2, overflow: 'hidden', backgroundColor: colors.surface2 }}
                    >
                      <View style={{
                        width: `${item.percent}%`,
                        height: 4,
                        borderRadius: 2,
                        backgroundColor: item.paused
                          ? colors.foregroundMuted
                          : item.percent === 100
                            ? colors.statusSuccess
                            : item.tone === 'warning'
                              ? colors.statusWarning
                              : item.color,
                      }} />
                    </View>
                  )}
                  <Text style={{ ...font(-2), color: hostToneColor(item.tone) }}>{item.detail}</Text>
                </View>
              );
            })}
          </View>
        )}

        {offlineHosts.length > 0 && (
          <View style={{ borderTopWidth: 1, borderColor: colors.border, paddingTop: 10, gap: 10 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <Text style={{ ...font(-2), fontWeight: '500', color: colors.foregroundMuted }}>
                {`Offline & legacy (${offlineHosts.length})`}
              </Text>
              <SettingsButton
                size="compact"
                label={showOfflineHosts ? 'Hide' : 'Show'}
                accessibilityLabel={showOfflineHosts ? 'Hide offline and legacy devices' : 'Show offline and legacy devices'}
                expanded={showOfflineHosts}
                onPress={() => {
                  setShowOfflineHosts((prev) => !prev);
                  setConfirmPurgeHost(null);
                }}
              />
            </View>

            {showOfflineHosts && (
              <View style={{ gap: 10 }}>
                <Text style={{ ...font(-2), color: colors.foregroundMuted }}>
                  {readOnly
                    ? 'Disconnected historical devices stored on the Host Mode center.'
                    : 'Disconnected historical devices. Removing one clears its local sessions, turns, digests, and maps while keeping projects intact.'}
                </Text>
                {offlineHosts.map((item) => {
                  const confirming = !readOnly && confirmPurgeHost === item.host;
                  const purgingThis = purgeOfflineHost.isPending && purgeOfflineHost.variables === item.host;
                  return (
                    <View key={item.host} style={{ gap: 5, minWidth: 0 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, flex: 1, minWidth: 0 }}>
                          <View style={{ width: 7, height: 7, borderRadius: 3.5, backgroundColor: colors.foregroundMuted, opacity: 0.65, flexShrink: 0 }} />
                          <Text numberOfLines={1} style={{ ...font(-1), fontWeight: '500', color: colors.foregroundMuted, flexShrink: 1 }}>
                            {item.host}
                          </Text>
                          <SettingsBadge tone="muted" label="Offline" />
                        </View>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                          <Text style={{ ...font(-2), color: colors.foregroundMuted, fontVariant: ['tabular-nums'] }}>
                            {item.countsLabel}
                          </Text>
                          {!readOnly && !confirming && (
                            <SettingsButton
                              size="compact"
                              variant="danger"
                              label="Remove"
                              accessibilityLabel={`Remove offline data for ${item.host}`}
                              disabled={busy}
                              onPress={() => setConfirmPurgeHost(item.host)}
                            />
                          )}
                        </View>
                      </View>
                      {item.percent !== null && (
                        <View
                          accessibilityRole="progressbar"
                          accessibilityLabel={`${item.host} session weaving progress`}
                          accessibilityValue={{ min: 0, max: 100, now: item.percent }}
                          style={{ width: '100%', height: 4, borderRadius: 2, overflow: 'hidden', backgroundColor: colors.surface2 }}
                        >
                          <View style={{
                            width: `${item.percent}%`,
                            height: 4,
                            borderRadius: 2,
                            backgroundColor: colors.foregroundMuted,
                            opacity: 0.5,
                          }} />
                        </View>
                      )}
                      <Text style={{ ...font(-2), color: hostToneColor(item.tone) }}>{item.detail}</Text>
                      {confirming && (
                        <View style={{
                          marginTop: 2,
                          padding: 10,
                          borderRadius: 8,
                          borderWidth: 1,
                          borderColor: colors.statusDanger,
                          backgroundColor: colors.surface0,
                          gap: 8,
                        }}>
                          <Text style={{ ...font(-2), color: colors.foreground }}>
                            {`Delete all local sessions, turns, digests, and maps for "${item.host}"? Projects stay intact.`}
                          </Text>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <SettingsButton
                              size="compact"
                              variant="danger"
                              label={purgingThis ? 'Removing…' : 'Delete data'}
                              accessibilityLabel={`Confirm deleting local data for ${item.host}`}
                              disabled={busy}
                              onPress={() => purgeOfflineHost.mutate(item.host)}
                            />
                            <SettingsButton
                              size="compact"
                              label="Cancel"
                              disabled={busy}
                              onPress={() => setConfirmPurgeHost(null)}
                            />
                          </View>
                        </View>
                      )}
                    </View>
                  );
                })}
              </View>
            )}
          </View>
        )}
      </View>
    )}

    {readOnly ? (
      <SettingsRow
        label="Managed on Host Mode center"
        hint={remoteUrl
          ? `Global weaving mode, Map language, Areas, offline cleanup, and analysis models are configured on ${remoteUrl}. You can still pause or resume this device above.`
          : 'Global weaving mode, Map language, Areas, offline cleanup, and analysis models are configured on your Host Mode center. You can still pause or resume this device above.'}
      />
    ) : <>
      {counts?.progress && (
        <SettingsSegments
          label="Weaving mode"
          hint={activeModeMeta.hint}
          options={WEAVING_MODE_OPTIONS}
          value={activeMode}
          disabled={busy}
          onChange={(mode) => setMode.mutate(mode)}
        />
      )}

      {counts?.progress && (
        <SettingsSegments
          label="Map language"
          hint={activeLanguageMeta.hint}
          options={MAP_LANGUAGE_OPTIONS}
          value={activeLanguage}
          disabled={busy}
          onChange={(language) => setLanguage.mutate(language)}
        />
      )}

      {summary?.isCoolingDown && (
        <SettingsRow
          label="Provider cooldown active"
          hint="Skip the wait window and attempt weaving immediately."
        >
          <SettingsButton
            label={resume.isPending ? 'Resuming…' : 'Resume now'}
            variant="accent"
            disabled={busy}
            onPress={() => resume.mutate()}
          />
        </SettingsRow>
      )}

      {activeMode === 'paused' && counts?.progress?.enabled && (
        <SettingsRow
          label="Weaving is paused"
          hint="Resume automatic weaving or switch to On-demand above."
        >
          <SettingsButton
            label={resume.isPending ? 'Resuming…' : 'Resume weaving'}
            variant="accent"
            disabled={busy}
            onPress={() => resume.mutate()}
          />
        </SettingsRow>
      )}

      {canWeaveNow && activeMode !== 'paused' && (
        <SettingsAction
          label={unpausedUnmapped === 1 ? 'Weave remaining session' : unpausedUnmapped > 1 ? `Weave ${unpausedUnmapped} unmapped sessions` : `Weave ${unpausedDue} queued session${unpausedDue === 1 ? '' : 's'}`}
          actionLabel={backfill.isPending ? 'Weaving…' : 'Weave now'}
          disabled={busy}
          hint="Weaves pending sessions from unpaused devices into Session Maps now without waiting for background backfill."
          onPress={() => backfill.mutate(Math.min(pendingWeaveCount, MAX_BACKFILL_LIMIT))}
        />
      )}

      {counts !== undefined && counts.stopped > 0 && (
        <SettingsAction label="Retry stopped maps" actionLabel={retry.isPending ? 'Retrying…' : 'Retry'} disabled={busy}
          hint="Maps that repeatedly fail pause until the session's next digest. Retry gives every stopped map another round now."
          onPress={() => retry.mutate()} />
      )}
    </>}
  </SettingsSection>;
}
