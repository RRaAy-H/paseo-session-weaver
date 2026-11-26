import { Icon } from '@getpaseo/plugin/client/ui';
import { useDeferredValue, useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';

import { STAGES, type Stage } from '../../src/shared/vocab.ts';
import { localTime } from '../../src/shared/board-time.ts';
import { boardProjects, boardSearch, type BoardProjectCard } from '../shared/board.ts';
import { ProjectEditor } from './board-controls.tsx';
import { Action, BoardTime, Card, openAddress, Read, row, useBoard, useBoardQuery, Words } from './board-ui.tsx';
import { stageLabels } from './labels.ts';

type Focus = 'All projects' | 'Blocked' | 'Needs input';
function matchesFocus(project: BoardProjectCard, focus: Focus) {
  if (focus === 'Blocked') return project.open_blockers.length > 0;
  if (focus === 'Needs input') return project.pending_questions.length > 0 || project.open_blockers.some(blocker => blocker.kind === 'user');
  return true;
}

function ProjectRow({ project }: { project: BoardProjectCard }) {
  const { layout, theme: { colors }, openScreen } = useBoard();
  const blockers = project.open_blockers.length;
  const next = project.current_milestone?.title ?? project.open_todos[0]?.title;
  const caption = { color: colors.foregroundMuted, fontSize: 12 };
  return <Pressable accessibilityRole="button" accessibilityLabel={'Open project ' + project.title}
    onPress={() => openScreen({ screenId: 'project', params: { id: project.id } })}
    style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: layout.compact ? 12 : 18,
      paddingVertical: 15, backgroundColor: pressed ? colors.surface2 : colors.surface1 })}>
    {!layout.compact && <View style={{ padding: 10, borderRadius: 10, backgroundColor: colors.surface2 }}>
      <Icon name="Folder" size={18} color={colors.foregroundMuted} />
    </View>}
    <View style={{ flex: 1, minWidth: 0, gap: 5 }}>
      <View style={row}><Text numberOfLines={2} style={{ flexShrink: 1, fontSize: 16, fontWeight: '600', color: colors.foreground }}>{project.title}</Text>
        {project.priority && <Text style={{ ...caption, fontWeight: '600' }}>{project.priority}</Text>}</View>
      {project.summary && <Text numberOfLines={2} style={{ ...caption, fontSize: 14, lineHeight: 20 }}>{project.summary}</Text>}
      {next && <Text numberOfLines={1} style={caption}>{project.current_milestone ? 'Milestone' : 'Next task'} · {next}</Text>}
      <View style={{ ...row, gap: 12 }}>
        <Text style={caption}>{stageLabels[project.stage]}</Text>
        <Text style={caption}>{project.open_todos.length} open {project.open_todos.length === 1 ? 'task' : 'tasks'}</Text>
        {blockers > 0 && <Text style={{ ...caption, color: colors.statusWarning }}>{blockers} {blockers === 1 ? 'blocker' : 'blockers'}</Text>}
        {matchesFocus(project, 'Needs input') && <Text style={caption}>Needs your input</Text>}
        <Text style={caption}>Updated {localTime(project.last_activity_at)}</Text>
      </View>
    </View>
    <Icon name="ChevronRight" color={colors.foregroundMuted} size={16} />
  </Pressable>;
}

export function ProjectList() {
  const { theme: { colors }, openScreen } = useBoard();
  const [query, setQuery] = useState('');
  const [stage, setStage] = useState<Stage | 'all'>('all');
  const [focus, setFocus] = useState<Focus>('All projects');
  const [showFilters, filter] = useState(false);
  const [searchRecords, search] = useState(false);
  const term = useDeferredValue(query.trim());
  const projects = useBoardQuery(boardProjects, {});
  const hits = useBoardQuery(boardSearch, { query: term }, searchRecords && !!term);
  const cards = projects.data && 'value' in projects.data ? projects.data.value : [];
  return <>
    <View style={{ ...row, justifyContent: 'space-between', alignItems: 'flex-start' }}>
      <Words tone="title">Projects</Words><ProjectEditor />
    </View>
    {cards.length > 0 && <View style={{ ...row, gap: 8 }}>
      {(['All projects', 'Blocked', 'Needs input'] as const).map(label => {
        const count = cards.filter(p => matchesFocus(p, label)).length;
        const selected = focus === label;
        return <Pressable key={label} accessibilityRole="button" accessibilityLabel={label + ' (' + count + ')'} accessibilityState={{ selected }} onPress={() => setFocus(label)}
          style={{ flexGrow: 1, flexBasis: 90, gap: 6, borderRadius: 10, padding: 12, backgroundColor: colors.surface1,
            borderWidth: 1, borderColor: selected ? colors.accent : colors.border }}>
          <Text style={{ fontSize: 12, fontWeight: '500', color: colors.foregroundMuted }}>{label}</Text>
          <Text style={{ fontSize: 22, fontWeight: '600', color: label === 'Blocked' && count ? colors.statusWarning : colors.foreground }}>{count}</Text>
        </Pressable>;
      })}
    </View>}
    <View style={row}>
      <View style={{ ...row, flexGrow: 1, flexBasis: 200, paddingHorizontal: 12, borderWidth: 1, borderColor: colors.border,
        borderRadius: 8, backgroundColor: colors.surface1 }}>
        <Icon name="Search" size={16} color={colors.foregroundMuted} />
        <TextInput accessibilityLabel="Search projects" placeholder="Search projects" placeholderTextColor={colors.foregroundMuted}
          value={query} onChangeText={value => { setQuery(value); search(false); }}
          style={{ flex: 1, minHeight: 40, minWidth: 0, color: colors.foreground }} />
      </View>
      <Action label={stage === 'all' ? 'Filter by stage' : stageLabels[stage]} selected={showFilters} onPress={() => filter(!showFilters)} />
    </View>
    {showFilters && <View style={row}>{(['all', ...STAGES] as const).map(s => <Action key={s} selected={s === stage}
      label={s === 'all' ? 'All stages' : stageLabels[s]} onPress={() => { setStage(s); filter(false); }} />)}</View>}
    <Read query={projects}>{cards => {
      const keyword = term.toLowerCase();
      const visible = cards.filter(p => matchesFocus(p, focus) && (stage === 'all' || stage === p.stage) &&
        [p.title, p.summary, p.current_milestone?.title].some(value => value?.toLowerCase().includes(keyword)));
      if (!cards.length) return <Card><Words tone="heading">No projects yet</Words><Words tone="muted">Create your first project with New project.</Words></Card>;
      if (!visible.length) return <Card><Words>No matching projects</Words>
        <Action label="Clear filters" onPress={() => { setQuery(''); setStage('all'); setFocus('All projects'); search(false); }} /></Card>;
      return <View style={{ borderRadius: 12, overflow: 'hidden', borderWidth: 1, borderColor: colors.border, gap: 1, backgroundColor: colors.border }}>
        {visible.map(p => <ProjectRow key={p.id} project={p} />)}
      </View>;
    }}</Read>
    {!!term && <Action label={searchRecords ? 'Hide matching records' : 'Search project records and messages'} selected={searchRecords} onPress={() => search(!searchRecords)} />}
    {!!term && searchRecords && <Read query={hits}>{matches => matches.length ? matches.map((hit, index) => <Card key={hit.ref + index}>
      <Words>{hit.snippet}</Words><BoardTime prefix={(hit.kind === 'digest' ? 'Inferred' : 'Recorded') + ' · '} at={hit.ts} />
      <Action label={hit.ref} onPress={() => openAddress(openScreen, hit.ref, hit.project_id)} />
    </Card>) : <Words tone="muted">No matching records.</Words>}</Read>}
  </>;
}
