import type { RpcOutput } from '@getpaseo/plugin';
import { Pressable, Text, View } from 'react-native';
import type { boardOverview } from '../shared/board.ts';
import { Action, openAddress, row, useBoard, Words } from './board-ui.tsx';

type Running = Extract<RpcOutput<typeof boardOverview>, { value: unknown }>['value']['overview']['running'];

function duration(ms: number): string {
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return '< 1 min';
  if (minutes < 60) return minutes + ' min';
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + ' hr' + (minutes % 60 ? ' ' + minutes % 60 + ' min' : '');
  return Math.floor(hours / 24) + ' d' + (hours % 24 ? ' ' + hours % 24 + ' hr' : '');
}

export function RunningActivity({ sessions, elapsed }: { sessions: Running; elapsed: number }) {
  const { openScreen, theme: { colors } } = useBoard();
  const byHost = new Map<string, Running>();
  let maximumAge = 0;
  let known = 0;
  for (const session of sessions) {
    const group = byHost.get(session.machine);
    if (group) group.push(session);
    else byHost.set(session.machine, [session]);
    if (session.age_ms !== null) {
      maximumAge = Math.max(maximumAge, session.age_ms + elapsed);
      known++;
    }
  }
  return <>
    <Words tone="title">Running sessions · {sessions.length}</Words>
    {!sessions.length && <Words tone="muted">No sessions are running.</Words>}
    {known > 1 && <Words tone="muted">Time since each session’s latest recorded turn began</Words>}
    {[...byHost].map(([host, group]) => <View key={host} style={{ gap: 6 }}>
      <Words tone="heading">{host} · {group.length}</Words>
      <View style={{ overflow: 'hidden', borderWidth: 1, borderRadius: 9, borderColor: colors.border, backgroundColor: colors.surface1 }}>
        {group.sort((a, b) => (b.age_ms ?? -1) - (a.age_ms ?? -1)).map((session, index) => {
          const age = session.age_ms === null ? null : session.age_ms + elapsed;
          const title = session.title || session.address;
          return <View key={session.address} style={{ gap: 7, padding: 12, borderTopWidth: index ? 1 : 0, borderColor: colors.border }}>
            <View style={{ ...row, justifyContent: 'space-between' }}>
              <Pressable accessibilityRole="button" accessibilityLabel={'Open session ' + title}
                style={{ flexShrink: 1, paddingVertical: 4 }} onPress={() => openAddress(openScreen, session.address)}>
                <Text style={{ color: colors.accent, fontSize: 15, fontWeight: '600' }}>{title}</Text>
              </Pressable>
              <Words tone="muted">{age === null ? 'Start unknown' : duration(age) + ' since turn start'}</Words>
            </View>
            {known > 1 && age !== null && maximumAge > 0 && <View style={{ height: 5, backgroundColor: colors.surface2, borderRadius: 3 }}>
              <View style={{ height: 5, borderRadius: 3, width: `${100 * age / maximumAge}%`, backgroundColor: colors.accent }} />
            </View>}
            <Words tone="muted">{session.projects.join(', ') || 'No linked project'}</Words>
            {session.user && <Words>{session.user}</Words>}
            {session.turn !== null && <Action label={'View turn ' + session.turn}
              onPress={() => openAddress(openScreen, session.address + '#' + session.turn)} />}
          </View>;
        })}
      </View>
    </View>)}
  </>;
}
