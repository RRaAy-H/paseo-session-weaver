import { useRpc } from '@getpaseo/plugin/client';
import { SettingsAction, SettingsRow, SettingsSection } from '@getpaseo/plugin/client/ui';
import { useMutation, useQuery } from '@tanstack/react-query';
import { boardOverview } from '../shared/board.ts';
import { boardSync } from '../shared/board-writes.ts';
import { localTime } from '../../src/shared/board-time.ts';

export function SourceSettings({ hostId }: { hostId: string }) {
  const read = useRpc(boardOverview);
  const sync = useRpc(boardSync);
  const status = useQuery({ queryKey: ['task-board', hostId, 'overview', {}], queryFn: () => read({}), refetchInterval: 10_000 });
  const refresh = useMutation({ mutationFn: async () => {
    const result = await sync({});
    if ('message' in result) throw new Error(result.message);
  }, onSuccess: () => { void status.refetch(); }, retry: false });
  const data = status.data && 'value' in status.data ? status.data.value : undefined;
  const states: Record<string, string> = { ok: 'Online', offline: 'Offline', never_reported: 'Awaiting first sync', daemon_down: 'Daemon offline' };
  return <SettingsSection title="Source status">
    {data ? <>
      {data.machines.map(s => <SettingsRow key={s.id} label={s.machine} hint={s.id + ' · ' + (states[s.state] ?? s.state) +
        ' · ' + (s.last_sync ? 'Last sync ' + localTime(s.last_sync) : 'Never synced')} />)}
      {!data.machines.length && <SettingsRow label="No collection sources yet" hint="Choose a host below to start collecting sessions." />}
      <SettingsAction label="Digest coverage" hint={data.overview.undigested + ' waiting · ' + data.overview.refusals + ' refused' +
        (data.excluded ? ' · ' + data.excluded + ' hosts excluded' : '') + (data.contentGaps ? ' · ' + data.contentGaps + ' timeline gaps' : '') + (data.incomplete ? ' · ' + data.incomplete + ' observations pending' : '')}
        actionLabel={refresh.isPending ? 'Requesting…' : 'Sync now'} disabled={refresh.isPending} onPress={() => refresh.mutate()} />
      {refresh.isSuccess && <SettingsRow label="Sync requested" />}
      {refresh.isError && <SettingsRow label="Sync failed" error={refresh.error.message} />}
    </> : status.isPending ? <SettingsRow label="Loading sources…" /> :
      <SettingsAction label="Source status unavailable" hint={status.error?.message ?? (status.data && 'reason' in status.data ? status.data.reason : undefined)}
        actionLabel="Retry" onPress={() => void status.refetch()} />}
  </SettingsSection>;
}
