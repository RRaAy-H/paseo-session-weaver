import { useRpc, useSubscription } from '@getpaseo/plugin/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactElement } from 'react';
import { TextInput, View } from 'react-native';

import { baseAreas, baseAreasWrite, baseChanges, baseMapQueue } from '../../shared/base.ts';
import { boardSessionMaps } from '../../shared/board-writes.ts';
import { SettingsAction, SettingsBadge, SettingsButton, SettingsField, SettingsRow, SettingsSection, useSettingsLook } from '../settings-look.tsx';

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

/** Maps for the sessions that came before maps did, another round for maps that stopped failing, and the queue now. */
export function SessionMapSettings({ hostId }: { hostId: string }): ReactElement {
  const readQueue = useRpc(baseMapQueue);
  const sessionMaps = useRpc(boardSessionMaps);
  const cache = useQueryClient();
  const key = ['task-manager-map-queue', hostId];
  const queue = useQuery({ queryKey: key, queryFn: () => readQueue({}), staleTime: Infinity, retry: false });
  // As on the base's screens: the queue moves whenever a session does, the map writer's own work included.
  useSubscription(baseChanges, {}, (change) => {
    if (change === 'ready' || change.sessions.length > 0) void queue.refetch();
  });
  const [done, setDone] = useState('');
  const run = useMutation({
    mutationFn: (action: 'backfill' | 'retry') => sessionMaps(action === 'backfill' ? { action, limit: BACKFILL_LIMIT } : { action }),
    onSuccess({ changed, ...counts }, action) {
      cache.setQueryData(key, { value: counts });
      setDone(action === 'backfill' ? `Queued ${changed} ${changed === 1 ? 'session' : 'sessions'}.` : `${changed} stopped ${changed === 1 ? 'map gets' : 'maps get'} another round.`);
    },
  });
  const counts = queue.data && 'value' in queue.data ? queue.data.value : undefined;
  const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;
  const allCaughtUp = counts !== undefined && counts.due === 0 && counts.stopped === 0 && counts.unmapped === 0;
  const trailing = counts
    ? allCaughtUp
      ? <SettingsBadge dot tone="success" label="All mapped" />
      : counts.stopped > 0
        ? <SettingsBadge dot tone="warning" label={`${counts.stopped} stopped`} />
        : <SettingsBadge dot tone="accent" label={`${counts.due} queued`} />
    : undefined;
  return <SettingsSection title="Session maps" trailing={trailing}>
    <SettingsRow label="Map queue"
      hint={done !== '' ? done : queue.data && 'reason' in queue.data ? queue.data.reason : 'Updated live as the map writer processes sessions.'}
      error={queue.isError ? queue.error.message : run.isError ? run.error.message : undefined}>
      {counts && <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        <SettingsBadge dot tone={counts.due > 0 ? 'accent' : 'muted'} label={`${counts.due} waiting`} />
        <SettingsBadge dot tone={counts.unmapped > 0 ? 'muted' : 'success'} label={`${counts.unmapped} unmapped`} />
        {counts.stopped > 0 && <SettingsBadge dot tone="warning" label={`${counts.stopped} stopped`} />}
      </View>}
    </SettingsRow>
    <SettingsAction label="Summarise existing sessions" actionLabel={run.isPending && run.variables === 'backfill' ? 'Queueing…' : `Queue ${BACKFILL_LIMIT}`}
      disabled={run.isPending || counts?.unmapped === 0}
      hint={`${counts ? plural(counts.unmapped, 'session has', 'sessions have') + ' turns and no map. ' : ''}Queues the next ${BACKFILL_LIMIT}, Focus projects first. Runs in the background on the digest model (at least one call per session).`}
      onPress={() => run.mutate('backfill')} />
    <SettingsAction label="Retry stopped maps" actionLabel={run.isPending && run.variables === 'retry' ? 'Retrying…' : 'Retry'} disabled={run.isPending || counts?.stopped === 0}
      hint="Maps that repeatedly fail pause until the session's next digest. Retry gives every stopped map another round now."
      onPress={() => run.mutate('retry')} />
  </SettingsSection>;
}
