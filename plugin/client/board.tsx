import { useRpc, type PluginClientContext, type PluginSidebarItemProps } from '@getpaseo/plugin/client';
import { SidebarRow } from '@getpaseo/plugin/client/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, type ReactElement } from 'react';
import { Text, View } from 'react-native';

import { BoardFrame, type BoardTab } from './board-frame.tsx';
import { ProjectList } from './projects.tsx';
import { Inbox } from './inbox.tsx';
import { boardOverview } from '../shared/board.ts';
import { Action, Card, openAddress, Page, Read, useBoard, useBoardQuery, Words } from './board-ui.tsx';

// An explicit sidebar or command-center visit starts at the board even when
// its current host route already contains a project open inside the panel.
export function openBoard(openScreen: PluginClientContext['openScreen']) {
  openScreen({ screenId: 'board', params: { entry: String(Date.now()) } });
}

export function BoardSidebar({ openScreen, currentScreen, theme }: PluginSidebarItemProps): ReactElement {
  const overview = useBoardQuery(boardOverview, {});
  const count = overview.data && 'value' in overview.data ? overview.data.value.overview.pending.length : undefined;
  return <SidebarRow label="Task Manager" icon="ListTodo" active={!!currentScreen} onPress={() => openBoard(openScreen)}
    trailing={count ? <Text style={{ color: theme.colors.foregroundMuted }}>{count}</Text> : undefined} />;
}

function duration(ms: number | null): string {
  if (ms === null) return 'unknown duration';
  const minutes = Math.floor(Math.max(0, ms) / 60000);
  if (minutes < 1) return 'less than a minute';
  if (minutes < 60) return minutes + ' min';
  return minutes < 1440 ? Math.floor(minutes / 60) + ' hr' : Math.floor(minutes / 1440) + ' days';
}

export function BoardScreen({ stewardRequest, projectId, projectTitle }: { stewardRequest?: string; projectId?: string; projectTitle?: string }): ReactElement {
  const [tab, setTab] = useState<BoardTab>('Projects');
  const { host, openScreen } = useBoard();
  const overview = useBoardQuery(boardOverview, {});
  const read = useRpc(boardOverview);
  const [clock, setClock] = useState(Date.now);
  useEffect(() => {
    if (tab !== 'Inbox' && tab !== 'Activity') return;
    setClock(Date.now());
    const minute = setInterval(() => setClock(Date.now()), 60_000);
    return () => clearInterval(minute);
  }, [tab]);
  const elapsed = Math.max(0, clock - overview.dataUpdatedAt);
  // Only visiting the inbox consumes the panel cursor. Background refreshes and sidebar reads share a separate query.
  const since = useQuery({ queryKey: ['panel-visit', host.id], queryFn: () => read({ markRead: true }),
    enabled: tab === 'Inbox' && !!overview.data && 'value' in overview.data, staleTime: Infinity, gcTime: 0, refetchOnMount: 'always', retry: false });
  const snapshot = overview.data && 'value' in overview.data ? overview.data.value : undefined;
  return <BoardFrame stewardRequest={stewardRequest} projectId={projectId} projectTitle={projectTitle} tab={tab} change={setTab} counts={{ Inbox: snapshot?.overview.pending.length, Activity: snapshot?.overview.running.length }}>
    {tab === 'Projects' ? <ProjectList /> : tab === 'Inbox' ? <Read query={overview}>{data =>
      <Inbox data={data} since={since} elapsed={elapsed} />}</Read> : <Page><Read query={overview}>{({ overview: snapshot }) => {
      return <>
        <Words tone="title">Running · {snapshot.running.length}</Words>
        {!snapshot.running.length && <Words tone="muted">No sessions are running.</Words>}
        {[...new Set(snapshot.running.map(s => s.machine))].map(machine => <View key={machine} style={{ gap: 8 }}>
          <Words tone="heading">{machine}</Words>{snapshot.running.filter(s => s.machine === machine).map(s => <Card key={s.address}>
            <Words>{s.projects.join(', ') || 'No linked project'}</Words><Words tone="muted">Turn {s.turn ?? '—'} · Running for {duration(s.age_ms === null ? null : s.age_ms + elapsed)}</Words>
            {s.user && <Words>{s.user}</Words>}<Action label={s.address} onPress={() => openAddress(openScreen, s.address)} />
          </Card>)}</View>)}
      </>;
    }}</Read></Page>}
  </BoardFrame>;
}
