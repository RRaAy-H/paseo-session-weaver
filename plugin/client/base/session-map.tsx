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
import { ChapterOutline, Frame, MomentLegend, MomentRow, ScrollTarget, Statement, TurnRecord, type Chapter, type SessionMap } from './record.tsx';
import { followAgents, timeSpan, turnSpan } from './session-map-model.ts';
import { Button, LinkButton, Loaded, SESSION_STATE_LABELS, SessionMark, SourceChip, SourceList, Spacer, ToneChip, Txt, type SessionState } from './ui.tsx';

// The Session map: layer 1 of the memory beside the conversation it summarises. A pill on every agent's composer
// opens it. On top, fixed, the session's state and the header's three sentences; under them the chapters as a
// timeline, the one in progress current and scrolled to. A plugin cannot scroll Paseo's own conversation to a turn,
// so a key moment or a chapter opens its turns here, in place, with the record viewer one press further.

const PANEL_ID = 'session-map';
const PILL_ID = 'session-map';
// The width of the Goal, Now and Next column, and of Asked and Ended.
const HEADER_LABEL_WIDTH = 38;
const CHAPTER_LABEL_WIDTH = 44;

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
      : <Timeline map={value} />}</Loaded>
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
      : <Timeline map={value} />}</Loaded>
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

/** The chapters in order, one opened thing at a time: a key moment's turn or a chapter's turns. */
function Timeline({ map }: { map: SessionMap }): ReactElement {
  const { openSettings } = useBase();
  const [expanded, setExpanded] = useState<string>();
  if (map.chapters.length === 0) {
    return <Empty title="No map yet" text={`This session has ${map.turns} ${map.turns === 1 ? 'turn' : 'turns'}. Its map is written once they have been summarised; sessions from before maps existed are queued from settings.`}
      action={<Button label="Open settings" kind="line" onPress={() => openSettings('collection')} />} />;
  }
  const toggle = (key: string): void => setExpanded(expanded === key ? undefined : key);
  return <View style={{ paddingTop: 14 }}>
    {map.chapters.map((chapter, index) => {
      const node = <ChapterNode key={chapter.position} session={map.session} chapter={chapter} isFirst={index === 0} isLast={index === map.chapters.length - 1}
        expanded={expanded} onToggle={toggle} />;
      // The chapter in progress is the last; an ended session also opens on its last chapter.
      return index === map.chapters.length - 1 ? <ScrollTarget key={chapter.position}>{node}</ScrollTarget> : node;
    })}
    <MomentLegend />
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

/** A turn or a chapter's turns shown under what opened them, and the way to the full viewer. */
function Opened({ address, isChapter }: { address: string; isChapter: boolean }): ReactElement {
  const { openScreen, theme: { colors } } = useBase();
  return <View style={{ marginTop: 4, marginBottom: 6, paddingVertical: 8, paddingHorizontal: 10, borderWidth: 1, borderColor: colors.border, borderRadius: 6, backgroundColor: colors.surface0 }}>
    {isChapter ? <ChapterOutline address={address} /> : <TurnRecord address={address} />}
    <View style={{ flexDirection: 'row', marginTop: 6 }}><LinkButton label="Open in viewer" onPress={() => openScreen(recordRoute(address)!)} /></View>
  </View>;
}

function ChapterNode({ session, chapter, isFirst, isLast, expanded, onToggle }: {
  session: string; chapter: Chapter; isFirst: boolean; isLast: boolean; expanded: string | undefined; onToggle(key: string): void;
}): ReactElement {
  const { colors } = useBase().theme;
  const now = useNow();
  const isCurrent = !chapter.closed;
  const address = chapterAddress(session.slice('s:'.length), chapter.position);
  const isOpen = expanded === address;
  const span = timeSpan(chapter.started_at, chapter.ended_at, isCurrent, now);
  return <View style={{ flexDirection: 'row', columnGap: 10 }}>
    <Rail isFirst={isFirst} isLast={isLast} isCurrent={isCurrent} />
    <View style={[{ flex: 1, minWidth: 0, paddingBottom: 14 }, isCurrent && {
      paddingTop: 8, paddingHorizontal: 10, paddingBottom: 6, marginTop: -4, marginBottom: 8, borderWidth: 1, borderColor: colors.accent, borderRadius: 8, backgroundColor: colors.surface1,
    }]}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: isOpen }} accessibilityLabel={`Chapter ${chapter.position}: ${chapter.title}`} onPress={() => onToggle(address)}
        style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
        <Txt tone="muted">{chapter.position}</Txt>
        <Txt isBold style={{ flex: 1, minWidth: 0 }}>{chapter.title}</Txt>
        {isCurrent && <ToneChip label="open" tone="accent" />}
      </Pressable>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 4 }}>
        {span !== null && <Txt size="small" tone="muted">{span} ·</Txt>}
        <LinkButton label={(isOpen ? 'hide ' : '') + turnSpan(chapter.first_turn, chapter.last_turn)} onPress={() => onToggle(address)} />
      </View>
      <View style={{ marginTop: 2 }}>
        <Statement label="Asked" text={chapter.asked.text} width={CHAPTER_LABEL_WIDTH} />
        <Statement label={isCurrent ? 'So far' : 'Ended'} text={chapter.outcome.text} width={CHAPTER_LABEL_WIDTH} />
      </View>
      {chapter.key_moments.map((moment, index) => {
        const key = `${address}/${index}`;
        return <View key={key}>
          <MomentRow moment={moment} isOpen={expanded === key} onPress={() => onToggle(key)} />
          {expanded === key && <Opened address={moment.turn} isChapter={false} />}
        </View>;
      })}
      {isOpen && <Opened address={address} isChapter />}
    </View>
  </View>;
}
