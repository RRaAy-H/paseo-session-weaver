import type { PluginCleanup } from '@getpaseo/plugin';
import { useRpc, type PluginClientContext } from '@getpaseo/plugin/client';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactElement, type RefObject } from 'react';
import { Platform, Pressable, View } from 'react-native';

import { baseRecord, baseSessionMap } from '../../shared/base.ts';

import { projectRoute, recordRoute } from './address.ts';
import { BaseSurface, useBase, useBaseQuery, useNow } from './data.ts';
import { ago } from './layout.ts';
import { addressLabel } from './record-model.ts';
import { Frame, ScrollTarget, Statement, type Chapter, type SessionMap } from './record.tsx';
import { buildTurnAnchors, jumpToTurnInChat } from './session-chat-jump.ts';
import {
  followAgents, MOMENT_KINDS, roadmapChildren, shortTurn, shortTurnSpan, turnOf, type MomentKind, type RoadmapChild, type RoadmapChildKind,
} from './session-map-model.ts';
import { Button, LinkButton, Loaded, SESSION_STATE_LABELS, SessionMark, SourceChip, SourceList, Spacer, ToneChip, Txt, type SessionState } from './ui.tsx';

// The Session map: a clean 2-level chronological roadmap beside the conversation.
// Top shows only the session's state and Goal (no Now / Next clutter). Under it, a vertical timeline rail of
// Level-1 chapters and concise Level-2 nodes. Inside Paseo's agent panel, tapping any Level-2 node (or a chapter's
// turn range) scrolls the adjacent Paseo conversation window directly to that turn without leaving the session.

const PANEL_ID = 'session-map';
const PILL_ID = 'session-map';
const HEADER_LABEL_WIDTH = 36;
const LOCATING_BANNER_DELAY_MS = 250;
const LOCATED_BADGE_MS = 1600;

const MOMENT_LABELS: Record<MomentKind, string> = {
  decision: 'decision',
  result: 'result',
  failure: 'failure',
  pivot: 'pivot',
};

type JumpNotice = {
  turn: number;
  address: string;
  reason: 'no_chat' | 'no_record' | 'not_in_chat';
};

type JumpController = {
  locatingKey: string | undefined;
  locatingTurn: number | undefined;
  showLocatingBanner: boolean;
  locatedKey: string | undefined;
  notice: JumpNotice | undefined;
  jump(input: { key: string; address: string; turn: number; fallbackSummary?: string }): void;
  cancel(): void;
  dismissNotice(): void;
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

/** The map of the session that runs in one agent, sitting right beside Paseo's conversation window. */
function SessionMapPanel({ agentId, serverId }: { agentId: string; serverId: string }): ReactElement {
  const { navigation } = useBase();
  const query = useBaseQuery(baseSessionMap, { agentId, serverId });
  const map = query.data && 'value' in query.data && query.data.value !== null ? query.data.value : undefined;
  return <SessionMapView map={map} query={query} inAgentPanel
    onOpen={navigation && (() => navigation.openAgent({ agentId, serverId }))}
    emptyTitle="Not collected yet"
    emptyText="Task Manager has no record of this session. It appears here once its first turns are collected from this host." />;
}

/** The map of a session opened standalone by its short address (`s:<short>`), e.g. from a Steward citation. */
export function SessionMapByAddress({ address }: { address: string }): ReactElement {
  const { navigation } = useBase();
  const query = useBaseQuery(baseSessionMap, { session: address });
  const map = query.data && 'value' in query.data && query.data.value !== null ? query.data.value : undefined;
  return <SessionMapView map={map} query={query} inAgentPanel={false}
    onOpen={map?.agent && navigation ? () => navigation.openAgent(map.agent!) : undefined}
    emptyTitle="Session not found"
    emptyText={`No collected session matches ${address}.`} />;
}

function SessionMapView({ map, query, inAgentPanel, onOpen, emptyTitle, emptyText }: {
  map: SessionMap | undefined;
  query: ReturnType<typeof useBaseQuery<typeof baseSessionMap.input, typeof baseSessionMap.output>>;
  inAgentPanel: boolean;
  onOpen: (() => void) | undefined;
  emptyTitle: string;
  emptyText: string;
}): ReactElement {
  const panelRef = useRef<View>(null);
  const jump = useChatJump(map, panelRef, inAgentPanel);
  return <View ref={panelRef} collapsable={false} style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
    <Frame scrollTopOnPhone top={<Top map={map} onOpen={onOpen} />}>
      <Loaded query={query}>{(value) => value === null
        ? <Empty title={emptyTitle} text={emptyText} />
        : <Roadmap key={value.session} map={value} jump={jump} />}</Loaded>
    </Frame>
    <JumpBanner jump={jump} />
  </View>;
}

/** Coordinates jumping from a roadmap item straight to that turn inside the adjacent Paseo conversation window. */
function useChatJump(map: SessionMap | undefined, panelRef: RefObject<View | null>, inAgentPanel: boolean): JumpController {
  const { host, openScreen } = useBase();
  const readRecord = useRpc(baseRecord);
  const cache = useQueryClient();

  const [locating, setLocating] = useState<{ key: string; turn: number }>();
  const [showLocatingBanner, setShowLocatingBanner] = useState(false);
  const [locatedKey, setLocatedKey] = useState<string>();
  const [notice, setNotice] = useState<JumpNotice>();

  const abortRef = useRef<AbortController | null>(null);
  const bannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const locatedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimers = (): void => {
    if (bannerTimerRef.current !== null) { clearTimeout(bannerTimerRef.current); bannerTimerRef.current = null; }
    if (locatedTimerRef.current !== null) { clearTimeout(locatedTimerRef.current); locatedTimerRef.current = null; }
  };

  useEffect(() => {
    abortRef.current?.abort();
    clearTimers();
    setLocating(undefined);
    setShowLocatingBanner(false);
    setLocatedKey(undefined);
    setNotice(undefined);
  }, [map?.session]);

  useEffect(() => () => {
    abortRef.current?.abort();
    clearTimers();
  }, []);

  const cancel = (): void => {
    abortRef.current?.abort();
    abortRef.current = null;
    if (bannerTimerRef.current !== null) { clearTimeout(bannerTimerRef.current); bannerTimerRef.current = null; }
    setLocating(undefined);
    setShowLocatingBanner(false);
  };

  const jump: JumpController['jump'] = ({ key, address, turn, fallbackSummary }) => {
    if (!inAgentPanel) {
      const route = recordRoute(address);
      if (route) openScreen(route);
      return;
    }

    cancel();
    setNotice(undefined);
    setLocatedKey(undefined);
    const controller = new AbortController();
    abortRef.current = controller;
    setLocating({ key, turn });
    bannerTimerRef.current = setTimeout(() => {
      if (!controller.signal.aborted) setShowLocatingBanner(true);
    }, LOCATING_BANNER_DELAY_MS);

    void (async () => {
      try {
        const res = await cache.fetchQuery({
          queryKey: ['task-base', host.id, 'record', { address }],
          queryFn: () => readRecord({ address }),
          staleTime: Infinity,
        });
        if (controller.signal.aborted) return;

        const record = res && 'value' in res ? res.value : null;
        const items = record?.kind === 'turn' ? record.items : [];
        const anchors = buildTurnAnchors(items, fallbackSummary);
        const turnRatio = Math.max(0, Math.min(1, turn / Math.max(1, map?.turns ?? turn)));
        const panelElement = panelRef.current as unknown as HTMLElement | null;

        const outcome = Platform.OS === 'web'
          ? await jumpToTurnInChat({ panelElement, anchors, turnRatio, signal: controller.signal })
          : ({ status: 'not_found', reason: 'no_chat' } as const);
        if (controller.signal.aborted) return;

        if (bannerTimerRef.current !== null) { clearTimeout(bannerTimerRef.current); bannerTimerRef.current = null; }
        setLocating(undefined);
        setShowLocatingBanner(false);

        if (outcome.status === 'jumped') {
          setLocatedKey(key);
          locatedTimerRef.current = setTimeout(() => setLocatedKey((cur) => (cur === key ? undefined : cur)), LOCATED_BADGE_MS);
        } else if (outcome.status === 'not_found') {
          setNotice({ turn, address, reason: outcome.reason });
        }
      } catch {
        if (controller.signal.aborted) return;
        if (bannerTimerRef.current !== null) { clearTimeout(bannerTimerRef.current); bannerTimerRef.current = null; }
        setLocating(undefined);
        setShowLocatingBanner(false);
        setNotice({ turn, address, reason: 'no_record' });
      }
    })();
  };

  return {
    locatingKey: locating?.key,
    locatingTurn: locating?.turn,
    showLocatingBanner,
    locatedKey,
    notice,
    jump,
    cancel,
    dismissNotice: () => setNotice(undefined),
  };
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

/** Compact turn-range jump button on a Level-1 chapter row, kept as a sibling of the collapse control. */
function JumpLink({ label, accessibilityLabel, isActive, onPress }: {
  label: string; accessibilityLabel: string; isActive?: boolean; onPress(): void;
}): ReactElement {
  const { colors } = useBase().theme;
  const [isHovered, setHovered] = useState(false);
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} hitSlop={6} onPress={onPress}
    onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
    style={({ pressed }) => ({
      flexShrink: 0, paddingVertical: 1, paddingHorizontal: 5, borderRadius: 4,
      backgroundColor: isHovered || isActive ? colors.surface2 : 'transparent',
      opacity: pressed ? 0.7 : 1,
    })}>
    <Txt size="small" tone={isHovered || isActive ? 'accent' : 'muted'} lines={1}>{label}</Txt>
  </Pressable>;
}

/** Subtle pinned footer bar shown only while paging older history or if a turn cannot be matched in the chat window. */
function JumpBanner({ jump }: { jump: JumpController }): ReactElement | null {
  const { openScreen, theme: { colors } } = useBase();
  if (jump.showLocatingBanner && jump.locatingTurn !== undefined) {
    return <View style={{
      flexDirection: 'row', alignItems: 'center', gap: 8,
      paddingVertical: 8, paddingHorizontal: 12, borderTopWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1,
    }}>
      <Txt size="small" tone="muted" style={{ flex: 1, minWidth: 0 }}>Locating turn {jump.locatingTurn} in Paseo chat…</Txt>
      <LinkButton label="Cancel" onPress={jump.cancel} />
    </View>;
  }
  if (!jump.notice) return null;
  const { turn, address, reason } = jump.notice;
  const message = reason === 'no_chat'
    ? `Keep the chat pane visible beside this map to jump directly to turn ${turn}.`
    : reason === 'no_record'
      ? `Turn ${turn} has no saved text to match in the chat.`
      : `Turn ${turn} is not in the messages currently loaded in this chat.`;
  const route = recordRoute(address);
  return <View style={{
    flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, rowGap: 4,
    paddingVertical: 8, paddingHorizontal: 12, borderTopWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1,
  }}>
    <Txt size="small" tone="muted" style={{ flex: 1, minWidth: 140 }}>{message}</Txt>
    {route && <LinkButton label="View saved turn" onPress={() => { jump.dismissNotice(); openScreen(route); }} />}
    <Pressable accessibilityRole="button" accessibilityLabel="Dismiss notice" hitSlop={6} onPress={jump.dismissNotice}>
      <Txt size="small" tone="muted">×</Txt>
    </Pressable>
  </View>;
}

/** Strictly 2-level chronological roadmap: Level-1 chapters along a rail, each showing concise Level-2 jump nodes. */
function Roadmap({ map, jump }: { map: SessionMap; jump: JumpController }): ReactElement {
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
      const node = <ChapterNode key={chapter.position} chapter={chapter}
        isFirst={index === 0} isLast={index === map.chapters.length - 1}
        isOpen={!collapsed[chapter.position]} onToggle={() => toggleChapter(chapter.position)}
        jump={jump} />;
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

/** One Level-2 roadmap item: concise summary + turn locator. Pressing scrolls the Paseo session window to that turn. */
function RoadmapItem({ child, jump }: { child: RoadmapChild; jump: JumpController }): ReactElement {
  const { colors } = useBase().theme;
  const [isHovered, setHovered] = useState(false);
  const isLocating = jump.locatingKey === child.key;
  const isLocated = jump.locatedKey === child.key;
  const label = child.kind === 'summary' ? `${child.text}, turn ${child.turn}` : `${MOMENT_LABELS[child.kind]}: ${child.text}, turn ${child.turn}`;
  const suffix = isLocating ? ' …' : isLocated ? ' ✓' : ' ›';

  return <Pressable accessibilityRole="button" accessibilityLabel={`Jump to ${label}`}
    onPress={() => jump.jump({ key: child.key, address: child.address, turn: child.turn, fallbackSummary: child.text })}
    onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
    style={({ pressed }) => ({
      flexDirection: 'row', alignItems: 'flex-start', gap: 7,
      paddingVertical: 5, paddingHorizontal: 7, marginHorizontal: -4, borderRadius: 6,
      backgroundColor: isHovered || isLocating || isLocated ? colors.surface2 : 'transparent',
      opacity: pressed ? 0.72 : 1,
    })}>
    <View style={{ marginTop: 4 }}><NodeMark kind={child.kind} /></View>
    <Txt size="row" lines={2} style={{ flex: 1, minWidth: 0 }}>{child.text}</Txt>
    <Txt size="small" tone={isHovered || isLocating || isLocated ? 'accent' : 'muted'} lines={1} style={{ flexShrink: 0, paddingTop: 1 }}>
      {shortTurn(child.address)}{suffix}
    </Txt>
  </Pressable>;
}

/** Level-1 chapter node on the roadmap rail with collapsible Level-2 children directly underneath. */
function ChapterNode({
  chapter, isFirst, isLast, isOpen, onToggle, jump,
}: {
  chapter: Chapter;
  isFirst: boolean;
  isLast: boolean;
  isOpen: boolean;
  onToggle(): void;
  jump: JumpController;
}): ReactElement {
  const { colors } = useBase().theme;
  const isCurrent = !chapter.closed;
  const chapterKey = `chapter/${chapter.position}`;
  const turnsLabel = shortTurnSpan(chapter.first_turn, chapter.last_turn);
  const children = roadmapChildren(chapter);
  const isLocating = jump.locatingKey === chapterKey;
  const isLocated = jump.locatedKey === chapterKey;
  const chapterSuffix = isLocating ? ' …' : isLocated ? ' ✓' : ' ›';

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
        <JumpLink label={`${turnsLabel}${chapterSuffix}`}
          accessibilityLabel={`Jump to start of chapter ${chapter.position}`}
          isActive={isLocating || isLocated}
          onPress={() => jump.jump({
            key: chapterKey,
            address: chapter.first_turn,
            turn: turnOf(chapter.first_turn),
            fallbackSummary: chapter.asked.text || chapter.title,
          })} />
      </View>

      {isOpen && children.length > 0 && <View style={{
        marginLeft: 4, marginTop: 4, paddingLeft: 11, borderLeftWidth: 1, borderLeftColor: colors.border, gap: 1,
      }}>
        {children.map((child) => <RoadmapItem key={child.key} child={child} jump={jump} />)}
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
