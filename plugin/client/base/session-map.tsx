import type { PluginCleanup } from '@getpaseo/plugin';
import { useRpc, type PluginClientContext } from '@getpaseo/plugin/client';
import { Icon } from '@getpaseo/plugin/client/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactElement, type RefObject } from 'react';
import { Platform, Pressable, View } from 'react-native';

import { baseRecord, baseSessionMap } from '../../shared/base.ts';

import { projectRoute, recordRoute } from './address.ts';
import { BaseSurface, useBase, useBaseQuery, useNow } from './data.ts';
import { ago } from './layout.ts';
import { addressLabel } from './record-model.ts';
import { Frame, ScrollTarget, Statement, type Chapter, type SessionMap } from './record.tsx';
import { buildDirectAnchors, buildTurnAnchors, jumpToTurnInChat, type TurnAnchor } from './session-chat-jump.ts';
import {
  followAgents, liveRoadmapChildren, roadmapChildren, shortTurn, shortTurnSpan, turnOf, type RoadmapChild, type RoadmapChildKind,
} from './session-map-model.ts';
import { Button, LinkButton, Loaded, SESSION_STATE_LABELS, SessionMark, SourceChip, SourceList, Spacer, ToneChip, Txt, type SessionState } from './ui.tsx';

// The Session map: a clean 2-level chronological roadmap beside the conversation.
// Top shows only the session's state and Goal (no Now / Next clutter). Under it, a vertical timeline rail of
// Level-1 chapters and concise, item-level Level-2 anchors (user prompt, model output, high-signal tool/error,
// subagent delegation, clarifying question). Clicking any node scrolls the adjacent Paseo conversation window
// straight to that exact item without leaving the session.

const PANEL_ID = 'session-map';
const PILL_ID = 'session-map';
const HEADER_LABEL_WIDTH = 36;
const LOCATING_BANNER_DELAY_MS = 250;
const LOCATED_BADGE_MS = 1600;

type LegendKey = 'user' | 'output' | 'tool_ok' | 'tool_failed' | 'subagent' | 'question';

const LEGEND_META: Record<LegendKey, { label: string; kind: RoadmapChildKind; status?: 'ok' | 'failed' }> = {
  user: { label: 'prompt', kind: 'user' },
  output: { label: 'output', kind: 'output' },
  tool_ok: { label: 'tool', kind: 'tool', status: 'ok' },
  tool_failed: { label: 'error', kind: 'tool', status: 'failed' },
  subagent: { label: 'subagent', kind: 'subagent' },
  question: { label: 'question', kind: 'question' },
};

const LEGEND_ORDER: readonly LegendKey[] = ['user', 'output', 'tool_ok', 'tool_failed', 'subagent', 'question'];

type JumpNotice = {
  turn: number;
  address: string;
  reason: 'no_chat' | 'no_record' | 'not_in_chat';
};

type JumpRequest = {
  key: string;
  address: string;
  turn: number;
  kind?: RoadmapChildKind;
  matchTexts?: readonly string[];
  fallbackSummary?: string;
};

type JumpController = {
  locatingKey: string | undefined;
  locatingTurn: number | undefined;
  showLocatingBanner: boolean;
  locatedKey: string | undefined;
  notice: JumpNotice | undefined;
  jump(input: JumpRequest): void;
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

function anchorSourceFor(kind: RoadmapChildKind | undefined): TurnAnchor['source'] {
  if (kind === 'user') return 'user';
  if (kind === 'tool' || kind === 'subagent' || kind === 'question') return 'tool';
  return 'assistant';
}

/** Coordinates jumping from a roadmap item straight to that exact item inside the adjacent Paseo conversation window. */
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

  const jump: JumpController['jump'] = ({ key, address, turn, kind, matchTexts, fallbackSummary }) => {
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
        const panelElement = panelRef.current as unknown as HTMLElement | null;
        const turnRatio = Math.max(0, Math.min(1, turn / Math.max(1, map?.turns ?? turn)));

        if (Platform.OS !== 'web') {
          if (bannerTimerRef.current !== null) { clearTimeout(bannerTimerRef.current); bannerTimerRef.current = null; }
          setLocating(undefined);
          setShowLocatingBanner(false);
          setNotice({ turn, address, reason: 'no_chat' });
          return;
        }

        // Fast path: server-extracted item needles jump directly to that exact message/tool with zero extra RPC.
        let anchors = buildDirectAnchors(matchTexts ?? [], anchorSourceFor(kind), fallbackSummary);
        if (anchors.length === 0) {
          const res = await cache.fetchQuery({
            queryKey: ['task-base', host.id, 'record', { address }],
            queryFn: () => readRecord({ address }),
            staleTime: Infinity,
          });
          if (controller.signal.aborted) return;
          const record = res && 'value' in res ? res.value : null;
          if (record?.kind === 'item') {
            anchors = buildDirectAnchors([record.text], anchorSourceFor(kind), fallbackSummary);
          } else if (record?.kind === 'turn') {
            anchors = buildTurnAnchors(record.items, fallbackSummary);
          }
        }

        const outcome = await jumpToTurnInChat({ panelElement, anchors, turnRatio, signal: controller.signal });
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

/** Crisp role icon for each Level-2 item-level node: prompt, output, tool, error, subagent, question, or fallback dot. */
function NodeMark({ kind, status }: { kind: RoadmapChildKind; status?: 'ok' | 'failed' }): ReactElement {
  const { colors } = useBase().theme;
  if (kind === 'summary') {
    return <View style={{ width: 12, height: 12, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
      <View style={{ width: 5, height: 5, borderRadius: 2.5, backgroundColor: colors.foregroundMuted }} />
    </View>;
  }
  const icon = kind === 'user'
    ? { name: 'MessageSquare' as const, color: colors.accent }
    : kind === 'output'
      ? { name: 'Sparkles' as const, color: colors.foreground }
      : kind === 'subagent'
        ? { name: 'GitBranch' as const, color: colors.accent }
        : kind === 'question'
          ? { name: 'MessageCircle' as const, color: colors.statusWarning }
          : status === 'failed'
            ? { name: 'CircleX' as const, color: colors.statusDanger }
            : { name: 'Terminal' as const, color: colors.statusSuccess };
  return <View style={{ width: 13, height: 13, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
    <Icon name={icon.name} size={12} color={icon.color} />
  </View>;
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

/** Strictly 2-level chronological roadmap: Level-1 chapters along a rail, each showing concise Level-2 item anchors. */
function Roadmap({ map, jump }: { map: SessionMap; jump: JumpController }): ReactElement {
  const { openSettings } = useBase();
  const [collapsed, setCollapsed] = useState<Record<number, boolean>>({});
  const sessionNodes = map.nodes ?? [];
  const liveChildren = liveRoadmapChildren(sessionNodes);

  if (map.chapters.length === 0 && liveChildren.length === 0) {
    return <Empty title="No map yet" text={`This session has ${map.turns} ${map.turns === 1 ? 'turn' : 'turns'}. Its map is written once they have been summarised; sessions from before maps existed are queued from settings.`}
      action={<Button label="Open settings" kind="line" onPress={() => openSettings('collection')} />} />;
  }

  const chapterGroups = map.chapters.map((chapter) => ({ chapter, children: roadmapChildren(chapter, sessionNodes) }));
  const allShown: RoadmapChild[] = [...chapterGroups.flatMap((g) => g.children), ...liveChildren];
  const toggleChapter = (position: number): void => setCollapsed((prev) => ({ ...prev, [position]: !prev[position] }));
  const hasLiveSection = liveChildren.length > 0;

  return <View style={{ paddingTop: 12 }}>
    {chapterGroups.map(({ chapter, children }, index) => {
      const isLast = !hasLiveSection && index === chapterGroups.length - 1;
      const node = <ChapterNode key={chapter.position} chapter={chapter} childrenNodes={children}
        isFirst={index === 0} isLast={isLast}
        isOpen={!collapsed[chapter.position]} onToggle={() => toggleChapter(chapter.position)}
        jump={jump} />;
      return isLast ? <ScrollTarget key={chapter.position}>{node}</ScrollTarget> : node;
    })}
    {hasLiveSection && <ScrollTarget>
      <LiveChapterNode childrenNodes={liveChildren} isFirst={chapterGroups.length === 0} jump={jump} />
    </ScrollTarget>}
    <RoadmapLegend items={allShown} />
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

function childRoleLabel(child: RoadmapChild): string {
  if (child.kind === 'user') return 'prompt';
  if (child.kind === 'output') return 'output';
  if (child.kind === 'subagent') return 'subagent';
  if (child.kind === 'question') return 'question';
  if (child.kind === 'tool') return child.status === 'failed' ? 'error' : 'tool';
  return 'summary';
}

/** One Level-2 roadmap item: role icon + concise summary + turn locator. Pressing scrolls Paseo chat directly to that item. */
function RoadmapItem({ child, jump }: { child: RoadmapChild; jump: JumpController }): ReactElement {
  const { colors } = useBase().theme;
  const [isHovered, setHovered] = useState(false);
  const isLocating = jump.locatingKey === child.key;
  const isLocated = jump.locatedKey === child.key;
  const role = childRoleLabel(child);
  const suffix = isLocating ? ' …' : isLocated ? ' ✓' : ' ›';

  return <Pressable accessibilityRole="button" accessibilityLabel={`Jump to ${role}: ${child.text}, turn ${child.turn}`}
    onPress={() => jump.jump({
      key: child.key,
      address: child.address,
      turn: child.turn,
      kind: child.kind,
      matchTexts: child.matchTexts,
      fallbackSummary: child.text,
    })}
    onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
    style={({ pressed }) => ({
      flexDirection: 'row', alignItems: 'flex-start', gap: 7,
      paddingVertical: 5, paddingHorizontal: 7, marginHorizontal: -4, borderRadius: 6,
      backgroundColor: isHovered || isLocating || isLocated ? colors.surface2 : 'transparent',
      opacity: pressed ? 0.72 : 1,
    })}>
    <View style={{ marginTop: 3 }}><NodeMark kind={child.kind} status={child.status} /></View>
    <Txt size="row" lines={2} style={{ flex: 1, minWidth: 0 }}>{child.text}</Txt>
    <Txt size="small" tone={isHovered || isLocating || isLocated ? 'accent' : 'muted'} lines={1} style={{ flexShrink: 0, paddingTop: 1 }}>
      {shortTurn(child.address)}{suffix}
    </Txt>
  </Pressable>;
}

/** Level-1 chapter node on the roadmap rail with collapsible Level-2 item anchors directly underneath. */
function ChapterNode({
  chapter, childrenNodes, isFirst, isLast, isOpen, onToggle, jump,
}: {
  chapter: Chapter;
  childrenNodes: readonly RoadmapChild[];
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
  const isLocating = jump.locatingKey === chapterKey;
  const isLocated = jump.locatedKey === chapterKey;
  const chapterSuffix = isLocating ? ' …' : isLocated ? ' ✓' : ' ›';
  const firstChild = childrenNodes[0];

  return <View style={{ flexDirection: 'row', columnGap: 10 }}>
    <Rail isFirst={isFirst} isLast={isLast} isCurrent={isCurrent} />
    <View style={[{ flex: 1, minWidth: 0, paddingBottom: isLast ? 4 : 12 }, isCurrent && {
      paddingTop: 8, paddingHorizontal: 10, paddingBottom: 8, marginTop: -3, marginBottom: 6,
      borderWidth: 1, borderColor: colors.accent, borderRadius: 8, backgroundColor: colors.surface1,
    }]}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 6 }}>
        {childrenNodes.length > 0 ? <Pressable accessibilityRole="button" accessibilityState={{ expanded: isOpen }}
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
            address: firstChild?.address ?? chapter.first_turn,
            turn: turnOf(chapter.first_turn),
            kind: firstChild?.kind ?? 'user',
            matchTexts: firstChild?.matchTexts,
            fallbackSummary: chapter.asked.text || chapter.title,
          })} />
      </View>

      {isOpen && childrenNodes.length > 0 && <View style={{
        marginLeft: 4, marginTop: 4, paddingLeft: 11, borderLeftWidth: 1, borderLeftColor: colors.border, gap: 1,
      }}>
        {childrenNodes.map((child) => <RoadmapItem key={child.key} child={child} jump={jump} />)}
      </View>}
    </View>
  </View>;
}

/** Live unmapped turns arriving after the last closed chapter, immediately jumpable without waiting for summarisation. */
function LiveChapterNode({ childrenNodes, isFirst, jump }: {
  childrenNodes: readonly RoadmapChild[]; isFirst: boolean; jump: JumpController;
}): ReactElement {
  const { colors } = useBase().theme;
  const firstTurn = childrenNodes[0]!.turn;
  const lastTurn = childrenNodes[childrenNodes.length - 1]!.turn;
  const span = firstTurn === lastTurn ? `t${firstTurn}` : `t${firstTurn}–${lastTurn}`;
  return <View style={{ flexDirection: 'row', columnGap: 10 }}>
    <Rail isFirst={isFirst} isLast isCurrent />
    <View style={{
      flex: 1, minWidth: 0, paddingTop: 8, paddingHorizontal: 10, paddingBottom: 8, marginTop: -3, marginBottom: 6,
      borderWidth: 1, borderColor: colors.accent, borderRadius: 8, backgroundColor: colors.surface1,
    }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Txt size="row" isBold style={{ flex: 1, minWidth: 0 }}>Latest turns</Txt>
        <ToneChip label="live" tone="accent" />
        <Txt size="small" tone="muted">{span}</Txt>
      </View>
      <View style={{ marginLeft: 4, marginTop: 4, paddingLeft: 11, borderLeftWidth: 1, borderLeftColor: colors.border, gap: 1 }}>
        {childrenNodes.map((child) => <RoadmapItem key={child.key} child={child} jump={jump} />)}
      </View>
    </View>
  </View>;
}

/** Compact one-line legend at the bottom showing only the node kinds present in this session. */
function RoadmapLegend({ items }: { items: readonly RoadmapChild[] }): ReactElement | null {
  const present = new Set<LegendKey>();
  for (const item of items) {
    if (item.kind === 'user') present.add('user');
    else if (item.kind === 'output') present.add('output');
    else if (item.kind === 'subagent') present.add('subagent');
    else if (item.kind === 'question') present.add('question');
    else if (item.kind === 'tool') present.add(item.status === 'failed' ? 'tool_failed' : 'tool_ok');
  }
  const active = LEGEND_ORDER.filter((key) => present.has(key));
  if (active.length === 0) return null;
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14, rowGap: 4, marginTop: 10 }}>
    {active.map((key) => {
      const meta = LEGEND_META[key];
      return <View key={key} style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
        <NodeMark kind={meta.kind} status={meta.status} />
        <Txt size="label" tone="muted">{meta.label}</Txt>
      </View>;
    })}
  </View>;
}
