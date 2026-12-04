import type { RpcOutput } from '@getpaseo/plugin';
import { useRpc, useSubscription } from '@getpaseo/plugin/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactElement } from 'react';
import { Text, TextInput, View } from 'react-native';

import { localTime } from '../../../src/shared/board-time.ts';
import { baseAreas, baseAreasWrite, baseChanges, baseMapQueue } from '../../shared/base.ts';
import { boardSessionMaps } from '../../shared/board-writes.ts';
import { SettingsAction, SettingsBadge, SettingsButton, SettingsField, SettingsRow, SettingsSection, type SettingsTone, useSettingsLook } from '../settings-look.tsx';

// The base's part of the settings screen: the user's areas and automatic Session Map progress.
// Drawn in the settings screen's own look, beside its other sections.

/** The areas Home switches between. The server keeps the list whole, so a rename writes it with the old name replaced. */
export function AreaSettings({ hostId }: { hostId: string }): ReactElement {
  const { colors, font } = useSettingsLook();
  const read = useRpc(baseAreas);
  const write = useRpc(baseAreasWrite);
  const cache = useQueryClient();
  const key = ['task-manager-areas', hostId];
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

export type MapQueueSummary = {
  badge: { label: string; tone: SettingsTone };
  percent: number | null;
  /** Compact right-aligned counter line, e.g. "128 / 160" */
  countsLabel: string;
  /** Single high-level status line explaining current worker state without internal pipeline jargon */
  statusLine: string;
  statusTone: SettingsTone;
  /** Optional warning text (only when an error occurred) */
  warning?: string;
  shouldPoll: boolean;
};

const MAP_QUEUE_POLL_MS = 5_000;

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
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
 * Turns a `base.map-queue` response into a high-level progress summary (percentage, compact counters,
 * one plain-language status line, and polling flag) for Settings → Projects.
 */
export function summarizeMapQueue(counts: MapQueueData, now = new Date()): MapQueueSummary {
  const allCaughtUp = counts.due === 0 && counts.stopped === 0 && counts.unmapped === 0;
  const countsLabel = buildCountsLabel(counts);
  const p = counts.progress;

  if (!p) {
    const badge: MapQueueSummary['badge'] = allCaughtUp
      ? { label: 'All mapped', tone: 'success' }
      : counts.stopped > 0
        ? { label: `${counts.stopped} stopped`, tone: 'warning' }
        : { label: `${counts.due} queued`, tone: 'accent' };
    return {
      badge,
      percent: null,
      countsLabel,
      statusLine: allCaughtUp ? 'All sessions mapped.' : 'Updated automatically in the background.',
      statusTone: allCaughtUp ? 'success' : counts.due > 0 ? 'accent' : 'muted',
      shouldPoll: counts.due > 0,
    };
  }

  const percent = p.total > 0 ? Math.min(100, Math.floor((100 * p.mapped) / p.total)) : null;
  const runnableDue = p.dueLive + p.dueBackfill;
  const warning = !p.pausedUntil && p.lastError ? p.lastError : undefined;

  if (!p.enabled) {
    return {
      badge: counts.due > 0 ? { label: percent !== null ? `${percent}% mapped` : 'Writer off', tone: 'warning' } : { label: 'Writer off', tone: 'muted' },
      percent,
      countsLabel,
      statusLine: 'Enable an analysis model in Models to generate maps.',
      statusTone: 'warning',
      warning,
      shouldPoll: false,
    };
  }

  if (p.pausedUntil) {
    return {
      badge: { label: 'Paused', tone: 'warning' },
      percent,
      countsLabel,
      statusLine: `Paused until ${localTime(p.pausedUntil, now)} — resumes automatically.`,
      statusTone: 'warning',
      shouldPoll: true,
    };
  }

  if (p.activeKind === 'map') {
    return {
      badge: { label: percent !== null ? `Mapping · ${percent}%` : 'Mapping', tone: 'accent' },
      percent,
      countsLabel,
      statusLine: 'Mapping sessions now…',
      statusTone: 'accent',
      warning,
      shouldPoll: true,
    };
  }

  if (allCaughtUp) {
    return {
      badge: { label: 'All mapped', tone: 'success' },
      percent,
      countsLabel,
      statusLine: p.total > 0 ? `All ${p.mapped} sessions mapped.` : 'No sessions with turns yet.',
      statusTone: 'success',
      shouldPoll: false,
    };
  }

  if (runnableDue === 0 && counts.stopped > 0) {
    return {
      badge: { label: `${counts.stopped} stopped`, tone: 'warning' },
      percent,
      countsLabel,
      statusLine: `${plural(counts.stopped, 'map', 'maps')} stopped after repeated failures. Click Retry below.`,
      statusTone: 'warning',
      warning,
      shouldPoll: false,
    };
  }

  if (counts.due === 0 && counts.unmapped > 0) {
    return {
      badge: { label: percent !== null ? `${percent}% mapped` : `${counts.unmapped} unmapped`, tone: 'muted' },
      percent,
      countsLabel,
      statusLine: `${plural(counts.unmapped, 'session has', 'sessions have')} not been queued for mapping yet · Click Generate now below.`,
      statusTone: 'muted',
      warning,
      shouldPoll: p.activeKind !== null,
    };
  }

  const aheadTotal = p.dueLive > 0
    ? p.aheadReviews + p.aheadCurates + p.aheadRealtimeDigests
    : p.aheadReviews + p.aheadCurates + p.aheadRealtimeDigests + p.aheadModules + p.aheadBackfillDigests;
  const badge: MapQueueSummary['badge'] = counts.stopped > 0
    ? { label: `${counts.stopped} stopped`, tone: 'warning' }
    : { label: percent !== null ? `${percent}% mapped` : `${counts.due} queued`, tone: 'accent' };
  const prioritize = 'Open any chat’s Map to prioritize it.';
  const statusLine = aheadTotal > 0
    ? `Processing ${plural(aheadTotal, 'earlier background task', 'earlier background tasks')} first · ${prioritize}`
    : p.activeKind !== null
      ? `Finishing another background task first · ${prioritize}`
      : `Queued in the background · ${prioritize}`;

  return {
    badge,
    percent,
    countsLabel,
    statusLine,
    statusTone: 'accent',
    warning,
    shouldPoll: true,
  };
}

/** Automatic Session Map progress, plus retry if any maps stopped after repeated failures. */
export function SessionMapSettings({ hostId }: { hostId: string }): ReactElement {
  const { colors, compact, font } = useSettingsLook();
  const readQueue = useRpc(baseMapQueue);
  const sessionMaps = useRpc(boardSessionMaps);
  const cache = useQueryClient();
  const key = ['task-manager-map-queue', hostId];
  const queue = useQuery({
    queryKey: key,
    queryFn: () => readQueue({}),
    staleTime: 4_000,
    retry: false,
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data || !('value' in data)) return false;
      return summarizeMapQueue(data.value).shouldPoll ? MAP_QUEUE_POLL_MS : false;
    },
  });
  // As on the base's screens: the queue moves whenever a session does, the map writer's own work included.
  useSubscription(baseChanges, {}, (change) => {
    if (change === 'ready' || change.sessions.length > 0) void queue.refetch();
  });
  const [done, setDone] = useState('');
  const syncCounts = ({ due, stopped, unmapped }: { due: number; stopped: number; unmapped: number }) => {
    cache.setQueryData(key, (prev: RpcOutput<typeof baseMapQueue> | undefined) => {
      const prevProgress = prev && 'value' in prev ? prev.value.progress : undefined;
      return { value: prevProgress ? { due, stopped, unmapped, progress: { ...prevProgress, dueBackfill: due } } : { due, stopped, unmapped } };
    });
    void queue.refetch();
  };
  const backfill = useMutation({
    mutationFn: (limit: number) => sessionMaps({ action: 'backfill', limit }),
    onSuccess({ changed, ...counts }) {
      syncCounts(counts);
      setDone(changed > 0 ? `Queued ${plural(changed, 'remaining map', 'unmapped maps')}.` : 'Nothing left to queue.');
    },
  });
  const retry = useMutation({
    mutationFn: () => sessionMaps({ action: 'retry' }),
    onSuccess({ changed, ...counts }) {
      syncCounts(counts);
      setDone(`${changed} stopped ${changed === 1 ? 'map gets' : 'maps get'} another round.`);
    },
  });
  const counts = queue.data && 'value' in queue.data ? queue.data.value : undefined;
  const summary = counts ? summarizeMapQueue(counts) : undefined;
  const allCaughtUp = counts !== undefined && counts.due === 0 && counts.stopped === 0 && counts.unmapped === 0;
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
  const errorText = queue.isError ? queue.error.message : backfill.isError ? backfill.error.message : retry.isError ? retry.error.message : undefined;

  return <SettingsSection title="Session maps" trailing={trailing}>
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
          <Text style={{ ...font(), fontWeight: compact ? '400' : '500', color: colors.foreground }}>Progress</Text>
          {summary && <Text style={{ ...font(-1), color: colors.foregroundMuted, fontVariant: ['tabular-nums'] }}>{summary.countsLabel}</Text>}
        </View>
        {summary && summary.percent !== null && (
          <View
            accessibilityRole="progressbar"
            accessibilityLabel="Session map progress"
            accessibilityValue={{ min: 0, max: 100, now: summary.percent }}
            style={{ width: '100%', height: 6, borderRadius: 3, overflow: 'hidden', backgroundColor: colors.surface2 }}
          >
            <View style={{
              width: `${summary.percent}%`,
              height: 6,
              borderRadius: 3,
              backgroundColor: summary.percent === 100 ? colors.statusSuccess : colors.accent,
            }} />
          </View>
        )}
        {summary && <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 7 }}>
          <View style={{ width: 6, height: 6, borderRadius: 3, marginTop: 6, flexShrink: 0, backgroundColor: dotColor }} />
          <Text style={{ flexShrink: 1, ...font(-1), color: colors.foregroundMuted }}>{done !== '' && !allCaughtUp ? done : summary.statusLine}</Text>
        </View>}
        {(errorText || summary?.warning) && (
          <Text style={{ ...font(-1), color: colors.statusWarning }}>{errorText ?? summary?.warning}</Text>
        )}
      </View>
    )}
    {counts !== undefined && counts.unmapped > 0 && (
      <SettingsAction
        label={counts.unmapped === 1 ? 'Generate remaining map' : `Generate ${counts.unmapped} unmapped maps`}
        actionLabel={backfill.isPending ? 'Queueing…' : 'Generate now'}
        disabled={backfill.isPending}
        hint="Queues sessions with turns that do not have a Session Map yet."
        onPress={() => backfill.mutate(Math.min(Math.max(1, counts.unmapped), 500))}
      />
    )}
    {counts !== undefined && counts.stopped > 0 && (
      <SettingsAction label="Retry stopped maps" actionLabel={retry.isPending ? 'Retrying…' : 'Retry'} disabled={retry.isPending}
        hint="Maps that repeatedly fail pause until the session's next digest. Retry gives every stopped map another round now."
        onPress={() => retry.mutate()} />
    )}
  </SettingsSection>;
}
