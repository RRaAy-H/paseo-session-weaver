import { useRpc } from '@getpaseo/plugin/client';
import { boardOperate } from '../shared/board-writes.ts';
import { Icon } from '@getpaseo/plugin/client/ui';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { boardProject, type BoardProjectCard } from '../shared/board.ts';
import { QuestionActions, WriteButton } from './board-controls.tsx';
import { Action, BoardTime, Card, openAddress, Read, row, useBoard, useBoardQuery, Words } from './board-ui.tsx';
import { useOpenSteward } from './steward.tsx';
import { stageLabels } from './labels.ts';

export function ProjectInspector({ project, close }: { project: BoardProjectCard; close(): void }) {
  const { theme: { colors }, openScreen } = useBoard();
  const ask = useOpenSteward();
  const operate = useRpc(boardOperate);
  const detail = useBoardQuery(boardProject, { id: project.id });
  const loaded = detail.data && 'value' in detail.data ? detail.data.value : null;
  const open = () => openScreen({ screenId: 'project', params: { id: project.id } });
  const waiting = project.active_sessions.filter(s => s.effective_status === 'blocked');
  const running = project.active_sessions.filter(s => s.effective_status === 'working');
  return <View style={{ flex: 1, minHeight: 0, backgroundColor: colors.surface1 }}>
    <View style={{ ...row, justifyContent: 'space-between', paddingHorizontal: 16, minHeight: 49, borderBottomWidth: 1, borderColor: colors.border }}>
      <Words tone="heading">Project brief</Words>
      <Pressable accessibilityRole="button" accessibilityLabel="Close project brief" onPress={close} style={{ padding: 8 }}>
        <Icon name="X" size={17} color={colors.foregroundMuted} />
      </Pressable>
    </View>
    <ScrollView key={project.id} style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 14 }}>
      <View style={{ gap: 4 }}><Words tone="muted">{[project.priority, stageLabels[project.stage]].filter(Boolean).join('  ·  ')}</Words>
        <Words tone="title">{project.title}</Words>{project.summary && <Words>{project.summary}</Words>}
      </View>
      <View style={row}><Action primary label="Open project" onPress={open} /><Action label="Ask about this project" onPress={() => ask({ projectId: project.id, projectTitle: project.title })} /></View>
      {!!project.pending_questions.length && <><Words tone="heading">Decisions needed</Words>{project.pending_questions.map(q =>
        <Card key={q.id}><Words>{q.prompt}</Words>{q.context && <Words tone="muted">{q.context}</Words>}<QuestionActions question={q} project={loaded ?? undefined} /></Card>)}</>}
      {!!project.open_blockers.length && <><Words tone="heading">Open blockers</Words>{project.open_blockers.map(b => <View key={b.id}
        style={{ borderLeftWidth: 2, borderColor: colors.statusWarning, paddingLeft: 10, gap: 4 }}>
        <Words tone="muted">{{ user: 'Waiting for you', external: 'External dependency', technical: 'Technical blocker' }[b.kind] ?? b.kind}</Words>
        <Words>{b.text}</Words>
        <WriteButton label="Resolve blocker" run={() => operate({ op: 'clear_blocker', args: { project: project.id, id: b.id } })} /></View>)}</>}
      {[...waiting, ...running].map(s => <View key={s.short_id} style={{ gap: 3 }}>
        <Words tone="muted">{s.effective_status === 'blocked' ? 'Session needs input' : 'Running session'} · {s.machine}</Words>
        <Action label={s.title || s.short_id} onPress={() => openAddress(openScreen, 's:' + s.short_id)} /></View>)}
      {project.current_milestone && <><Words tone="heading">Current milestone</Words><Words>{project.current_milestone.title}</Words></>}
      {!!project.open_todos.length && <><Words tone="heading">Open tasks · {project.open_todos.length}</Words>
        {project.open_todos.slice(0, 4).map(t => <View key={t.id} style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start' }}>
          <Icon name={t.status === 'doing' ? 'CirclePlay' : 'Circle'} size={15} color={colors.foregroundMuted} />
          <Text style={{ flex: 1, color: colors.foreground, fontSize: 14 }}>{t.title}</Text></View>)}
        {project.open_todos.length > 4 && <Action label="See all tasks" onPress={open} />}</>}
      <Read query={detail}>{p => {
        const decision = p?.decisions[0];
        return decision && <Card><Words tone="heading">Latest decision</Words><Words>{decision.text}</Words><BoardTime at={decision.decided_at} /></Card>;
      }}</Read>
      {project.done_criteria && <><Words tone="heading">Success criteria</Words><Words>{project.done_criteria}</Words></>}
    </ScrollView>
  </View>;
}
