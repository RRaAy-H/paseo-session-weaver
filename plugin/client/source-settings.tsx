import { useRpc } from '@getpaseo/plugin/client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { boardOverview, boardSync } from '../shared/base.ts';
import { localTime } from '../../src/shared/board-time.ts';
import { queryKeys } from './center-state.ts';
import { SettingsAction, SettingsBadge, SettingsRow, SettingsSection, type SettingsTone } from './settings-look.tsx';

const SOURCE_POLL_MS = 10_000;

const STATES: Record<string, { label: string; tone: SettingsTone }> = {
  ok: { label: 'Online', tone: 'success' },
  offline: { label: 'Offline', tone: 'warning' },
  never_reported: { label: 'Awaiting first sync', tone: 'muted' },
  daemon_down: { label: 'Daemon offline', tone: 'danger' },
};

export function SourceSettings({ hostId }: { hostId: string }) {
  const read = useRpc(boardOverview);
  const sync = useRpc(boardSync);
  const status = useQuery({ queryKey: queryKeys.base(hostId, 'overview', {}), queryFn: () => read({}), refetchInterval: SOURCE_POLL_MS });
  const refresh = useMutation({ mutationFn: async () => {
    const result = await sync({});
    if ('message' in result) throw new Error(result.message);
  }, onSuccess: () => { void status.refetch(); }, retry: false });
  const data = status.data && 'value' in status.data ? status.data.value : undefined;
  const online = data ? data.machines.filter(s => s.state === 'ok').length : 0;
  const trailing = data && data.machines.length > 0
    ? <SettingsBadge dot tone={online === data.machines.length ? 'success' : 'warning'} label={`${online}/${data.machines.length} online`} />
    : undefined;
  const coverageParts = data ? [
    data.overview.undigested > 0 ? `${data.overview.undigested} waiting` : undefined,
    data.overview.refusals > 0 ? `${data.overview.refusals} refused` : undefined,
    data.excluded ? `${data.excluded} hosts excluded` : undefined,
    data.contentGaps ? `${data.contentGaps} timeline gaps` : undefined,
    data.incomplete ? `${data.incomplete} observations pending` : undefined,
  ].filter(Boolean) : [];
  const coverageHint = data
    ? (coverageParts.length > 0 ? coverageParts.join(' · ') : 'All collected turns are up to date.')
    : undefined;
  return <SettingsSection title="Sync status" trailing={trailing}>
    {data ? <>
      {data.machines.map(s => {
        const badge = STATES[s.state] ?? { label: s.state, tone: 'muted' as const };
        return <SettingsRow key={s.id} label={s.machine}
          hint={`${s.id} · ${s.last_sync ? 'Last sync ' + localTime(s.last_sync) : 'Never synced'}`}>
          <SettingsBadge dot tone={badge.tone} label={badge.label} />
        </SettingsRow>;
      })}
      {!data.machines.length && <SettingsRow label="No collection sources yet" hint="Select a collection host to begin." />}
      <SettingsAction label="Digest coverage" hint={coverageHint}
        actionLabel={refresh.isPending ? 'Requesting…' : 'Sync now'} disabled={refresh.isPending} onPress={() => refresh.mutate()} />
      {refresh.isSuccess && <SettingsRow label="Sync requested" hint="Hosts will report any new turns shortly." />}
      {refresh.isError && <SettingsRow label="Sync failed" error={refresh.error.message} />}
    </> : status.isPending ? <SettingsRow label="Loading sources…" /> :
      <SettingsAction label="Source status unavailable" hint={status.error?.message ?? (status.data && 'reason' in status.data ? status.data.reason : undefined)}
        actionLabel="Retry" onPress={() => void status.refetch()} />}
  </SettingsSection>;
}
