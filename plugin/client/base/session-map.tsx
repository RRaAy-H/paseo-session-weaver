import type { PluginCleanup } from '@getpaseo/plugin';
import type { PluginClientContext } from '@getpaseo/plugin/client';
import { useState, type ReactElement } from 'react';
import { Pressable, View } from 'react-native';

import { chapterAddress } from '../../../src/context/address.ts';
import { baseSessionMap } from '../../shared/base.ts';

import { projectRoute, recordRoute } from './address.ts';
import { BaseSurface, useBase, useBaseQuery, useNow } from './data.ts';
import { ago } from './layout.ts';
import { addressLabel } from './record-model.ts';
import { ChapterOutline, Frame, Statement, TurnRecord, type Chapter, type SessionMap } from './record.tsx';
import {
  CATEGORY_VISIBLE_LIMIT, chapterMomentCounts, chapterSummary, followAgents, groupMomentsByKind, MOMENT_KINDS, resolveKindFilter, resolveMapView, timeSpan,
  totalMomentCount, turnOf, turnSpan, visibleGroupItems, type CategorizedMoment, type MapView, type MomentGroup, type MomentKind,
} from './session-map-model.ts';
import { Box, Button, LinkButton, Loaded, SESSION_STATE_LABELS, Segments, SessionMark, SourceChip, SourceList, Spacer, ToneChip, Txt, type SessionState } from './ui.tsx';

// The Session map: layer 1 of the memory beside the conversation it summarises. A pill on every agent's composer
// opens it. On top, fixed, the session's state and the header's three sentences; under them, a compact navigator so
// the sidebar stays scannable — key moments grouped by category by default, and a concise chapter outline one tap
// away. Full chapter prose and turns stay stored and expand on demand, with the record viewer one press further.

const PANEL_ID = 'session-map';
const PILL_ID = 'session-map';
// The width of the Goal, Now and Next column, and of Asked and Ended.
const HEADER_LABEL_WIDTH = 38;
const CHAPTER_LABEL_WIDTH = 44;

const CATEGORY_LABELS: Record<MomentKind, string> = {
  decision: 'Decisions',
  result: 'Results',
  failure: 'Failures',
  pivot: 'Pivots',
};
const MOMENT_SINGULAR: Record<MomentKind, string> = {
  decision: 'decision',
  result: 'result',
  failure: 'failure',
  pivot: 'pivot',
};

/** The Session map panel and the pill that opens it on every agent's composer. */
export function registerSessionMap(
  client: Pick<PluginClientContext, 'addAgentPanel' | 'addComposerPill' | 'openPanel' | 'paseo' | 'openScreen' | 'openSettings'>,
): PluginCleanup[] {
  return [
    client.addAgentPanel({
      // The Explorer sits beside the conversation; the user may still drag the tab into a pane of its own.
      id: PANEL_ID, title: 'Session map', icon: 'Map', locations: ['explorer', 'workspace'],
      Component: (props) => <BaseSurface surface={{ ...props, openScreen: client.openScreen, openSettings: client.openSettings }}>
        <SessionMapPanel agentId={props.params.agentId} serverId={props.host.id} />
      </BaseSurface>,
    }),
    followAgents(client, PILL_ID, ({ agentId, workspaceId }) => ({
      title: 'Open the session map', icon: 'Map', label: 'Map',
      behavior: { kind: 'action', onPress: () => client.openPanel(PANEL_ID, { workspaceId, agentId, location: 'explorer' }) },
    })),
  ];
}

/** The map of the session that runs in one agent, which is all a panel beside a conversation knows. */
function SessionMapPanel({ agentId, serverId }: { agentId: string; serverId: string }): ReactElement {
  const { navigation } = useBase();
  const query = useBaseQuery(baseSessionMap, { agentId, serverId });
  const map = query.data && 'value' in query.data && query.data.value !== null ? query.data.value : undefined;
  return <Frame scrollTopOnPhone top={<Top map={map} onOpen={navigation && (() => navigation.openAgent({ agentId, serverId }))} />}>
    <Loaded query={query}>{(value) => value === null
      ? <Empty title="Not collected yet" text="Task Manager has no record of this session. It appears here once its first turns are collected from this host." />
      : <MapBody key={value.session} map={value} />}</Loaded>
  </Frame>;
}

/** The map of a session opened by its short address (`s:<short>`), e.g. from a Steward citation. */
export function SessionMapByAddress({ address }: { address: string }): ReactElement {
  const { navigation } = useBase();
  const query = useBaseQuery(baseSessionMap, { session: address });
  const map = query.data && 'value' in query.data && query.data.value !== null ? query.data.value : undefined;
  return <Frame scrollTopOnPhone top={<Top map={map} onOpen={map?.agent && navigation ? () => navigation.openAgent(map.agent!) : undefined} />}>
    <Loaded query={query}>{(value) => value === null
      ? <Empty title="Session not found" text={`No collected session matches ${address}.`} />
      : <MapBody key={value.session} map={value} />}</Loaded>
  </Frame>;
}

function Top({ map, onOpen }: { map: SessionMap | undefined; onOpen: (() => void) | undefined }): ReactElement {
  return <View style={{ paddingVertical: 10, gap: 8 }}>
    {/* Paseo's tab already says "Session map"; the session's title is what a phone, where the map covers the conversation, would lose. */}
    <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
      <Txt isBold lines={1} style={{ flexShrink: 1 }}>{map?.title ?? 'Session map'}</Txt>
      {map && map.chapters.length > 0 && <Txt size="small" tone="muted" style={{ flexShrink: 0 }}>{map.chapters.length} {map.chapters.length === 1 ? 'chapter' : 'chapters'}</Txt>}
      <Spacer />
      {onOpen && <LinkButton label="Open in Paseo" onPress={onOpen} />}
    </View>
    {map && <StateLine map={map} />}
    {map && map.turns_behind > 0 && map.chapters.length > 0 && <Txt size="small" tone="warning">
      {map.turns_behind} {map.turns_behind === 1 ? 'turn' : 'turns'} behind: the map covers turns up to {map.as_of_turn} of {map.turns}.
    </Txt>}
    {map?.header && <View style={{ gap: 5 }}>
      <HeaderLine label="Goal" statement={map.header.goal} />
      <HeaderLine label="Now" statement={map.header.state} />
      {map.header.next && <HeaderLine label="Next" statement={map.header.next} />}
    </View>}
  </View>;
}

/** The session's state in Paseo's terms, why and since when, and the projects it belongs to. */
function StateLine({ map }: { map: SessionMap }): ReactElement {
  const { openScreen } = useBase();
  const now = useNow();
  const state = map.bucket === 'done' ? undefined : (map.bucket as SessionState);
  const facts = [state ? SESSION_STATE_LABELS[state] : 'Done', map.bucket_reason, map.bucket_since && ago(map.bucket_since, now)].filter((fact) => fact !== null);
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 6, rowGap: 2 }}>
    {state && <SessionMark state={state} />}
    <Txt size="small" tone="muted">{facts.join(' · ')} ·</Txt>
    {map.projects.length === 0
      ? <Txt size="small" tone="muted">No project</Txt>
      : map.projects.map((project) => <LinkButton key={project.id} label={project.title} onPress={() => openScreen(projectRoute(project.id))} />)}
  </View>;
}

/** One of the header's three sentences, with how many turns it rests on; those open in the record viewer. */
function HeaderLine({ label, statement }: { label: string; statement: SessionMap['chapters'][number]['asked'] }): ReactElement {
  const [isOpen, setOpen] = useState(false);
  return <View>
    <Statement label={label} text={statement.text} width={HEADER_LABEL_WIDTH}
      trailing={statement.sources.length > 0 && <SourceChip count={statement.sources.length} isOpen={isOpen} onPress={() => setOpen(!isOpen)} />} />
    {isOpen && <View style={{ marginLeft: HEADER_LABEL_WIDTH + 8, marginTop: 4 }}>
      <SourceList addresses={statement.sources} label={addressLabel} />
    </View>}
  </View>;
}

function Empty({ title, text, action }: { title: string; text: string; action?: ReactElement }): ReactElement {
  return <View style={{ paddingTop: 16, gap: 6, alignItems: 'flex-start' }}>
    <Txt isBold>{title}</Txt>
    <Txt size="row" tone="muted">{text}</Txt>
    {action}
  </View>;
}

/** The kind of a key moment as a mark: a diamond, a green dot, a red square, a corner turning. */
function MomentMark({ kind }: { kind: MomentKind }): ReactElement {
  const { colors } = useBase().theme;
  const box = { width: 9, height: 9, flexShrink: 0 } as const;
  if (kind === 'pivot') return <View style={box}>
    <View style={{ position: 'absolute', left: 1, top: 0, width: 2, height: 8, backgroundColor: colors.accent }} />
    <View style={{ position: 'absolute', left: 1, top: 0, width: 8, height: 2, backgroundColor: colors.accent }} />
  </View>;
  return <View style={[box, {
    decision: { width: 8, height: 8, borderRadius: 1, backgroundColor: colors.foreground, transform: [{ rotate: '45deg' }] },
    result: { borderRadius: 4.5, backgroundColor: colors.statusSuccess },
    failure: { borderRadius: 1, backgroundColor: colors.statusDanger },
  }[kind]]} />;
}

/** One-tap jump link to a turn or chapter in the full record viewer, kept as a sibling of expand controls. */
function JumpLink({ label, accessibilityLabel, onPress }: { label: string; accessibilityLabel: string; onPress(): void }): ReactElement {
  const { colors } = useBase().theme;
  const [isHovered, setHovered] = useState(false);
  return <Pressable accessibilityRole="link" accessibilityLabel={accessibilityLabel} hitSlop={6} onPress={onPress}
    onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
    style={({ pressed }) => ({
      flexShrink: 0, paddingVertical: 1, paddingHorizontal: 5, borderRadius: 4,
      backgroundColor: isHovered ? colors.surface2 : 'transparent',
      opacity: pressed ? 0.7 : 1,
    })}>
    <Txt size="small" tone={isHovered ? 'accent' : 'muted'} lines={1}>{label} ›</Txt>
  </Pressable>;
}

/** Category filter pill with its mark and count; pressing the active pill clears the filter. */
function CategoryChip({ kind, count, isSelected, onPress }: {
  kind: MomentKind; count: number; isSelected: boolean; onPress(): void;
}): ReactElement {
  const { colors } = useBase().theme;
  const [isHovered, setHovered] = useState(false);
  const isLit = isSelected || isHovered;
  return <Pressable accessibilityRole="button" accessibilityState={{ selected: isSelected }}
    accessibilityLabel={`Filter by ${CATEGORY_LABELS[kind]}, ${count}`} onPress={onPress}
    onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
    style={{
      flexDirection: 'row', alignItems: 'center', gap: 5, paddingVertical: 3, paddingHorizontal: 8, borderRadius: 6, borderWidth: 1,
      borderColor: isLit ? colors.foregroundMuted : colors.border,
      backgroundColor: isSelected ? colors.surface2 : 'transparent',
    }}>
    <MomentMark kind={kind} />
    <Txt size="small" tone={isLit ? 'normal' : 'muted'} isBold={isSelected} lines={1}>{CATEGORY_LABELS[kind]}</Txt>
    <Txt size="small" tone={isSelected ? 'normal' : 'muted'} lines={1}>{count}</Txt>
  </Pressable>;
}

/** A turn or a chapter's turns shown inline under the node that opened them, with a link to the full viewer. */
function Opened({ address, isChapter }: { address: string; isChapter: boolean }): ReactElement {
  const { openScreen, theme: { colors } } = useBase();
  const route = recordRoute(address);
  return <View style={{ marginTop: 4, marginBottom: 4, paddingVertical: 8, paddingHorizontal: 10, borderWidth: 1, borderColor: colors.border, borderRadius: 6, backgroundColor: colors.surface0 }}>
    {isChapter ? <ChapterOutline address={address} /> : <TurnRecord address={address} />}
    {route && <View style={{ flexDirection: 'row', marginTop: 6 }}><LinkButton label="Open in viewer" onPress={() => openScreen(route)} /></View>}
  </View>;
}

/** One categorized child node: concise summary + chapter locator (tap to preview turn) and direct turn jump. */
function CategoryMomentRow({ item, isOpen, onToggle }: { item: CategorizedMoment; isOpen: boolean; onToggle(): void }): ReactElement {
  const { openScreen, theme: { colors } } = useBase();
  const [isHovered, setHovered] = useState(false);
  const route = recordRoute(item.moment.turn);
  return <View style={{ backgroundColor: isOpen || isHovered ? colors.surface2 : 'transparent' }}>
    <View style={{ paddingVertical: 7, paddingHorizontal: 10, gap: 2 }}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: isOpen }}
        accessibilityLabel={`${MOMENT_SINGULAR[item.moment.kind]}: ${item.moment.text}, chapter ${item.chapterPosition}, turn ${item.turn}`}
        onPress={onToggle} onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
        style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 6 }}>
        <Txt size="small" tone="muted" style={{ width: 10, paddingTop: 1 }}>{isOpen ? '▾' : '▸'}</Txt>
        <Txt size="row" lines={isOpen ? undefined : 2} style={{ flex: 1, minWidth: 0 }}>{item.moment.text}</Txt>
      </Pressable>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 16 }}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: isOpen }} onPress={onToggle}
          onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)} style={{ flex: 1, minWidth: 0 }}>
          <Txt size="small" tone="muted" lines={1}>Ch {item.chapterPosition} · {item.chapterTitle}</Txt>
        </Pressable>
        {route
          ? <JumpLink label={`turn ${item.turn}`} accessibilityLabel={`Open turn ${item.turn} in viewer`} onPress={() => openScreen(route)} />
          : <Txt size="small" tone="muted">turn {item.turn}</Txt>}
      </View>
    </View>
    {isOpen && <View style={{ paddingHorizontal: 10, paddingBottom: 8 }}>
      <Opened address={item.moment.turn} isChapter={false} />
    </View>}
  </View>;
}

/** One category section inside `By type`: collapsible header and a bordered list of scannable child nodes. */
function CategoryGroup({ group, isFocused, isCollapsed, isFoldOpen, expandedMoment, onToggleCollapse, onToggleFold, onToggleMoment }: {
  group: MomentGroup;
  isFocused: boolean;
  isCollapsed: boolean;
  isFoldOpen: boolean;
  expandedMoment: string | undefined;
  onToggleCollapse(): void;
  onToggleFold(): void;
  onToggleMoment(key: string): void;
}): ReactElement {
  const { colors } = useBase().theme;
  // When filtered to one category, always show every item in that category without extra clicks.
  const isOpen = isFocused || !isCollapsed;
  const { items, hiddenEarlier } = visibleGroupItems(group.items, isFocused || isFoldOpen);
  const canRefold = !isFocused && isFoldOpen && group.items.length > CATEGORY_VISIBLE_LIMIT + 1;
  return <View style={{ gap: 6 }}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: isOpen }}
      accessibilityLabel={`${CATEGORY_LABELS[group.kind]}, ${group.items.length}`}
      disabled={isFocused} onPress={onToggleCollapse}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 7, paddingVertical: 2 }}>
      {!isFocused && <Txt size="small" tone="muted" style={{ width: 10 }}>{isOpen ? '▾' : '▸'}</Txt>}
      <MomentMark kind={group.kind} />
      <Txt size="row" isBold>{CATEGORY_LABELS[group.kind]}</Txt>
      <Txt size="small" tone="muted">{group.items.length}</Txt>
    </Pressable>
    {isOpen && <Box>
      {hiddenEarlier > 0 && <Pressable accessibilityRole="button" onPress={onToggleFold}
        style={({ pressed }) => ({
          flexDirection: 'row', alignItems: 'center', paddingVertical: 6, paddingHorizontal: 10,
          backgroundColor: colors.surface0, opacity: pressed ? 0.75 : 1,
        })}>
        <Txt size="small" tone="muted">▸ Show {hiddenEarlier} earlier</Txt>
      </Pressable>}
      {canRefold && <Pressable accessibilityRole="button" onPress={onToggleFold}
        style={({ pressed }) => ({
          flexDirection: 'row', alignItems: 'center', paddingVertical: 6, paddingHorizontal: 10,
          backgroundColor: colors.surface0, opacity: pressed ? 0.75 : 1,
        })}>
        <Txt size="small" tone="muted">▾ Show latest {CATEGORY_VISIBLE_LIMIT}</Txt>
      </Pressable>}
      {items.map((item) => <CategoryMomentRow key={item.key} item={item} isOpen={expandedMoment === item.key} onToggle={() => onToggleMoment(item.key)} />)}
    </Box>}
  </View>;
}

/**
 * Level 2 of the Session map: defaults to key moments grouped by category for quick orientation and jumping,
 * with a compact chronological chapter outline one tap away (and used automatically when a session has no moments).
 */
function MapBody({ map }: { map: SessionMap }): ReactElement {
  const { openSettings } = useBase();
  const [selectedView, setSelectedView] = useState<MapView>();
  const [selectedKind, setSelectedKind] = useState<MomentKind>();
  const [collapsedGroups, setCollapsedGroups] = useState<Partial<Record<MomentKind, boolean>>>({});
  const [expandedFolds, setExpandedFolds] = useState<Partial<Record<MomentKind, boolean>>>({});
  const [expandedChapter, setExpandedChapter] = useState<string>();
  const [isTurnsOpen, setTurnsOpen] = useState(false);
  const [expandedMoment, setExpandedMoment] = useState<string>();

  if (map.chapters.length === 0) {
    return <Empty title="No map yet" text={`This session has ${map.turns} ${map.turns === 1 ? 'turn' : 'turns'}. Its map is written once they have been summarised; sessions from before maps existed are queued from settings.`}
      action={<Button label="Open settings" kind="line" onPress={() => openSettings('collection')} />} />;
  }

  const groups = groupMomentsByKind(map.chapters);
  const momentCount = totalMomentCount(groups);
  const activeView = resolveMapView(selectedView, momentCount);
  const activeKind = resolveKindFilter(selectedKind, groups);
  const visibleGroups = activeKind === undefined ? groups : groups.filter((group) => group.kind === activeKind);

  const switchView = (next: MapView): void => {
    setSelectedView(next);
    setExpandedMoment(undefined);
  };
  const toggleKind = (kind: MomentKind): void => {
    setSelectedKind(activeKind === kind ? undefined : kind);
    setExpandedMoment(undefined);
  };
  const toggleMoment = (key: string): void => setExpandedMoment(expandedMoment === key ? undefined : key);
  const toggleChapter = (address: string): void => {
    const next = expandedChapter === address ? undefined : address;
    setExpandedChapter(next);
    setTurnsOpen(false);
    setExpandedMoment(undefined);
  };

  return <View style={{ paddingTop: 10, gap: 10 }}>
    {momentCount > 0 && <View style={{ alignItems: 'flex-start' }}>
      <Segments value={activeView} onChange={switchView} options={[
        { value: 'by_type', label: 'By type', count: momentCount },
        { value: 'chapters', label: 'Chapters', count: map.chapters.length },
      ]} />
    </View>}

    {activeView === 'by_type' ? <View style={{ gap: 12 }}>
      {groups.length > 1 && <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
        {groups.map((group) => <CategoryChip key={group.kind} kind={group.kind} count={group.items.length}
          isSelected={activeKind === group.kind} onPress={() => toggleKind(group.kind)} />)}
        {activeKind !== undefined && <LinkButton label="All" onPress={() => { setSelectedKind(undefined); setExpandedMoment(undefined); }} />}
      </View>}
      {visibleGroups.map((group) => <CategoryGroup key={group.kind} group={group} isFocused={activeKind !== undefined}
        isCollapsed={Boolean(collapsedGroups[group.kind])} isFoldOpen={Boolean(expandedFolds[group.kind])}
        expandedMoment={expandedMoment}
        onToggleCollapse={() => setCollapsedGroups((prev) => ({ ...prev, [group.kind]: !prev[group.kind] }))}
        onToggleFold={() => setExpandedFolds((prev) => ({ ...prev, [group.kind]: !prev[group.kind] }))}
        onToggleMoment={toggleMoment} />)}
    </View> : <View style={{ paddingTop: 2 }}>
      {map.chapters.map((chapter, index) => <ChapterNode key={chapter.position} session={map.session} chapter={chapter}
        isFirst={index === 0} isLast={index === map.chapters.length - 1}
        isOpen={expandedChapter === chapterAddress(map.session.slice('s:'.length), chapter.position)}
        isTurnsOpen={isTurnsOpen}
        expandedMoment={expandedMoment}
        onToggleChapter={toggleChapter}
        onToggleTurns={() => setTurnsOpen(!isTurnsOpen)}
        onToggleMoment={toggleMoment} />)}
      {momentCount > 0 && <ChapterMomentLegend />}
    </View>}
  </View>;
}

/** The line and dot of the timeline beside a chapter; the open chapter's dot is larger and in the accent colour. */
function Rail({ isFirst, isLast, isCurrent }: { isFirst: boolean; isLast: boolean; isCurrent: boolean }): ReactElement {
  const { colors } = useBase().theme;
  return <View style={{ width: 14, flexShrink: 0 }}>
    <View style={{
      position: 'absolute', left: isCurrent ? 5.5 : 6, width: isCurrent ? 2 : 1, top: isFirst ? 8 : 0, backgroundColor: isCurrent ? colors.accent : colors.border,
      ...(isLast ? { height: isFirst ? 0 : 9 } : { bottom: 0 }),
    }} />
    <View style={isCurrent
      ? { position: 'absolute', left: 1, top: 4, width: 11, height: 11, borderRadius: 5.5, backgroundColor: colors.accent }
      : { position: 'absolute', left: 2, top: 5, width: 9, height: 9, borderRadius: 4.5, backgroundColor: colors.foregroundMuted }} />
  </View>;
}

/** One key moment inside an expanded chapter: tap text to preview its turn inline, or press turn link to jump. */
function ChapterMomentItem({ moment, isOpen, onToggle }: {
  moment: Chapter['key_moments'][number]; isOpen: boolean; onToggle(): void;
}): ReactElement {
  const { openScreen, theme: { colors } } = useBase();
  const [isHovered, setHovered] = useState(false);
  const turn = turnOf(moment.turn);
  const route = recordRoute(moment.turn);
  return <View>
    <View style={{
      flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 3, paddingHorizontal: 6, marginLeft: -6, borderRadius: 5,
      backgroundColor: isOpen || isHovered ? colors.surface2 : 'transparent',
    }}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: isOpen }}
        accessibilityLabel={`${MOMENT_SINGULAR[moment.kind]}: ${moment.text}, turn ${turn}`}
        onPress={onToggle} onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
        style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 7 }}>
        <MomentMark kind={moment.kind} />
        <Txt size="row" style={{ flex: 1, minWidth: 0 }}>{moment.text}</Txt>
      </Pressable>
      {route
        ? <JumpLink label={`turn ${turn}`} accessibilityLabel={`Open turn ${turn} in viewer`} onPress={() => openScreen(route)} />
        : <Txt size="small" tone="muted">turn {turn}</Txt>}
    </View>
    {isOpen && <Opened address={moment.turn} isChapter={false} />}
  </View>;
}

/** Compact chapter row that expands on demand to full Asked / Outcome prose, key moments and turn outline. */
function ChapterNode({
  session, chapter, isFirst, isLast, isOpen, isTurnsOpen, expandedMoment, onToggleChapter, onToggleTurns, onToggleMoment,
}: {
  session: string;
  chapter: Chapter;
  isFirst: boolean;
  isLast: boolean;
  isOpen: boolean;
  isTurnsOpen: boolean;
  expandedMoment: string | undefined;
  onToggleChapter(address: string): void;
  onToggleTurns(): void;
  onToggleMoment(key: string): void;
}): ReactElement {
  const { openScreen, theme: { colors } } = useBase();
  const now = useNow();
  const isCurrent = !chapter.closed;
  const address = chapterAddress(session.slice('s:'.length), chapter.position);
  const chapterRoute = recordRoute(address);
  const span = timeSpan(chapter.started_at, chapter.ended_at, isCurrent, now);
  const turnsLabel = turnSpan(chapter.first_turn, chapter.last_turn);
  const counts = chapterMomentCounts(chapter.key_moments);
  const summary = chapterSummary(chapter);

  return <View style={{ flexDirection: 'row', columnGap: 10 }}>
    <Rail isFirst={isFirst} isLast={isLast} isCurrent={isCurrent} />
    <View style={[{ flex: 1, minWidth: 0, paddingBottom: isLast ? 4 : 11 }, isCurrent && {
      paddingTop: 7, paddingHorizontal: 10, paddingBottom: 7, marginTop: -3, marginBottom: 6, borderWidth: 1, borderColor: colors.accent, borderRadius: 8, backgroundColor: colors.surface1,
    }]}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: isOpen }}
        accessibilityLabel={`Chapter ${chapter.position}: ${chapter.title}`} onPress={() => onToggleChapter(address)}
        style={{ gap: 2 }}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 6 }}>
          <Txt size="small" tone="muted" style={{ width: 10, paddingTop: 1 }}>{isOpen ? '▾' : '▸'}</Txt>
          <Txt tone="muted" style={{ flexShrink: 0 }}>{chapter.position}</Txt>
          <Txt isBold lines={isOpen ? undefined : 2} style={{ flex: 1, minWidth: 0 }}>{chapter.title}</Txt>
          {isCurrent && <ToneChip label="open" tone="accent" />}
        </View>
        {!isOpen && summary !== '' && <View style={{ paddingLeft: 16 }}>
          <Txt size="small" tone="muted" lines={isCurrent ? 2 : 1}>{summary}</Txt>
        </View>}
      </Pressable>

      {!isOpen ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 16, marginTop: 3 }}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: false }} onPress={() => onToggleChapter(address)}
          style={{ flex: 1, minWidth: 0, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, rowGap: 2 }}>
          {counts.length > 0
            ? counts.map(({ kind, count }) => <View key={kind} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
              <MomentMark kind={kind} /><Txt size="tiny" tone="muted">{count}</Txt>
            </View>)
            : span !== null && <Txt size="small" tone="muted" lines={1}>{span}</Txt>}
        </Pressable>
        {chapterRoute
          ? <JumpLink label={turnsLabel} accessibilityLabel={`Open chapter ${chapter.position} in viewer`} onPress={() => openScreen(chapterRoute)} />
          : <Txt size="small" tone="muted">{turnsLabel}</Txt>}
      </View> : <View style={{ paddingLeft: 16, marginTop: 5, gap: 6 }}>
        {span !== null && <Txt size="small" tone="muted">{span}</Txt>}
        <View style={{ gap: 2 }}>
          <Statement label="Asked" text={chapter.asked.text} width={CHAPTER_LABEL_WIDTH} />
          <Statement label={isCurrent ? 'So far' : 'Ended'} text={chapter.outcome.text} width={CHAPTER_LABEL_WIDTH} />
        </View>
        {chapter.key_moments.length > 0 && <View style={{ gap: 1 }}>
          {chapter.key_moments.map((moment, index) => {
            const key = `${address}/${index}`;
            return <ChapterMomentItem key={key} moment={moment} isOpen={expandedMoment === key} onToggle={() => onToggleMoment(key)} />;
          })}
        </View>}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
          <LinkButton label={isTurnsOpen ? 'Hide turns' : 'Inspect ' + turnsLabel} onPress={onToggleTurns} />
          {chapterRoute && <LinkButton label="Open in viewer" onPress={() => openScreen(chapterRoute)} />}
        </View>
        {isTurnsOpen && <Opened address={address} isChapter />}
      </View>}
    </View>
  </View>;
}

/** Compact legend under the `Chapters` outline explaining the coloured moment marks. */
function ChapterMomentLegend(): ReactElement {
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14, rowGap: 4, marginTop: 10 }}>
    {MOMENT_KINDS.map((kind) => <View key={kind} style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
      <MomentMark kind={kind} /><Txt size="label" tone="muted">{MOMENT_SINGULAR[kind]}</Txt>
    </View>)}
  </View>;
}
