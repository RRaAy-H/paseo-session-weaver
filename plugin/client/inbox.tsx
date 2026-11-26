import type { RpcOutput } from '@getpaseo/plugin';
import { useRpc } from '@getpaseo/plugin/client';
import { Icon } from '@getpaseo/plugin/client/ui';
import type { UseQueryResult } from '@tanstack/react-query';
import { useState } from 'react';
import { FlatList, Pressable, ScrollView, Text, View } from 'react-native';

import { boardOverview, boardQuestions } from '../shared/board.ts';
import { boardSnooze } from '../shared/board-writes.ts';
import { QuestionActions, WriteButton } from './board-controls.tsx';
import { Action, BoardTime, CoverageNote, openAddress, Read, row, useBoard, useBoardQuery, Words } from './board-ui.tsx';

type Response = RpcOutput<typeof boardOverview>;
type Data = Extract<Response, { value: unknown }>['value'];
type Pending = Data['overview']['pending'][number];
type Filter = 'All' | 'Questions' | 'Reminders';

const reminders: Record<string, { label: string; icon: string }> = {
  session: { label: 'Session waiting', icon: 'MessageCircle' }, blocker: { label: 'Open blocker', icon: 'CircleAlert' },
  stalled: { label: 'Project inactive', icon: 'Clock' }, repo: { label: 'Unpushed commits', icon: 'GitBranch' },
  source: { label: 'Source offline', icon: 'Unplug' },
};
function ageLabel(since: string | null, now: number) {
  if (!since || !Number.isFinite(Date.parse(since))) return '';
  const minutes = Math.max(0, Math.floor((now - Date.parse(since)) / 60000));
  if (!minutes) return '<1m';
  if (minutes < 60) return minutes + 'm';
  return minutes < 1440 ? Math.floor(minutes / 60) + 'h' : Math.floor(minutes / 1440) + 'd';
}

function InboxQuestion({ id, draft, changeDraft }: { id: string; draft: string; changeDraft(text: string): void }) {
  const questions = useBoardQuery(boardQuestions, {});
  return <Read query={questions}>{list => {
    const q = list.find(q => q.id === id);
    return q ? <>{q.context && <Words tone="muted">{q.context}</Words>}<QuestionActions question={q} draft={{ text: draft, change: changeDraft }} /></>
      : <Words tone="muted">This question is no longer pending.</Words>;
  }}</Read>;
}

function InboxRow({ item, target, now, first, last, expanded, toggle, draft, changeDraft }: {
  item: Pending; target?: Data['targets'][string]; now: number; first: boolean; last: boolean; expanded: boolean; toggle(): void;
  draft: string; changeDraft(text: string): void;
}) {
  const { theme: { colors }, navigation, openScreen } = useBoard();
  const reminder = item.reminder_key;
  const meta = reminder ? reminders[reminder.split(':', 1)[0]] ?? { label: 'Reminder', icon: 'Bell' } : { label: 'Question', icon: 'MessageCircleQuestion' };
  const color = !reminder ? colors.accent : meta.label === 'Open blocker' ? colors.statusWarning : colors.foregroundMuted;
  const age = ageLabel(item.since, now);
  const snooze = useRpc(boardSnooze);
  const context = target?.projectTitle || target?.address;
  return <View style={{ borderColor: colors.border, borderLeftWidth: 1, borderRightWidth: 1, borderBottomWidth: 1,
    borderTopWidth: first ? 1 : 0, borderTopLeftRadius: first ? 9 : 0, borderTopRightRadius: first ? 9 : 0,
    borderBottomLeftRadius: last ? 9 : 0, borderBottomRightRadius: last ? 9 : 0, overflow: 'hidden', backgroundColor: colors.surface1 }}>
    <Pressable accessibilityRole="button" accessibilityLabel={[meta.label, item.text, context, age && 'Waiting ' + age].filter(Boolean).join(' · ')}
      accessibilityState={{ expanded }} onPress={toggle} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10,
        paddingHorizontal: 12, paddingVertical: 9, minHeight: 50, backgroundColor: pressed || expanded ? colors.surface2 : colors.surface1 })}>
      <Icon name={meta.icon} size={16} color={color} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={1} style={{ fontSize: 12, color: colors.foregroundMuted }}>
          <Text style={{ color, fontWeight: '600' }}>{meta.label}</Text>{context ? '  ·  ' + context : ''}
        </Text>
        <Text numberOfLines={expanded ? undefined : 2} style={{ color: colors.foreground, fontSize: 14, lineHeight: 19 }}>{item.text}</Text>
      </View>
      {!!age && <Text style={{ color: colors.foregroundMuted, fontSize: 12, fontVariant: ['tabular-nums'] }}>{age}</Text>}
      <Icon name={expanded ? 'ChevronUp' : 'ChevronDown'} size={14} color={colors.foregroundMuted} />
    </Pressable>
    {expanded && <View style={{ paddingHorizontal: 14, paddingVertical: 10, gap: 8 }}>
      {item.since && <BoardTime prefix="Waiting since " at={item.since} />}
      {!reminder && <InboxQuestion id={item.ref} draft={draft} changeDraft={changeDraft} />}
      <View style={row}>
        {target?.project && <Action label="Open project" onPress={() => openAddress(openScreen, target.project!)} />}
        {target?.address && <Action label="View session" onPress={() => openAddress(openScreen, target.address!)} />}
        {target?.agent && navigation && <Action label="Open in Paseo" onPress={() => navigation.openAgent(target.agent!)} />}
        {reminder && <><WriteButton label="Remind me tomorrow" run={() => snooze({ key: reminder, hours: 24 })} />
          <WriteButton label="Mute reminder" confirm="Mute until the reminder changes?" run={() => snooze({ key: reminder, hours: null })} /></>}
      </View>
    </View>}
  </View>;
}

function RecentChanges({ snapshot, since, compact }: { snapshot: Data['overview']; since: UseQueryResult<Response>; compact: boolean }) {
  const { theme: { colors }, openScreen } = useBoard();
  const [expanded, expand] = useState(false);
  return <Read query={since}>{({ overview: visit }) => {
    const changes = new Map(visit.changes.map(c => [c.project_id, c]));
    if (snapshot.last_event_id > visit.last_event_id) for (const c of snapshot.changes) {
      const prior = changes.get(c.project_id);
      changes.set(c.project_id, prior ? { ...c, stages: prior.stages + c.stages, decisions: prior.decisions + c.decisions,
        completed_todos: prior.completed_todos + c.completed_todos, new_blockers: prior.new_blockers + c.new_blockers,
        cleared_blockers: prior.cleared_blockers + c.cleared_blockers } : c);
    }
    const heading = <><Icon name="History" size={15} color={colors.foregroundMuted} />
      <Text style={{ flex: 1, fontSize: 14, fontWeight: '600', color: colors.foreground }}>Since your last visit</Text>
      <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>{changes.size}</Text></>;
    return <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 9, overflow: 'hidden', backgroundColor: colors.surface1 }}>
      {compact ? <Pressable accessibilityRole="button" accessibilityState={{ expanded }} accessibilityLabel="Since your last visit"
        onPress={() => expand(!expanded)} style={{ ...row, padding: 10 }}>{heading}<Icon name={expanded ? 'ChevronUp' : 'ChevronDown'} size={14} color={colors.foregroundMuted} /></Pressable>
        : <View style={{ ...row, padding: 11 }}>{heading}</View>}
      {(!compact || expanded) && (changes.size ? [...changes.values()].map(c => {
        const counts = [[c.stages, 'stage change', 'stage changes'], [c.decisions, 'decision', 'decisions'],
          [c.completed_todos, 'task completed', 'tasks completed'], [c.new_blockers, 'new blocker', 'new blockers'],
          [c.cleared_blockers, 'blocker cleared', 'blockers cleared']] as const;
        const summary = counts.filter(([n]) => n > 0).map(([n, one, many]) => n + ' ' + (n === 1 ? one : many)).join(' · ');
        return <Pressable key={c.project_id} accessibilityRole="button" accessibilityLabel={'Open project ' + c.project_title}
          onPress={() => openAddress(openScreen, c.project_id)} style={({ pressed }) => ({ borderTopWidth: 1, borderColor: colors.border,
            paddingHorizontal: 11, paddingVertical: 8, backgroundColor: pressed ? colors.surface2 : colors.surface1 })}>
          <Text numberOfLines={2} style={{ fontSize: 14, fontWeight: '500', color: colors.foreground }}>{c.project_title}</Text>
          <Text style={{ marginTop: 2, fontSize: 12, lineHeight: 17, color: colors.foregroundMuted }}>{summary || 'Project updated'}</Text>
        </Pressable>;
      }) : <View style={{ paddingHorizontal: 11, paddingBottom: 9 }}><Words tone="muted">No new project changes.</Words></View>)}
    </View>;
  }}</Read>;
}

export function Inbox({ data, since, elapsed }: { data: Data; since: UseQueryResult<Response>; elapsed: number }) {
  const { theme: { colors } } = useBoard();
  const [width, measure] = useState(0);
  const [filter, setFilter] = useState<Filter>('All');
  const [open, setOpen] = useState<string>();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const { pending } = data.overview;
  const questions = pending.filter(p => !p.reminder_key).length;
  const counts = { All: pending.length, Questions: questions, Reminders: pending.length - questions };
  const items = pending.filter(p => filter === 'All' || (filter === 'Reminders') === !!p.reminder_key);
  const wide = width >= 800;
  const now = Date.parse(data.at) + elapsed;
  const recent = <RecentChanges since={since} snapshot={data.overview} compact={!wide} />;
  return <View onLayout={e => measure(e.nativeEvent.layout.width)} style={{ flex: 1, minHeight: 0, backgroundColor: colors.surface0 }}>
    <View style={{ ...row, justifyContent: 'space-between', gap: 8, paddingHorizontal: wide ? 18 : 12, paddingVertical: 10,
      borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }}>
      <Words tone="heading">Inbox</Words>
      <View style={{ ...row, gap: 2, backgroundColor: colors.surface2, borderRadius: 7, padding: 2 }}>
        {(['All', 'Questions', 'Reminders'] as const).map(f => <Pressable key={f} accessibilityRole="button"
          accessibilityLabel={f + ' (' + counts[f] + ')'} accessibilityState={{ selected: filter === f }} onPress={() => setFilter(f)}
          style={{ paddingVertical: 6, paddingHorizontal: 8, borderRadius: 5, backgroundColor: filter === f ? colors.surface1 : colors.surface2 }}>
          <Text style={{ fontSize: 12, fontWeight: filter === f ? '600' : '400', color: filter === f ? colors.foreground : colors.foregroundMuted }}>{f}  {counts[f]}</Text>
        </Pressable>)}
      </View>
    </View>
    <View style={{ flex: 1, minHeight: 0, flexDirection: 'row', padding: wide ? 16 : 10, gap: 14 }}>
      <FlatList style={{ flex: 1, minWidth: 0 }} data={items} keyboardShouldPersistTaps="handled"
        keyExtractor={p => p.reminder_key ?? p.ref}
        ListHeaderComponent={wide ? null : <View style={{ paddingBottom: 8 }}>{recent}</View>}
        ListFooterComponent={<View style={{ paddingTop: 8 }}><CoverageNote /></View>}
        ListEmptyComponent={<View style={{ ...row, justifyContent: 'center', padding: 22 }}>
          <Icon name="Inbox" size={18} color={colors.foregroundMuted} /><Words tone="muted">{pending.length ? 'No pending ' + filter.toLowerCase() + '.' : 'Your inbox is clear.'}</Words></View>}
        renderItem={({ item, index }) => {
          const key = item.reminder_key ?? item.ref;
          return <InboxRow item={item} target={data.targets[item.ref]} now={now} first={index === 0} last={index === items.length - 1} expanded={open === key} toggle={() => setOpen(open === key ? undefined : key)}
            draft={drafts[key] ?? ''} changeDraft={text => setDrafts(prior => ({ ...prior, [key]: text }))} />;
        }} />
      {wide && <ScrollView style={{ width: Math.min(320, width * 0.30), flexGrow: 0 }} contentContainerStyle={{ paddingBottom: 8 }}>{recent}</ScrollView>}
    </View>
  </View>;
}
