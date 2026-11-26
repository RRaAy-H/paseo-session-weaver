import { Icon } from '@getpaseo/plugin/client/ui';
import { useDeferredValue, useState } from 'react';
import { FlatList, Pressable, ScrollView, SectionList, Text, TextInput, View } from 'react-native';

import { STAGES, type Stage } from '../../src/shared/vocab.ts';
import { boardProjects, boardSearch, type BoardProjectCard } from '../shared/board.ts';
import { ProjectForm } from './board-controls.tsx';
import { Action, BoardTime, Card, openAddress, Read, row, useBoard, useBoardQuery, Words } from './board-ui.tsx';
import { stageLabels } from './labels.ts';
import { cardSignal, lanes, needsInput, projectLane, type Focus, type Lane } from './project-board-model.ts';
import { useStewardDocked } from './steward.tsx';
import { ProjectInspector } from './project-inspector.tsx';

function ProjectTile({ project: p, lane, selected, select }: {
  project: BoardProjectCard; lane: Lane; selected: boolean; select(): void;
}) {
  const { theme: { colors } } = useBoard();
  const caption = { color: colors.foregroundMuted, fontSize: 12 };
  const signal = cardSignal(p, lane.id);
  const progress = p.milestones_progress;
  const milestones = progress.done + progress.doing + progress.todo;
  const running = p.active_sessions.filter(s => s.effective_status === 'working').length;
  return <Pressable accessibilityRole="button" accessibilityLabel={'Inspect ' + p.title} accessibilityState={{ selected }}
    onPress={select} style={({ pressed }) => ({ padding: 13, gap: 9, borderRadius: 10, borderWidth: 1,
      backgroundColor: pressed ? colors.surface2 : colors.surface1, borderColor: selected ? colors.accent : colors.border })}>
    <View style={{ ...row, justifyContent: 'space-between' }}>
      <Text style={caption}>{stageLabels[p.stage]}</Text>
      {p.priority && <Text style={{ ...caption, color: p.priority === 'P0' ? colors.statusDanger : colors.foregroundMuted,
        backgroundColor: colors.surface2, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4, fontWeight: '600' }}>{p.priority}</Text>}
    </View>
    <Text numberOfLines={2} style={{ color: colors.foreground, fontSize: 16, fontWeight: '600', lineHeight: 21 }}>{p.title}</Text>
    {signal ? <View style={{ gap: 3, paddingLeft: 9, borderLeftWidth: 2, borderColor: colors[lane.tone] }}>
      <Text style={{ ...caption, fontWeight: '600' }}>{signal.label}</Text>
      <Text numberOfLines={3} style={{ color: colors.foreground, fontSize: 14, lineHeight: 19 }}>{signal.text}</Text>
    </View> : p.summary ? <Text numberOfLines={2} style={{ ...caption, lineHeight: 18, fontSize: 13 }}>{p.summary}</Text> : null}
    {milestones > 0 && <View style={{ gap: 5 }}>
      <Text style={caption}>Milestones · {progress.done}/{milestones}</Text>
      <View style={{ height: 3, borderRadius: 3, backgroundColor: colors.surface2 }}>
        <View style={{ height: 3, borderRadius: 3, width: `${100 * progress.done / milestones}%`, backgroundColor: colors.accent }} />
      </View>
    </View>}
    {(p.open_todos.length > 0 || running > 0) && <View style={{ ...row, gap: 12 }}>
      {p.open_todos.length > 0 && <Text style={caption}>{p.open_todos.length} open {p.open_todos.length === 1 ? 'task' : 'tasks'}</Text>}
      {running > 0 && <Text style={{ ...caption, color: colors.statusSuccess }}>{running} running {running === 1 ? 'session' : 'sessions'}</Text>}
    </View>}
  </Pressable>;
}

function LaneTitle({ lane, count }: { lane: Lane; count: number }) {
  const { theme: { colors } } = useBoard();
  return <View style={{ ...row, paddingHorizontal: 4, minHeight: 36, gap: 8 }}>
    <Icon name={lane.icon} size={16} color={colors[lane.tone]} />
    <Text style={{ color: colors.foreground, fontWeight: '600', fontSize: 14 }}>{lane.title}</Text>
    <Text style={{ color: colors.foregroundMuted, fontSize: 12, fontVariant: ['tabular-nums'] }}>{count}</Text>
  </View>;
}

export function ProjectList() {
  const { theme: { colors }, layout, openScreen, openSettings } = useBoard();
  const [width, setWidth] = useState(0);
  const [query, setQuery] = useState('');
  const [stage, setStage] = useState<Stage | 'all'>('all');
  const [focus, setFocus] = useState<Focus>('All projects');
  const [showFilters, toggleFilters] = useState(false);
  const [records, showRecords] = useState(false);
  const [creating, setCreating] = useState(false);
  const [selectedId, select] = useState<string>();
  const term = useDeferredValue(query.trim());
  const projects = useBoardQuery(boardProjects, {});
  const hits = useBoardQuery(boardSearch, { query: term }, records && !!term);
  const cards = projects.data && 'value' in projects.data ? projects.data.value : [];
  const selected = cards.find(p => p.id === selectedId);
  const compact = layout.compact || width < 820;
  const docked = useStewardDocked();
  const inspectorOnly = !!selected && (docked || width < 1180);
  const activeFilters = Number(stage !== 'all') + Number(focus !== 'All projects');
  const reset = () => { setQuery(''); setStage('all'); setFocus('All projects'); showRecords(false); };
  const keyword = term.toLowerCase();
  const sections = lanes.map(lane => ({ lane, key: lane.id, data: [] as BoardProjectCard[] }));
  for (const p of cards) {
    if (stage !== 'all' && p.stage !== stage) continue;
    if ((focus === 'Blocked' && !p.open_blockers.length) || (focus === 'Needs input' && !needsInput(p))) continue;
    if (keyword && ![p.title, p.summary, p.current_milestone?.title, ...p.open_blockers.map(b => b.text),
      ...p.pending_questions.map(q => q.prompt), ...p.open_todos.map(t => t.title)].some(s => s?.toLowerCase().includes(keyword))) continue;
    const lane = projectLane(p);
    sections.find(s => s.lane.id === lane)!.data.push(p);
  }
  const tile = (p: BoardProjectCard, lane: Lane) => <ProjectTile project={p} lane={lane} selected={p.id === selectedId} select={() => select(p.id)} />;
  const inset = compact ? 12 : 18;
  return <View onLayout={e => setWidth(e.nativeEvent.layout.width)} style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
    {creating ? <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: inset, gap: 14, width: '100%', maxWidth: 680 }}>
      <View style={{ ...row, justifyContent: 'space-between' }}><Words tone="title">New project</Words><Action label="Cancel" onPress={() => setCreating(false)} /></View>
      <ProjectForm close={() => setCreating(false)} />
    </ScrollView> : <>
      {!inspectorOnly && <View style={{ paddingHorizontal: inset, paddingVertical: 10, gap: 10, backgroundColor: colors.surface1, borderBottomWidth: 1, borderColor: colors.border }}>
        <View style={{ ...row, gap: 8 }}>
          {!compact && <View style={{ ...row, gap: 9, flexGrow: 1 }}><Words tone="heading">Project board</Words>
            {projects.data && 'value' in projects.data && <Words tone="muted">{cards.length} projects</Words>}</View>}
          <View style={{ ...row, flexGrow: compact ? 1 : 0, flexBasis: compact ? 135 : 290, minWidth: 135, paddingHorizontal: 10, backgroundColor: colors.surface0, borderRadius: 7,
            borderWidth: 1, borderColor: colors.border }}>
            <Icon name="Search" size={15} color={colors.foregroundMuted} />
            <TextInput accessibilityLabel="Search projects" placeholder={compact ? "Search projects" : "Search projects and work"} value={query} placeholderTextColor={colors.foregroundMuted}
              onChangeText={value => { setQuery(value); showRecords(false); select(undefined); }}
              style={{ minWidth: 0, flex: 1, minHeight: 35, color: colors.foreground }} />
          </View>
          <Action label={activeFilters ? 'Filters · ' + activeFilters : 'Filters'} selected={showFilters} onPress={() => toggleFilters(!showFilters)} />
          <Action label="New project" onPress={() => setCreating(true)} />
        </View>
        {showFilters && <View style={{ gap: 6 }}>
          <View style={row}>{(['All projects', 'Needs input', 'Blocked'] as const).map(f => <Action key={f} label={f} selected={focus === f}
            onPress={() => { setFocus(f); select(undefined); }} />)}</View>
          <View style={row}>{(['all', ...STAGES] as const).map(s => <Action key={s} label={s === 'all' ? 'All stages' : stageLabels[s]} selected={stage === s}
            onPress={() => { setStage(s); select(undefined); }} />)}</View>
        </View>}
        {!!term && <Action label={records ? 'Back to project board' : 'Search project records and messages'} onPress={() => { showRecords(!records); select(undefined); }} />}
      </View>}
      {records && term ? <ScrollView contentContainerStyle={{ padding: inset, gap: 10 }}>
        <Read query={hits}>{matches => matches.length ? matches.map((hit, i) => <Card key={hit.ref + i}><Words>{hit.snippet}</Words>
          <BoardTime prefix={(hit.kind === 'digest' ? 'Inferred' : 'Recorded') + ' · '} at={hit.ts} />
          <Action label={hit.ref} onPress={() => openAddress(openScreen, hit.ref, hit.project_id)} /></Card>) : <Words>No matching records.</Words>}</Read>
      </ScrollView> : <View style={{ flex: 1, minHeight: 0, flexDirection: 'row' }}>
        <View style={{ display: inspectorOnly ? 'none' : 'flex', flex: 1, minWidth: 0, minHeight: 0, paddingHorizontal: inset, paddingTop: 8 }}>
          <Read query={projects}>{() => {
            if (!cards.length) return <Card><Words tone="heading">No projects yet</Words>
              <Words tone="muted">Create a project or connect a host to collect its sessions.</Words>
              <View style={row}><Action label="Create your first project" onPress={() => setCreating(true)} />
                <Action label="Collection settings" onPress={() => openSettings('collection')} /></View></Card>;
            if (!sections.some(s => s.data.length)) return <Card><Words>No matching projects</Words><Action label="Clear filters" onPress={reset} /></Card>;
            if (compact) return <SectionList sections={sections.filter(s => s.data.length)} keyExtractor={p => p.id}
              showsVerticalScrollIndicator={false} stickySectionHeadersEnabled={false} contentContainerStyle={{ gap: 8, paddingBottom: inset }}
              renderSectionHeader={({ section }) => <LaneTitle lane={section.lane} count={section.data.length} />}
              renderItem={({ item, section }) => tile(item, section.lane)} />;
            return <View style={{ flex: 1, flexDirection: 'row', gap: 12 }}>
              {sections.map(({ lane, data }) => <View key={lane.id} style={{ flex: 1, minWidth: 0 }}>
                <LaneTitle lane={lane} count={data.length} />
                <FlatList data={data} keyExtractor={p => p.id} extraData={selectedId} renderItem={({ item }) => tile(item, lane)}
                  contentContainerStyle={{ gap: 9, paddingTop: 4, paddingBottom: inset }}
                  ListEmptyComponent={<View style={{ padding: 12, borderColor: colors.border, borderWidth: 1, borderStyle: 'dashed', borderRadius: 8 }}>
                    <Words tone="muted">{lane.empty}</Words></View>} />
              </View>)}
            </View>;
          }}</Read>
        </View>
        {selected && <View style={{ width: inspectorOnly ? '100%' : 340, borderLeftWidth: inspectorOnly ? 0 : 1, borderColor: colors.border }}>
          <ProjectInspector key={selected.id} project={selected} close={() => select(undefined)} />
        </View>}
      </View>}
    </>}
  </View>;
}
