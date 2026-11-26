import { useRpc, type PluginSidebarItemProps } from '@getpaseo/plugin/client';
import { SidebarRow } from '@getpaseo/plugin/client/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, type ReactElement } from 'react';
import { Text, View } from 'react-native';

import { BoardFrame, type BoardTab } from './board-frame.tsx';
import { ProjectList } from './projects.tsx';
import { boardOverview, boardQuestions } from '../shared/board.ts';
import { boardSnooze, boardSync } from '../shared/board-writes.ts';
import { QuestionActions, WriteButton } from './board-controls.tsx';
import { Action, BoardTime, Card, openAddress, Page, Read, row, useBoard, useBoardQuery, Words } from './board-ui.tsx';

export function BoardSidebar({ openScreen, currentScreen, theme }: PluginSidebarItemProps): ReactElement {
  const overview = useBoardQuery(boardOverview, {});
  const count = overview.data && 'value' in overview.data ? overview.data.value.overview.pending.length : undefined;
  return <SidebarRow label="Task Manager" icon="ListTodo" active={!!currentScreen} onPress={() => openScreen({ screenId: 'board' })}
    trailing={count ? <Text style={{ color: theme.colors.foregroundMuted }}>{count}</Text> : undefined} />;
}

function duration(ms: number | null): string {
  if (ms === null) return 'unknown duration';
  const minutes = Math.floor(Math.max(0, ms) / 60000);
  if (minutes < 1) return 'less than a minute';
  if (minutes < 60) return minutes + ' min';
  return minutes < 1440 ? Math.floor(minutes / 60) + ' hr' : Math.floor(minutes / 1440) + ' days';
}

export function BoardScreen(): ReactElement {
  const [tab, setTab] = useState<BoardTab>('Projects');
  const { host, navigation, openScreen } = useBoard();
  const overview = useBoardQuery(boardOverview, {});
  const read = useRpc(boardOverview);
  const snooze = useRpc(boardSnooze);
  const sync = useRpc(boardSync);
  const questions = useBoardQuery(boardQuestions, {}, tab === 'Inbox');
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
  return <BoardFrame tab={tab} change={setTab} counts={{ Inbox: snapshot?.overview.pending.length, Activity: snapshot?.overview.running.length,
    Sources: snapshot?.overview.sources.length }}>
    {tab === 'Projects' ? <ProjectList /> : <Page><Read query={overview}>{({ overview: snapshot, targets, at, machines, usage }) => {
      if (tab === 'Inbox') return <>
        <Words tone="title">Inbox · {snapshot.pending.length}</Words>
        {!snapshot.pending.length && <Words tone="muted">Your inbox is clear.</Words>}
        {snapshot.pending.map((p) => {
          const target = targets[p.ref];
          const reminder = p.reminder_key;
          return <Card key={reminder ?? p.ref}><Words>{p.text}</Words><Words tone="muted">Waiting for {duration(p.since ? Date.parse(at) - Date.parse(p.since) + elapsed : null)}</Words>
            <View style={row}>{target?.project && <Action label="Open project" onPress={() => openAddress(openScreen, target.project!)} />}
              {target?.address && <Action label={target.address} onPress={() => openAddress(openScreen, target.address!)} />}
              {target?.agent && navigation && <Action label="Open in Paseo" onPress={() => navigation.openAgent(target.agent!)} />}</View>
            {reminder ? <View style={row}><WriteButton label="Remind me tomorrow" run={() => snooze({ key: reminder, hours: 24 })} />
              <WriteButton label="Mute reminder" confirm="Mute until the reminder changes?" run={() => snooze({ key: reminder, hours: null })} /></View>
              : <Read query={questions}>{pending => {
                const question = pending.find(q => q.id === p.ref);
                return question && <QuestionActions question={question} />;
              }}</Read>}
          </Card>;
        })}
        <Words tone="heading">Since your last visit</Words>
        <Read query={since}>{({ overview: visit }) => {
          const changes = new Map(visit.changes.map(c => [c.project_id, c]));
          // The live overview starts at the cursor acknowledged by this visit.
          if (snapshot.last_event_id > visit.last_event_id) for (const c of snapshot.changes) {
            const prior = changes.get(c.project_id);
            changes.set(c.project_id, prior ? {
              project_title: c.project_title, project_id: c.project_id, stages: prior.stages + c.stages, decisions: prior.decisions + c.decisions,
              completed_todos: prior.completed_todos + c.completed_todos, new_blockers: prior.new_blockers + c.new_blockers,
              cleared_blockers: prior.cleared_blockers + c.cleared_blockers,
            } : c);
          }
          return changes.size ? [...changes.values()].map(c => <Card key={c.project_id}>
          <Action label={c.project_title} onPress={() => openAddress(openScreen, c.project_id)} />
          <Words>Stage changes · {c.stages} · Decisions · {c.decisions} · Tasks completed · {c.completed_todos} · New blockers · {c.new_blockers} · Cleared · {c.cleared_blockers}</Words>
        </Card>) : <Words tone="muted">No new project changes.</Words>;
        }}</Read>
      </>;
      if (tab === 'Activity') return <>
        <Words tone="title">Running · {snapshot.running.length}</Words>
        {!snapshot.running.length && <Words tone="muted">No sessions are running.</Words>}
        {[...new Set(snapshot.running.map(s => s.machine))].map(machine => <View key={machine} style={{ gap: 8 }}>
          <Words tone="heading">{machine}</Words>{snapshot.running.filter(s => s.machine === machine).map(s => <Card key={s.address}>
            <Words>{s.projects.join(', ') || 'No linked project'}</Words><Words tone="muted">Turn {s.turn ?? '—'} · Running for {duration(s.age_ms === null ? null : s.age_ms + elapsed)}</Words>
            {s.user && <Words>{s.user}</Words>}<Action label={s.address} onPress={() => openAddress(openScreen, s.address)} />
          </Card>)}</View>)}
      </>;
      const states: Record<string, string> = { ok: 'Online', offline: 'Offline', never_reported: 'Awaiting first sync', daemon_down: 'Daemon offline' };
      return <><Words tone="title">Sources · {machines.length}</Words>
        {machines.map(s => <Card key={s.id}><Words tone="heading">{s.machine}</Words><Words>{states[s.state]} · {s.id}</Words>{s.last_sync && <BoardTime prefix="Last synced · " at={s.last_sync} />}</Card>)}
        <WriteButton label="Sync now" run={() => sync({})} saved="Sync requested" /><Words tone="heading">Digest coverage</Words><Words>Sessions awaiting a digest · {snapshot.undigested} · Refused windows · {snapshot.refusals}</Words>
        {usage && <><Words tone="heading">Tool detail storage</Words><Words>{(usage.used / 1048576).toFixed(2)} MiB / {(usage.limit / 1048576).toFixed(0)} MiB</Words>
          <BoardTime prefix="Oldest retained · " at={usage.oldest} empty="None" suffix={usage.blocked ? ' · Over limit after cleanup' : ''} /></>}
      </>;
    }}</Read></Page>}
  </BoardFrame>;
}
