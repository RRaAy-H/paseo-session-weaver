import { useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import type { BoardDetail } from '../shared/board.ts';
import { boardAddressRoute } from './board-address.ts';
import { Action, Card, openAddress, row, useBoard, Words } from './board-ui.tsx';
import { projectTimeline, timelineBounds, timelinePosition, timelineSeries, type TimelineRow, type TimelineSeries } from './project-timeline-model.ts';

const pageSize = 4;
const statusNames: Record<string, string> = { todo: 'To do', doing: 'In progress', done: 'Done' };
const shortDate = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric' });
const fullDate = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric' });
const time = new Intl.DateTimeFormat('en', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const seconds = new Intl.DateTimeFormat('en', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const nameColumn = '42%' as const;

function chartDates(first: number, last: number) {
  const sameDay = new Date(first).toDateString() === new Date(last).toDateString();
  const sameYear = new Date(first).getFullYear() === new Date(last).getFullYear();
  const clock = first !== last && time.format(first) === time.format(last) ? seconds : time;
  const format = sameDay ? clock : sameYear ? shortDate : fullDate;
  return { format, context: sameDay ? fullDate.format(first) : sameYear ? String(new Date(first).getFullYear()) : 'Recorded dates' };
}

function markColor(label: string, colors: ReturnType<typeof useBoard>['theme']['colors']) {
  return label === 'Verified' ? colors.statusSuccess : label === 'Added' || label === 'Linked' ? colors.foregroundMuted : colors.accent;
}

function ChartRow({ item, first, last }: { item: TimelineRow; first: number; last: number }) {
  const { theme: { colors }, openScreen } = useBoard();
  const latest = item.markers[item.markers.length - 1];
  const start = item.markers[0];
  const { format } = chartDates(first, last);
  const state = statusNames[item.status] ?? item.status;
  const caption = item.span ? format.format(start.time) + ' – ' + format.format(latest.time)
    : [latest.label === 'Status changed' ? state : latest.label, format.format(latest.time)].join(' · ');
  const address = latest.address && boardAddressRoute(latest.address) ? latest.address : item.address;
  const summary = item.markers.map(m => m.label + ' ' + fullDate.format(m.time) + ' ' + time.format(m.time)).join(', ');
  const legend = state && latest.label !== 'Status changed' ? state + ' · ' + caption : caption;
  const position = (at: number): `${number}%` => `${timelinePosition(at, first, last)}%`;
  return <Pressable disabled={!address} accessibilityRole={address ? 'button' : undefined}
    accessibilityLabel={[item.title, state, summary].filter(Boolean).join(', ')}
    onPress={() => { if (address) openAddress(openScreen, address); }}
    style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'stretch', minHeight: 45, backgroundColor: pressed ? colors.surface2 : colors.surface1,
      borderTopWidth: 1, borderColor: colors.border })}>
    <View style={{ width: nameColumn, maxWidth: 300, justifyContent: 'center', paddingVertical: 5, paddingRight: 8 }}>
      <Text numberOfLines={2} style={{ color: colors.foreground, fontWeight: '500', fontSize: 14 }}>{item.title}</Text>
      <Text style={{ fontSize: 12, color: colors.foregroundMuted, lineHeight: 16 }}>{legend}</Text>
    </View>
    <View style={{ flex: 1, marginHorizontal: 5, justifyContent: 'center' }}>
      <View style={{ height: 1, backgroundColor: colors.border }}>
        {item.span && <View style={{ height: 6, position: 'absolute', top: -2.5, left: position(start.time),
          right: `${100 - timelinePosition(latest.time, first, last)}%`, borderRadius: 4, backgroundColor: colors.accent }} />}
        {item.markers.map(mark => <View key={mark.label} style={{ position: 'absolute', left: position(mark.time),
          top: -4, marginLeft: -4, height: 9, width: 9, borderWidth: 2, borderColor: markColor(mark.label, colors),
          borderRadius: mark.label === 'Status changed' || mark.label === 'Verified' ? 1 : 5,
          transform: [{ rotate: mark.label === 'Status changed' ? '45deg' : '0deg' }],
          backgroundColor: mark.label === 'Added' || mark.label === 'Linked' ? colors.surface1 : markColor(mark.label, colors) }} />)}
      </View>
    </View>
  </Pressable>;
}

export function ProjectTimeline({ project }: { project: BoardDetail }) {
  const { theme: { colors } } = useBoard();
  const [selected, setSelected] = useState<TimelineSeries>();
  const [page, setPage] = useState(0);
  const counts = { Milestones: project.milestones.length, Tasks: project.todos.length, Sessions: project.contributions.length,
    Stages: Number(!!project.created_at || project.events.some(e => e.op === 'create_project' || e.op === 'transition_stage')) };
  const options = timelineSeries.filter(key => counts[key]);
  const series = selected && counts[selected] ? selected : options[0] ?? 'Milestones';
  const records = useMemo(() => projectTimeline(project, series), [project, series]);
  const bounds = useMemo(() => timelineBounds(records), [records]);
  const currentPage = Math.min(page, Math.max(0, Math.ceil(records.length / pageSize) - 1));
  const offset = currentPage * pageSize;
  const visible = records.slice(offset, offset + pageSize);
  const { first, last } = bounds;
  const single = first === last;
  const dates = records.length ? chartDates(first, last) : undefined;
  const labels = new Set(visible.flatMap(r => r.markers.map(m => m.label)));
  return <Card>
    <View style={{ ...row, justifyContent: 'space-between' }}>
      <Words tone="heading">Project timeline</Words>
      {!!options.length && <View style={{ ...row, gap: 2 }}>{options.map(key => <Pressable key={key} accessibilityRole="button"
        accessibilityLabel={'Timeline ' + key.toLowerCase()} accessibilityState={{ selected: series === key }}
        onPress={() => { setSelected(key); setPage(0); }} style={{ borderRadius: 6, paddingHorizontal: 8, paddingVertical: 7,
          backgroundColor: series === key ? colors.surface2 : colors.surface1 }}>
        <Text style={{ fontSize: 13, fontWeight: series === key ? '600' : '400', color: series === key ? colors.foreground : colors.foregroundMuted }}>{key}</Text>
      </Pressable>)}</View>}
    </View>
    {!dates ? <Words tone="muted">{options.length ? 'No dates recorded for these items.' : 'No dated records yet.'}</Words> : <>
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', paddingBottom: 3 }}>
        <View style={{ width: nameColumn, maxWidth: 300 }}><Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
          {dates.context}
        </Text></View>
        <View style={{ flex: 1, flexDirection: 'row', justifyContent: single ? 'center' : 'space-between', gap: 4 }}>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{dates.format.format(first)}</Text>
          {!single && <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{dates.format.format(last)}</Text>}
        </View>
      </View>
      <View>{visible.map(item => <ChartRow key={item.key} item={item} first={first} last={last} />)}</View>
      <View style={{ ...row, gap: 10 }}>{[
        { shape: '○', label: 'Added', show: labels.has('Added') },
        { shape: '◆', label: 'Status changed', show: labels.has('Status changed') },
        { shape: '■', label: 'Verified', show: labels.has('Verified') },
        { shape: '━', label: 'Contribution window', show: visible.some(r => r.span) },
        { shape: '●', label: 'Recorded', show: labels.has('Recorded') },
        { shape: '○', label: 'Linked', show: labels.has('Linked') },
      ].filter(mark => mark.show).map(({ shape, label }) => <Text key={label} style={{ color: colors.foregroundMuted, fontSize: 12 }}>
        <Text style={{ color: markColor(label, colors) }}>{shape} </Text>{label}
      </Text>)}</View>
      {series !== 'Sessions' && project.timeline_event_limit && <Words tone="muted">
        Status and stage changes use the latest {project.timeline_event_limit} project events.
      </Words>}
      {records.length > pageSize && <View style={{ ...row, justifyContent: 'space-between' }}>
        <Words tone="muted">{offset + 1}–{offset + visible.length} of {records.length}</Words>
        <View style={row}><Action label="Newer" disabled={!currentPage} onPress={() => setPage(currentPage - 1)} />
          <Action label="Older" disabled={offset + pageSize >= records.length} onPress={() => setPage(currentPage + 1)} /></View>
      </View>}
    </>}
  </Card>;
}
