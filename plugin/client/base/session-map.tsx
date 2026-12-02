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
import { Frame, ScrollTarget, Statement, type Chapter, type SessionMap } from './record.tsx';
import {
  followAgents, MOMENT_KINDS, roadmapChildren, shortTurn, shortTurnSpan, type MomentKind, type RoadmapChild, type RoadmapChildKind,
} from './session-map-model.ts';
import { Button, LinkButton, Loaded, SESSION_STATE_LABELS, SessionMark, SourceChip, SourceList, Spacer, ToneChip, Txt, type SessionState } from './ui.tsx';

// The Session map: a clean 2-level chronological roadmap beside the conversation.
// Top shows only the session's state and Goal (no Now / Next clutter). Under it, a vertical timeline rail of
// Level-1 chapters and concise Level-2 nodes; tapping any Level-2 node jumps straight to that turn in the viewer.
// All richer chapter prose and header fields remain stored in full for the record viewer and Steward.

const PANEL_ID = 'session-map';
const PILL_ID = 'session-map';
const HEADER_LABEL_WIDTH = 36;

const MOMENT_LABELS: Record<MomentKind, string> = {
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
      : <Roadmap key={value.session} map={value} />}</Loaded>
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
      : <Roadmap key={value.session} map={value} />}</Loaded>
  </Frame>;
}

function Top({ map, onOpen }: { map: SessionMap | undefined; onOpen: (() => void) | undefined }): ReactElement {
  return <View style={{ paddingVertical: 10, gap: 7 }}>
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
    {map?.header && <HeaderLine label="Goal" statement={map.header.goal} />}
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

/** The session's goal statement, with expandable source links to its backing turns. */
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

/** The kind of a roadmap Level-2 item: a diamond, a green dot, a red square, a turning corner, or a neutral summary dot. */
function NodeMark({ kind }: { kind: RoadmapChildKind }): ReactElement {
  const { colors } = useBase().theme;
  if (kind === 'summary') {
    return <View style={{ width: 9, height: 9, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
      <View style={{ width: 5, height: 5, borderRadius: 2.5, backgroundColor: colors.foregroundMuted }} />
    </View>;
  }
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

/** One-tap jump link to a chapter in the record viewer, kept as a sibling of the chapter collapse control. */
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

/** Strictly 2-level chronological roadmap: Level-1 chapters along a rail, each showing concise Level-2 jump nodes. */
function Roadmap({ map }: { map: SessionMap }): ReactElement {
  const { openSettings } = useBase();
  const [collapsed, setCollapsed] = useState<Record<number, boolean>>({});

  if (map.chapters.length === 0) {
    return <Empty title="No map yet" text={`This session has ${map.turns} ${map.turns === 1 ? 'turn' : 'turns'}. Its map is written once they have been summarised; sessions from before maps existed are queued from settings.`}
      action={<Button label="Open settings" kind="line" onPress={() => openSettings('collection')} />} />;
  }

  const hasMoments = map.chapters.some((chapter) => chapter.key_moments.length > 0);
  const toggleChapter = (position: number): void => setCollapsed((prev) => ({ ...prev, [position]: !prev[position] }));

  return <View style={{ paddingTop: 12 }}>
    {map.chapters.map((chapter, index) => {
      const node = <ChapterNode key={chapter.position} session={map.session} chapter={chapter}
        isFirst={index === 0} isLast={index === map.chapters.length - 1}
        isOpen={!collapsed[chapter.position]} onToggle={() => toggleChapter(chapter.position)} />;
      // The chapter in progress is the last; an ended session also opens on its last chapter.
      return index === map.chapters.length - 1 ? <ScrollTarget key={chapter.position}>{node}</ScrollTarget> : node;
    })}
    {hasMoments && <RoadmapLegend />}
  </View>;
}

/** The vertical line and milestone dot beside a Level-1 chapter; the open chapter's dot is larger and accented. */
function Rail({ isFirst, isLast, isCurrent }: { isFirst: boolean; isLast: boolean; isCurrent: boolean }): ReactElement {
  const { colors } = useBase().theme;
  return <View style={{ width: 14, flexShrink: 0 }}>
    <View style={{
      position: 'absolute', left: isCurrent ? 5.5 : 6, width: isCurrent ? 2 : 1, top: isFirst ? 9 : 0, backgroundColor: isCurrent ? colors.accent : colors.border,
      ...(isLast ? { height: isFirst ? 0 : 10 } : { bottom: 0 }),
    }} />
    <View style={isCurrent
      ? { position: 'absolute', left: 1, top: 5, width: 11, height: 11, borderRadius: 5.5, backgroundColor: colors.accent }
      : { position: 'absolute', left: 2, top: 6, width: 9, height: 9, borderRadius: 4.5, backgroundColor: colors.foregroundMuted }} />
  </View>;
}

/** One Level-2 roadmap item: concise summary + turn locator. Pressing anywhere jumps directly to that turn. */
function RoadmapItem({ child }: { child: RoadmapChild }): ReactElement {
  const { openScreen, theme: { colors } } = useBase();
  const [isHovered, setHovered] = useState(false);
  const route = recordRoute(child.address);
  const label = child.kind === 'summary' ? `${child.text}, turn ${child.turn}` : `${MOMENT_LABELS[child.kind]}: ${child.text}, turn ${child.turn}`;

  return <Pressable accessibilityRole="link" accessibilityLabel={`Open ${label}`}
    disabled={route === undefined} onPress={() => route && openScreen(route)}
    onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
    style={({ pressed }) => ({
      flexDirection: 'row', alignItems: 'flex-start', gap: 7,
      paddingVertical: 5, paddingHorizontal: 7, marginHorizontal: -4, borderRadius: 6,
      backgroundColor: isHovered ? colors.surface2 : 'transparent',
      opacity: pressed ? 0.72 : 1,
    })}>
    <View style={{ marginTop: 4 }}><NodeMark kind={child.kind} /></View>
    <Txt size="row" lines={2} style={{ flex: 1, minWidth: 0 }}>{child.text}</Txt>
    <Txt size="small" tone={isHovered ? 'accent' : 'muted'} lines={1} style={{ flexShrink: 0, paddingTop: 1 }}>
      {shortTurn(child.address)}{route ? ' ›' : ''}
    </Txt>
  </Pressable>;
}

/** Level-1 chapter node on the roadmap rail with collapsible Level-2 children directly underneath. */
function ChapterNode({
  session, chapter, isFirst, isLast, isOpen, onToggle,
}: {
  session: string;
  chapter: Chapter;
  isFirst: boolean;
  isLast: boolean;
  isOpen: boolean;
  onToggle(): void;
}): ReactElement {
  const { openScreen, theme: { colors } } = useBase();
  const isCurrent = !chapter.closed;
  const address = chapterAddress(session.slice('s:'.length), chapter.position);
  const chapterRoute = recordRoute(address);
  const turnsLabel = shortTurnSpan(chapter.first_turn, chapter.last_turn);
  const children = roadmapChildren(chapter);

  return <View style={{ flexDirection: 'row', columnGap: 10 }}>
    <Rail isFirst={isFirst} isLast={isLast} isCurrent={isCurrent} />
    <View style={[{ flex: 1, minWidth: 0, paddingBottom: isLast ? 4 : 12 }, isCurrent && {
      paddingTop: 8, paddingHorizontal: 10, paddingBottom: 8, marginTop: -3, marginBottom: 6,
      borderWidth: 1, borderColor: colors.accent, borderRadius: 8, backgroundColor: colors.surface1,
    }]}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 6 }}>
        {children.length > 0 ? <Pressable accessibilityRole="button" accessibilityState={{ expanded: isOpen }}
          accessibilityLabel={`Chapter ${chapter.position}: ${chapter.title}`} onPress={onToggle}
          style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'flex-start', gap: 6 }}>
          <Txt size="small" tone="muted" style={{ width: 10, paddingTop: 1 }}>{isOpen ? '▾' : '▸'}</Txt>
          <Txt size="row" tone="muted" style={{ flexShrink: 0 }}>{chapter.position}</Txt>
          <Txt size="row" isBold lines={2} style={{ flex: 1, minWidth: 0 }}>{chapter.title}</Txt>
          {isCurrent && <ToneChip label="open" tone="accent" />}
        </Pressable> : <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'flex-start', gap: 6 }}>
          <Txt size="row" tone="muted" style={{ flexShrink: 0 }}>{chapter.position}</Txt>
          <Txt size="row" isBold lines={2} style={{ flex: 1, minWidth: 0 }}>{chapter.title}</Txt>
          {isCurrent && <ToneChip label="open" tone="accent" />}
        </View>}
        {chapterRoute
          ? <JumpLink label={turnsLabel} accessibilityLabel={`Open chapter ${chapter.position} in viewer`} onPress={() => openScreen(chapterRoute)} />
          : <Txt size="small" tone="muted">{turnsLabel}</Txt>}
      </View>

      {isOpen && children.length > 0 && <View style={{
        marginLeft: 4, marginTop: 4, paddingLeft: 11, borderLeftWidth: 1, borderLeftColor: colors.border, gap: 1,
      }}>
        {children.map((child) => <RoadmapItem key={child.key} child={child} />)}
      </View>}
    </View>
  </View>;
}

/** Compact one-line legend at the bottom of the roadmap explaining the four key-moment marks. */
function RoadmapLegend(): ReactElement {
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14, rowGap: 4, marginTop: 10 }}>
    {MOMENT_KINDS.map((kind) => <View key={kind} style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
      <NodeMark kind={kind} /><Txt size="label" tone="muted">{MOMENT_LABELS[kind]}</Txt>
    </View>)}
  </View>;
}
