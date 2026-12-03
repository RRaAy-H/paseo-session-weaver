import type { RpcOutput } from '@getpaseo/plugin';
import { useRpc, useSubscription } from '@getpaseo/plugin/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactElement } from 'react';
import { Text, TextInput, View } from 'react-native';

import { localTime } from '../../../src/shared/board-time.ts';
import { baseAreas, baseAreasWrite, baseChanges, baseMapQueue } from '../../shared/base.ts';
import { boardSessionMaps } from '../../shared/board-writes.ts';
import { SettingsAction, SettingsBadge, SettingsButton, SettingsField, SettingsRow, SettingsSection, type SettingsTone, useSettingsLook } from '../settings-look.tsx';

// The base's part of the settings screen: the user's areas, and the maps of the sessions that came before maps did.
// Drawn in the settings screen's own look, beside its other sections.

// How many existing sessions one press queues: enough to cover the active projects, few enough to watch what it costs.
const BACKFILL_LIMIT = 50;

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
  progressLabel: string | null;
  lastMappedLabel: string | null;
  statusLine: string;
  statusTone: SettingsTone;
  tip?: string;
  warning?: string;
  shouldPoll: boolean;
};

const MAP_QUEUE_POLL_MS = 5_000;

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function formatAhead(items: Array<[number, string, string]>): string {
  const parts = items.filter(([n]) => n > 0).map(([n, one, many]) => plural(n, one, many));
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0]!;
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
  return `${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}`;
}

function activeTaskLabel(kind: MapQueueProgressData['activeKind'], label: string | null): string | null {
  if (!kind) return null;
  const trimmed = label?.trim() ?? '';
  const target = trimmed ? ` “${trimmed.length > 36 ? trimmed.slice(0, 35) + '…' : trimmed}”` : '';
  switch (kind) {
    case 'map': return `Mapping${target} now…`;
    case 'digest': return `Digesting${target} now…`;
    case 'module': return `Updating project modules${target} now…`;
    case 'curate': return 'Curating recent digests now…';
    case 'review': return `Reviewing project${target} now…`;
    case 'turn_headers': return `Summarising turns${target} now…`;
    case 'restage': return 'Reviewing project stages now…';
  }
}

/**
 * Turns a `base.map-queue` response into the progress bar percentage, live worker status sentence,
 * queue-order explanation, and polling decision shown in Settings → Projects.
 */
export function summarizeMapQueue(counts: MapQueueData, now = new Date()): MapQueueSummary {
  const allCaughtUp = counts.due === 0 && counts.stopped === 0 && counts.unmapped === 0;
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
      progressLabel: null,
      lastMappedLabel: null,
      statusLine: allCaughtUp ? 'All sessions mapped.' : 'Updated live as the map writer processes sessions.',
      statusTone: allCaughtUp ? 'success' : counts.due > 0 ? 'accent' : 'muted',
      shouldPoll: counts.due > 0,
    };
  }

  const percent = p.total > 0 ? Math.min(100, Math.floor((100 * p.mapped) / p.total)) : null;
  const progressLabel = percent !== null ? `${p.mapped} / ${p.total} sessions mapped (${percent}%)` : null;
  const lastMappedLabel = p.lastMappedAt ? `Last map ${localTime(p.lastMappedAt, now)}` : null;
  const runnableDue = p.dueLive + p.dueBackfill;
  const warning = !p.pausedUntil && p.lastError ? p.lastError : undefined;

  if (!p.enabled) {
    return {
      badge: counts.due > 0 ? { label: `${counts.due} waiting`, tone: 'warning' } : { label: 'Writer off', tone: 'muted' },
      percent,
      progressLabel,
      lastMappedLabel,
      statusLine: 'Background writer is off — enable an analysis model in Models to generate maps.',
      statusTone: 'warning',
      warning,
      shouldPoll: false,
    };
  }

  if (p.pausedUntil) {
    return {
      badge: { label: 'Paused', tone: 'warning' },
      percent,
      progressLabel,
      lastMappedLabel,
      statusLine: p.pauseReason ? `Paused: ${p.pauseReason}` : `Paused until ${localTime(p.pausedUntil, now)}.`,
      statusTone: 'warning',
      tip: p.dueBackfill > 0 ? 'Mapping resumes automatically once the pause window ends.' : undefined,
      shouldPoll: true,
    };
  }

  if (p.activeKind === 'map') {
    return {
      badge: { label: percent !== null ? `Mapping · ${percent}%` : 'Mapping', tone: 'accent' },
      percent,
      progressLabel,
      lastMappedLabel,
      statusLine: activeTaskLabel('map', p.activeLabel)!,
      statusTone: 'accent',
      tip: p.dueBackfill > 0 ? 'Opening any session’s Map moves it to the front of the queue immediately.' : undefined,
      warning,
      shouldPoll: true,
    };
  }

  if (allCaughtUp) {
    const active = activeTaskLabel(p.activeKind, p.activeLabel);
    return {
      badge: { label: 'All mapped', tone: 'success' },
      percent,
      progressLabel,
      lastMappedLabel,
      statusLine: active ?? (p.total > 0 ? `All ${p.mapped} sessions mapped.` : 'No sessions with turns yet.'),
      statusTone: active ? 'accent' : 'success',
      warning,
      shouldPoll: active !== null,
    };
  }

  if (runnableDue === 0 && counts.stopped > 0) {
    return {
      badge: { label: `${counts.stopped} stopped`, tone: 'warning' },
      percent,
      progressLabel,
      lastMappedLabel,
      statusLine: `${plural(counts.stopped, 'map', 'maps')} stopped after repeated failures. Click Retry below to run again.`,
      statusTone: 'warning',
      warning,
      shouldPoll: false,
    };
  }

  if (counts.due === 0 && counts.unmapped > 0) {
    const active = activeTaskLabel(p.activeKind, p.activeLabel);
    return {
      badge: { label: `${counts.unmapped} unmapped`, tone: 'muted' },
      percent,
      progressLabel,
      lastMappedLabel,
      statusLine: active ?? `${plural(counts.unmapped, 'older session has', 'older sessions have')} not been queued yet.`,
      statusTone: active ? 'accent' : 'muted',
      warning,
      shouldPoll: active !== null,
    };
  }

  const active = activeTaskLabel(p.activeKind, p.activeLabel);
  const badge: MapQueueSummary['badge'] = counts.stopped > 0
    ? { label: `${counts.stopped} stopped`, tone: 'warning' }
    : percent !== null
      ? { label: `${percent}% · ${counts.due} queued`, tone: 'accent' }
      : { label: `${counts.due} queued`, tone: 'accent' };

  if (p.dueLive > 0) {
    const ahead = formatAhead([
      [p.aheadReviews, 'project review', 'project reviews'],
      [p.aheadCurates, 'digest curate', 'digest curates'],
      [p.aheadRealtimeDigests, 'live digest', 'live digests'],
    ]);
    const statusLine = active
      ? `${active}${ahead ? ` ${ahead} ahead of ${plural(p.dueLive, 'live map', 'live maps')}.` : ''}`
      : ahead
        ? `Waiting behind ${ahead} before ${plural(p.dueLive, 'live map', 'live maps')}.`
        : `${plural(p.dueLive, 'live map', 'live maps')} next in queue (worker ticks every 30s).`;
    return {
      badge,
      percent,
      progressLabel,
      lastMappedLabel,
      statusLine,
      statusTone: 'accent',
      tip: p.dueBackfill > 0 ? 'Opening any session’s Map moves it to the front of the queue immediately.' : undefined,
      warning,
      shouldPoll: true,
    };
  }

  const ahead = formatAhead([
    [p.aheadReviews, 'project review', 'project reviews'],
    [p.aheadCurates, 'digest curate', 'digest curates'],
    [p.aheadRealtimeDigests, 'live digest', 'live digests'],
    [p.aheadModules, 'project update', 'project updates'],
    [p.aheadBackfillDigests, 'history digest', 'history digests'],
  ]);
  const historyMaps = plural(p.dueBackfill, 'queued history map', 'queued history maps');
  const statusLine = active && ahead
    ? `${active} Ahead of ${historyMaps}: ${ahead}.`
    : active
      ? `${active} ${historyMaps} queued next.`
      : ahead
        ? `Not stuck — ahead of ${historyMaps}: ${ahead} (1 task every 30s).`
        : `${historyMaps} next in queue (worker ticks every 30s).`;

  return {
    badge,
    percent,
    progressLabel,
    lastMappedLabel,
    statusLine,
    statusTone: 'accent',
    tip: 'Opening any session’s Map moves it to the front of the queue immediately.',
    warning,
    shouldPoll: true,
  };
}

/** Maps for the sessions that came before maps did, another round for maps that stopped failing, and the queue now. */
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
  const run = useMutation({
    mutationFn: (action: 'backfill' | 'retry') => sessionMaps(action === 'backfill' ? { action, limit: BACKFILL_LIMIT } : { action }),
    onSuccess({ changed, ...counts }, action) {
      cache.setQueryData(key, (prev: RpcOutput<typeof baseMapQueue> | undefined) => {
        const prevProgress = prev && 'value' in prev ? prev.value.progress : undefined;
        return { value: prevProgress ? { ...counts, progress: prevProgress } : counts };
      });
      void queue.refetch();
      setDone(action === 'backfill' ? `Queued ${changed} ${changed === 1 ? 'session' : 'sessions'}.` : `${changed} stopped ${changed === 1 ? 'map gets' : 'maps get'} another round.`);
    },
  });
  const counts = queue.data && 'value' in queue.data ? queue.data.value : undefined;
  const summary = counts ? summarizeMapQueue(counts) : undefined;
  const progress = counts?.progress;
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

  return <SettingsSection title="Session maps" trailing={trailing}>
    <SettingsRow label="Map queue"
      hint={done !== '' ? done : queue.data && 'reason' in queue.data ? queue.data.reason : 'Updated live as the background worker processes sessions.'}
      error={queue.isError ? queue.error.message : run.isError ? run.error.message : undefined}>
      {counts && <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {progress && progress.total > 0 && (
          <SettingsBadge dot tone={progress.mapped > 0 ? 'success' : 'muted'} label={`${progress.mapped} mapped`} />
        )}
        {progress ? <>
          {progress.dueLive > 0 && <SettingsBadge dot tone="accent" label={`${progress.dueLive} live`} />}
          {progress.dueBackfill > 0 && <SettingsBadge dot tone="accent" label={`${progress.dueBackfill} history`} />}
          {counts.due > 0 && progress.dueLive === 0 && progress.dueBackfill === 0 && counts.stopped === 0 && (
            <SettingsBadge dot tone="accent" label={`${counts.due} waiting`} />
          )}
        </> : (
          <SettingsBadge dot tone={counts.due > 0 ? 'accent' : 'muted'} label={`${counts.due} waiting`} />
        )}
        <SettingsBadge dot tone={counts.unmapped > 0 ? 'muted' : 'success'} label={`${counts.unmapped} unmapped`} />
        {counts.stopped > 0 && <SettingsBadge dot tone="warning" label={`${counts.stopped} stopped`} />}
      </View>}
    </SettingsRow>
    {summary && progress && <View style={{
      paddingHorizontal: 16,
      paddingVertical: compact ? 10 : 12,
      borderBottomWidth: 1,
      borderColor: colors.border,
      gap: 8,
    }}>
      {summary.progressLabel && summary.percent !== null && <View style={{ gap: 6 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
          <Text style={{ ...font(-1), fontWeight: '500', color: colors.foreground, fontVariant: ['tabular-nums'] }}>{summary.progressLabel}</Text>
          {summary.lastMappedLabel && <Text style={{ ...font(-2), color: colors.foregroundMuted, fontVariant: ['tabular-nums'] }}>{summary.lastMappedLabel}</Text>}
        </View>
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
      </View>}
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
        <View style={{ width: 7, height: 7, borderRadius: 4, marginTop: 6, flexShrink: 0, backgroundColor: dotColor }} />
        <View style={{ flexShrink: 1, gap: 2 }}>
          <Text style={{ ...font(-1), color: colors.foreground }}>{summary.statusLine}</Text>
          {summary.tip && <Text style={{ ...font(-2), color: colors.foregroundMuted }}>{summary.tip}</Text>}
          {summary.warning && <Text style={{ ...font(-2), color: colors.statusWarning }}>{summary.warning}</Text>}
        </View>
      </View>
    </View>}
    <SettingsAction label="Summarise existing sessions" actionLabel={run.isPending && run.variables === 'backfill' ? 'Queueing…' : `Queue ${BACKFILL_LIMIT}`}
      disabled={run.isPending || counts?.unmapped === 0}
      hint={`${counts ? plural(counts.unmapped, 'session has', 'sessions have') + ' turns and no map. ' : ''}Queues the next ${BACKFILL_LIMIT}, Focus projects first. Runs in the background on the digest model (at least one call per session).`}
      onPress={() => run.mutate('backfill')} />
    <SettingsAction label="Retry stopped maps" actionLabel={run.isPending && run.variables === 'retry' ? 'Retrying…' : 'Retry'} disabled={run.isPending || counts?.stopped === 0}
      hint="Maps that repeatedly fail pause until the session's next digest. Retry gives every stopped map another round now."
      onPress={() => run.mutate('retry')} />
  </SettingsSection>;
}
