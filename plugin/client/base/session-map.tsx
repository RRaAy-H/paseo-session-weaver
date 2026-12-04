import type { PluginCleanup } from '@getpaseo/plugin';
import {
  useComposers, useRpc,
  type PluginButtonIconProps, type PluginClientContext, type PluginComposer,
} from '@getpaseo/plugin/client';
import { Icon } from '@getpaseo/plugin/client/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Component, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactElement, type ReactNode, type RefObject } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';

import { baseRecord, baseSessionMap } from '../../shared/base.ts';
import { boardSessionMaps } from '../../shared/board-writes.ts';

import { projectRoute, recordRoute, SCREENS } from './address.ts';
import { BaseSurface, useBase, useBaseQuery } from './data.ts';
import { addressLabel } from './record-model.ts';
import { Frame, ScrollTarget, type Chapter, type SessionMap } from './record.tsx';
import {
  buildDirectAnchors, buildTurnAnchors, detectActiveAgentInDom, jumpToTurnInChat,
  observePillVisibility, subscribeActiveAgentDomEvents, type TurnAnchor,
} from './session-chat-jump.ts';
import {
  chapterTopicOf, collectChapterTopics, createWorkspaceAgentTracker, filterChaptersByTopic, followAgents, groupByTurn, liveRoadmapChildren, railDotOpacity, railTitleOpacity, roadmapChildren, shortTurnSpan, turnOf,
  type ChapterTopic, type RoadmapChild, type RoadmapChildKind, type TurnGroup, type WorkspaceAgentTracker,
} from './session-map-model.ts';
import {
  Button, HeaderBar, LinkButton, Loaded, Screen, SESSION_STATE_LABELS, SessionMark, SourceChip, SourceList, Spacer, ToneChip, Txt, useLayout, useUiFont, type SessionState,
} from './ui.tsx';

// The Session map: two clean visual sections beside the conversation:
//   1. Overview section (surface1): stacked editorial Overview summary (+ optional active `/goal` callout).
//   2. Map section (surface0): Legend + 3-level chronological timeline rail:
//        Level 1: Chapters along a recency-faded dot rail (no chevrons; history collapsed, only current expanded).
//        Level 2: High-level LLM-summarized turn headers inside each chapter (history collapsed, only latest expanded).
//        Level 3: Item-level anchors (prompt, output, tool, error, subagent, question) that jump directly in Paseo chat.

const PANEL_ID = 'session-map';
const PILL_ID = 'session-map';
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

/** Swallows missing-provider errors if an older host or test renders without `PluginComposersProvider`. */
class OptionalComposerBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } { return { failed: true }; }
  override render(): ReactNode { return this.state.failed ? null : this.props.children; }
}

/** Subscribes to Paseo's focused agent tab via `useComposers({ focused: true })` and maps it to its `agentId`. */
function FocusedComposerBridge({
  agents,
  resolveByAgent,
  onFocusedAgent,
}: {
  agents: readonly string[];
  resolveByAgent: ((agentId: string) => PluginComposer | undefined) | undefined;
  onFocusedAgent(agentId: string | null): void;
}): null {
  const [focused] = useComposers({ focused: true });
  useEffect(() => {
    if (!focused || !resolveByAgent) {
      onFocusedAgent(null);
      return;
    }
    let matched: string | null = null;
    for (const agentId of agents) {
      if (resolveByAgent(agentId) === focused) {
        matched = agentId;
        break;
      }
    }
    onFocusedAgent(matched);
  }, [focused, agents, resolveByAgent, onFocusedAgent]);
  return null;
}

/** Renders the Map pill icon while registering its mounted anchor + visibility transitions with `tracker`. */
function createTrackedMapIcon(tracker: WorkspaceAgentTracker, fallbackWorkspaceId: string, fallbackAgentId: string) {
  return function TrackedMapIcon(props: PluginButtonIconProps): ReactElement {
    const workspaceId = props.workspaceId || fallbackWorkspaceId;
    const agentId = props.context === 'agent' ? props.agentId : fallbackAgentId;
    const ref = useRef<View>(null);
    useEffect(() => {
      const node = ref.current;
      tracker.setPillElement(workspaceId, agentId, node);
      const stopObserve = Platform.OS === 'web'
        ? observePillVisibility(node, () => tracker.ping())
        : () => {};
      return () => {
        stopObserve();
        tracker.setPillElement(workspaceId, agentId, null);
      };
    }, [workspaceId, agentId]);
    return <View ref={ref} collapsable={false}>
      <Icon name="Map" size={props.size} color={props.color} />
    </View>;
  };
}

/**
 * Registers ONE workspace-scoped Session map panel in the Explorer (never duplicating tabs across agents in the same
 * workspace) plus the composer `Map` pill on every agent. The single Explorer panel automatically follows whichever
 * agent session window is currently active in that workspace.
 */
export function registerSessionMap(
  client: Pick<PluginClientContext, 'addWorkspacePanel' | 'addComposerPill' | 'openPanel' | 'paseo' | 'openScreen' | 'openSettings'> &
    Partial<Pick<PluginClientContext, 'composers'>>,
): PluginCleanup[] {
  const tracker = createWorkspaceAgentTracker();
  const resolveByAgent = client.composers
    ? (agentId: string): PluginComposer | undefined => client.composers!({ agentId })[0]
    : undefined;

  return [
    client.addWorkspacePanel({
      // One Explorer tab per workspace that automatically follows the workspace's active agent session.
      id: PANEL_ID, title: 'Session map', icon: 'Map', locations: ['explorer', 'workspace'],
      Component: (props) => <BaseSurface surface={{ ...props, openScreen: client.openScreen, openSettings: client.openSettings }}>
        <WorkspaceSessionMapPanel workspaceId={props.workspaceId} serverId={props.host.id}
          tracker={tracker} resolveByAgent={resolveByAgent} />
      </BaseSurface>,
    }),
    followAgents(client, PILL_ID, ({ agentId, workspaceId }) => ({
      title: 'Open the session map',
      icon: createTrackedMapIcon(tracker, workspaceId, agentId),
      label: 'Map',
      behavior: {
        kind: 'action',
        onPress: () => {
          tracker.select(workspaceId, agentId);
          client.openPanel(PANEL_ID, { workspaceId, location: 'explorer' });
        },
      },
    }), tracker),
  ];
}

/** Single Explorer Session map panel for a workspace: silently tracks and follows whichever agent tab is active. */
function WorkspaceSessionMapPanel({
  workspaceId,
  serverId,
  tracker,
  resolveByAgent,
}: {
  workspaceId: string;
  serverId: string;
  tracker: WorkspaceAgentTracker;
  resolveByAgent: ((agentId: string) => PluginComposer | undefined) | undefined;
}): ReactElement {
  const panelRef = useRef<View>(null);
  const trackerVersion = useSyncExternalStore(tracker.subscribe, tracker.getVersion, tracker.getVersion);
  const [focusedAgentId, setFocusedAgentId] = useState<string | null>(null);
  const [domTick, setDomTick] = useState(0);

  const agents = useMemo(() => tracker.agentsIn(workspaceId), [tracker, workspaceId, trackerVersion]);
  const handleFocusedAgent = useCallback((agentId: string | null) => {
    setFocusedAgentId((prev) => (prev === agentId ? prev : agentId));
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    return subscribeActiveAgentDomEvents(() => setDomTick((tick) => tick + 1));
  }, []);

  const domAgentId = useMemo(() => {
    if (Platform.OS !== 'web') return null;
    const panelEl = panelRef.current as unknown as HTMLElement | null;
    return detectActiveAgentInDom(agents, tracker.pillElementsIn(workspaceId), panelEl);
  }, [agents, tracker, workspaceId, trackerVersion, domTick]);

  const detectedAgentId = focusedAgentId ?? domAgentId;
  useEffect(() => {
    if (detectedAgentId) tracker.select(workspaceId, detectedAgentId);
  }, [tracker, workspaceId, detectedAgentId]);

  const activeAgentId = tracker.resolveActive(workspaceId, detectedAgentId);
  const agentAnchorElement = activeAgentId ? tracker.getPillElement(workspaceId, activeAgentId) : null;

  return <View ref={panelRef} collapsable={false} style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
    {resolveByAgent && <OptionalComposerBoundary>
      <FocusedComposerBridge agents={agents} resolveByAgent={resolveByAgent} onFocusedAgent={handleFocusedAgent} />
    </OptionalComposerBoundary>}
    {activeAgentId
      ? <SessionMapPanel agentId={activeAgentId} serverId={serverId} panelRef={panelRef} agentAnchorElement={agentAnchorElement} />
      : <Frame top={<View />}><Empty title="No active session" text="Select or start an agent in this workspace to view its Session map." /></Frame>}
  </View>;
}

/** The map of the session that runs in one agent, sitting right beside Paseo's conversation window. */
function SessionMapPanel({
  agentId,
  serverId,
  panelRef,
  agentAnchorElement,
}: {
  agentId: string;
  serverId: string;
  panelRef: RefObject<View | null>;
  agentAnchorElement: unknown;
}): ReactElement {
  const query = useBaseQuery(baseSessionMap, { agentId, serverId });
  const map = query.data && 'value' in query.data && query.data.value !== null ? query.data.value : undefined;
  return <SessionMapView map={map} query={query} inAgentPanel
    panelRef={panelRef} agentAnchorElement={agentAnchorElement}
    onOpen={undefined}
    emptyTitle="Not collected yet"
    emptyText="Session Weaver has no record of this session. It appears here once its first turns are collected from this host." />;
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

function SessionMapView({ map, query, inAgentPanel, panelRef: externalPanelRef, agentAnchorElement, onOpen, emptyTitle, emptyText }: {
  map: SessionMap | undefined;
  query: ReturnType<typeof useBaseQuery<typeof baseSessionMap.input, typeof baseSessionMap.output>>;
  inAgentPanel: boolean;
  panelRef?: RefObject<View | null>;
  agentAnchorElement?: unknown;
  onOpen: (() => void) | undefined;
  emptyTitle: string;
  emptyText: string;
}): ReactElement {
  const ownPanelRef = useRef<View>(null);
  const panelRef = externalPanelRef ?? ownPanelRef;
  const jump = useChatJump(map, panelRef, inAgentPanel, agentAnchorElement);
  const [selectedTopic, setSelectedTopic] = useState<string | null>(null);

  const sessionNodes = map?.nodes ?? [];
  const chapterGroups = map ? map.chapters.map((chapter) => ({ chapter, children: roadmapChildren(chapter, sessionNodes) })) : [];
  const topics = useMemo(() => collectChapterTopics(map?.chapters ?? []), [map?.chapters]);
  const liveChildren = liveRoadmapChildren(sessionNodes);
  const allShown: RoadmapChild[] = [...chapterGroups.flatMap((g) => g.children), ...liveChildren];

  useEffect(() => {
    setSelectedTopic(null);
  }, [map?.session]);

  useEffect(() => {
    if (selectedTopic !== null && !topics.some((topic) => topic.key === selectedTopic)) {
      setSelectedTopic(null);
    }
  }, [selectedTopic, topics]);

  if (!inAgentPanel) {
    return (
      <View ref={externalPanelRef ? undefined : ownPanelRef} collapsable={false} style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
        <Screen bar={<StandaloneHeader map={map} onOpen={onOpen} />}>
          <Loaded query={query}>{(value) => value === null
            ? <Empty title={emptyTitle} text={emptyText} />
            : <StandaloneMapBody key={value.session} map={value} topics={topics} selectedTopic={selectedTopic} onSelectTopic={setSelectedTopic} chapterGroups={chapterGroups} liveChildren={liveChildren} allShown={allShown} jump={jump} />}</Loaded>
        </Screen>
        <JumpBanner jump={jump} />
      </View>
    );
  }

  return <View ref={externalPanelRef ? undefined : ownPanelRef} collapsable={false} style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
    <Frame scrollTopOnPhone top={<Top map={map} topics={topics} totalChapters={chapterGroups.length} selectedTopic={selectedTopic} onSelectTopic={setSelectedTopic} />}>
      <Loaded query={query}>{(value) => value === null
        ? <Empty title={emptyTitle} text={emptyText} />
        : <Roadmap key={value.session} map={value} topics={topics} selectedTopic={selectedTopic} onSelectTopic={setSelectedTopic} showTopicStrip={false} chapterGroups={chapterGroups} liveChildren={liveChildren} allShown={allShown} jump={jump} />}</Loaded>
    </Frame>
    <JumpBanner jump={jump} />
  </View>;
}

/** Unified full-width header bar when Session Map is opened as a standalone dashboard screen. */
function StandaloneHeader({ map, onOpen }: { map: SessionMap | undefined; onOpen: (() => void) | undefined }): ReactElement {
  const { openScreen } = useBase();
  const project = map?.projects[0];
  const back = project
    ? { label: project.title, onPress: () => openScreen(projectRoute(project.id)) }
    : { label: 'Projects', onPress: () => openScreen({ screenId: SCREENS.home }) };
  const state = map && map.bucket !== 'done' ? (map.bucket as SessionState) : undefined;
  const meta = map && (
    <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
      <ToneChip label="Session Map" tone="accent" />
      {state && <SessionMark state={state} />}
      <Txt size="small" tone="muted">
        {map.turns} {map.turns === 1 ? 'turn' : 'turns'} · {map.chapters.length} {map.chapters.length === 1 ? 'chapter' : 'chapters'}
      </Txt>
    </View>
  );
  return (
    <HeaderBar
      back={back}
      title={map?.title ?? 'Session map'}
      meta={meta}
      right={onOpen && <Button kind="primary" label="Open in Paseo ›" onPress={onOpen} />}
    />
  );
}

/** Standalone full-width workspace layout: Map timeline in main column, Overview & session context in side rail. */
function StandaloneMapBody({ map, topics, selectedTopic, onSelectTopic, chapterGroups, liveChildren, allShown, jump }: {
  map: SessionMap;
  topics: readonly ChapterTopic[];
  selectedTopic: string | null;
  onSelectTopic(key: string | null): void;
  chapterGroups: ReadonlyArray<{ chapter: Chapter; children: readonly RoadmapChild[] }>;
  liveChildren: readonly RoadmapChild[];
  allShown: readonly RoadmapChild[];
  jump: JumpController;
}): ReactElement {
  const { openScreen, theme: { colors } } = useBase();
  const isDesktop = useLayout() === 'desktop';
  const activeGoal = map.active_goal ?? null;
  const state = map.bucket === 'done' ? undefined : (map.bucket as SessionState);

  const overviewCard = (
    <View style={{
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 10,
      backgroundColor: colors.surface1,
      paddingHorizontal: isDesktop ? 18 : 14,
      paddingVertical: 14,
      gap: 12,
    }}>
      {map.header ? (
        <OverviewBlock statement={map.header.goal} />
      ) : (
        <View style={{ gap: 4 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <View style={{ width: 2.5, height: 11, borderRadius: 1.5, backgroundColor: colors.accent }} />
            <Txt size="tiny" tone="muted" style={{ fontWeight: '700', letterSpacing: 0.9, textTransform: 'uppercase' }}>Overview</Txt>
          </View>
          <Txt size="row" tone="muted">No overview summary generated yet for this session.</Txt>
        </View>
      )}
      {activeGoal && (
        <View style={{
          paddingVertical: 8, paddingHorizontal: 11, borderRadius: 7,
          borderWidth: 1, borderColor: colors.border,
          backgroundColor: colors.surface0, gap: 5,
        }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <ToneChip label="/goal" tone="accent" />
            <Txt size="tiny" tone="muted" style={{ letterSpacing: 0.4 }}>Active goal</Txt>
          </View>
          <Txt size="row">{activeGoal}</Txt>
        </View>
      )}
      <View style={{
        flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8,
        paddingTop: 10, borderTopWidth: 1, borderColor: colors.border,
      }}>
        {state && <SessionMark state={state} />}
        <Txt size="small" tone="muted">
          {state ? SESSION_STATE_LABELS[state] : 'Done'} · {map.turns} {map.turns === 1 ? 'turn' : 'turns'} · {map.chapters.length} {map.chapters.length === 1 ? 'chapter' : 'chapters'}
        </Txt>
        {map.projects.length > 0 && (
          <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, flexBasis: '100%' }}>
            <Txt size="small" tone="muted">Project</Txt>
            {map.projects.map((project) => (
              <LinkButton key={project.id} label={project.title} onPress={() => openScreen(projectRoute(project.id))} />
            ))}
          </View>
        )}
      </View>
    </View>
  );

  const roadmapCard = (
    <View style={{
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 10,
      backgroundColor: colors.surface1,
      paddingHorizontal: isDesktop ? 18 : 14,
      paddingVertical: 14,
    }}>
      <Roadmap map={map} topics={topics} selectedTopic={selectedTopic} onSelectTopic={onSelectTopic} showTopicStrip chapterGroups={chapterGroups} liveChildren={liveChildren} allShown={allShown} jump={jump} standalone />
    </View>
  );

  if (isDesktop) {
    return (
      <View style={{ width: '100%', flexDirection: 'row', alignItems: 'flex-start', gap: 16 }}>
        <View style={{ flex: 1.5, minWidth: 0 }}>{roadmapCard}</View>
        <View style={{ flex: 0.9, minWidth: 320, maxWidth: 460 }}>{overviewCard}</View>
      </View>
    );
  }

  return (
    <View style={{ width: '100%', gap: 12 }}>
      {overviewCard}
      {roadmapCard}
    </View>
  );
}

function anchorSourceFor(kind: RoadmapChildKind | undefined): TurnAnchor['source'] {
  if (kind === 'user') return 'user';
  if (kind === 'tool' || kind === 'subagent' || kind === 'question') return 'tool';
  return 'assistant';
}

/** Coordinates jumping from a roadmap item straight to that exact item inside the adjacent Paseo conversation window. */
function useChatJump(
  map: SessionMap | undefined,
  panelRef: RefObject<View | null>,
  inAgentPanel: boolean,
  agentAnchorElement?: unknown,
): JumpController {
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

        const outcome = await jumpToTurnInChat({ panelElement, agentAnchorElement, anchors, turnRatio, signal: controller.signal });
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

/**
 * Overview section (top surface1 banner pinned above the Explorer timeline): stacked editorial Overview summary,
 * optional active `/goal` callout, and pinned session-wide topic filter strip so users can grasp all workstreams and
 * jump/filter across long conversations without scrolling back to the top.
 */
function Top({ map, topics, totalChapters, selectedTopic, onSelectTopic }: {
  map: SessionMap | undefined;
  topics: readonly ChapterTopic[];
  totalChapters: number;
  selectedTopic: string | null;
  onSelectTopic(key: string | null): void;
}): ReactElement {
  const { colors } = useBase().theme;
  const hasOverview = Boolean(map?.header);
  const activeGoal = map?.active_goal ?? null;
  const hasTopicStrip = topics.length >= 2;

  if (!hasOverview && !activeGoal && !hasTopicStrip) {
    return <View />;
  }

  return <View style={{ paddingVertical: 11, gap: 8 }}>
    {map?.header && <OverviewBlock statement={map.header.goal} />}
    {activeGoal && <View style={{
      paddingVertical: 7, paddingHorizontal: 10, borderRadius: 7,
      borderWidth: 1, borderColor: colors.border,
      backgroundColor: colors.surface0, gap: 5,
    }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <ToneChip label="/goal" tone="accent" />
        <Txt size="tiny" tone="muted" style={{ letterSpacing: 0.4 }}>Active goal</Txt>
      </View>
      <Txt size="row">{activeGoal}</Txt>
    </View>}
    {hasTopicStrip && (
      <View style={{ paddingTop: hasOverview || activeGoal ? 2 : 0 }}>
        <TopicFilterStrip topics={topics} totalChapters={totalChapters} selectedKey={selectedTopic} onSelect={onSelectTopic} />
      </View>
    )}
  </View>;
}

/** Stacked editorial Overview block: crisp tracked eyebrow + right-aligned source count + full-width wrapped text. */
function OverviewBlock({ statement }: { statement: SessionMap['chapters'][number]['asked'] }): ReactElement {
  const { colors } = useBase().theme;
  const [isOpen, setOpen] = useState(false);
  return <View style={{ gap: 5 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <View style={{ width: 2.5, height: 11, borderRadius: 1.5, backgroundColor: colors.accent }} />
      <Txt size="tiny" tone="muted" style={{ fontWeight: '700', letterSpacing: 0.9, textTransform: 'uppercase' }}>Overview</Txt>
      <Spacer />
      {statement.sources.length > 0 && <SourceChip count={statement.sources.length} isOpen={isOpen} onPress={() => setOpen(!isOpen)} />}
    </View>
    <Txt size="body" style={{ fontWeight: '500' }}>
      {statement.text}
    </Txt>
    {isOpen && <View style={{ marginTop: 2 }}>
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

/** Crisp role icon for each Level-3 item anchor: prompt, output, tool, error, subagent, question, or fallback dot. */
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

/** Compact turn-range jump button on a Level-1 chapter row, kept as a sibling of the chapter toggle. */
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

/**
 * Compact topic tag pill with a high-distinction dot, subtle translucent fill, and crisp border that stays legible
 * across both light and dark Paseo themes. Optionally interactive for 1-click topic filtering.
 */
function ChapterTagPill({
  label,
  color,
  count,
  isSelected = false,
  opacity = 1,
  onPress,
}: {
  label: string;
  color: string;
  count?: number;
  isSelected?: boolean;
  opacity?: number;
  onPress?: () => void;
}): ReactElement {
  const { colors } = useBase().theme;
  const { base, fontFamily } = useUiFont();
  const [isHovered, setHovered] = useState(false);
  const textSize = Math.max(10.5, base - 2.5);
  const lineHeight = Math.round(textSize * 1.36);
  const active = isSelected || isHovered;
  const body = (
    <View style={{
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4.5,
      flexShrink: 1,
      maxWidth: '100%',
      paddingVertical: 1.5,
      paddingHorizontal: 7,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: active ? color : `${color}48`,
      backgroundColor: isSelected ? `${color}28` : isHovered ? `${color}20` : `${color}14`,
      opacity,
    }}>
      <View style={{ width: 5.5, height: 5.5, borderRadius: 3, backgroundColor: color, flexShrink: 0 }} />
      <Text numberOfLines={1} style={{
        fontSize: textSize,
        lineHeight,
        fontFamily,
        fontWeight: isSelected ? '600' : '500',
        color: colors.foreground,
        flexShrink: 1,
      }}>{label}</Text>
      {count !== undefined && (
        <Text numberOfLines={1} style={{
          fontSize: Math.max(10, textSize - 0.5),
          lineHeight,
          fontFamily,
          color: colors.foregroundMuted,
          fontVariant: ['tabular-nums'],
        }}>{count}</Text>
      )}
    </View>
  );
  if (!onPress) return body;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: isSelected }}
      accessibilityLabel={isSelected ? `Clear ${label} filter` : `Filter map by ${label}`}
      hitSlop={4}
      onPress={onPress}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={({ pressed }) => ({ flexShrink: 1, maxWidth: '100%', opacity: pressed ? 0.72 : 1 })}
    >
      {body}
    </Pressable>
  );
}

/** Session-wide topic overview & 1-click filter bar shown whenever a session spans 2 or more workstream topics. */
function TopicFilterStrip({
  topics,
  totalChapters,
  selectedKey,
  onSelect,
}: {
  topics: readonly ChapterTopic[];
  totalChapters: number;
  selectedKey: string | null;
  onSelect(key: string | null): void;
}): ReactElement | null {
  const { colors } = useBase().theme;
  const { base, fontFamily } = useUiFont();
  const [allHovered, setAllHovered] = useState(false);
  if (topics.length < 2) return null;
  const allSelected = selectedKey === null;
  const textSize = Math.max(10.5, base - 2.5);
  const lineHeight = Math.round(textSize * 1.36);

  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 5 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected: allSelected }}
        accessibilityLabel={`Show all ${totalChapters} chapters`}
        hitSlop={4}
        onPress={() => onSelect(null)}
        onHoverIn={() => setAllHovered(true)}
        onHoverOut={() => setAllHovered(false)}
        style={({ pressed }) => ({
          flexDirection: 'row',
          alignItems: 'center',
          gap: 4,
          paddingVertical: 1.5,
          paddingHorizontal: 7,
          borderRadius: 999,
          borderWidth: 1,
          borderColor: allSelected ? colors.accent : allHovered ? colors.foregroundMuted : colors.border,
          backgroundColor: allSelected ? colors.surface2 : 'transparent',
          opacity: pressed ? 0.72 : 1,
        })}
      >
        <Text numberOfLines={1} style={{
          fontSize: textSize,
          lineHeight,
          fontFamily,
          fontWeight: allSelected ? '600' : '500',
          color: allSelected ? colors.foreground : colors.foregroundMuted,
        }}>All</Text>
        <Text numberOfLines={1} style={{
          fontSize: Math.max(10, textSize - 0.5),
          lineHeight,
          fontFamily,
          color: colors.foregroundMuted,
          fontVariant: ['tabular-nums'],
        }}>{totalChapters}</Text>
      </Pressable>
      {topics.map((topic) => (
        <ChapterTagPill
          key={topic.key}
          label={topic.label}
          color={topic.color}
          count={topic.count}
          isSelected={selectedKey === topic.key}
          onPress={() => onSelect(selectedKey === topic.key ? null : topic.key)}
        />
      ))}
    </View>
  );
}

/**
 * Map section (surface0): starts with the Map header + Topic filter strip + Legend, followed by the 3-level timeline:
 *   Level 1: Chapters along a recency-graded timeline rail (two-row eyebrow + full-width title when tagged).
 *   Level 2: LLM-summarized turn headers inside each chapter (history collapsed, only current turn expanded by default).
 *   Level 3: Item-level anchors that jump directly inside Paseo's conversation window.
 */
function Roadmap({ map, topics, selectedTopic, onSelectTopic, showTopicStrip = true, chapterGroups, liveChildren, allShown, jump, standalone = false }: {
  map: SessionMap;
  topics: readonly ChapterTopic[];
  selectedTopic: string | null;
  onSelectTopic(key: string | null): void;
  showTopicStrip?: boolean;
  chapterGroups: ReadonlyArray<{ chapter: Chapter; children: readonly RoadmapChild[] }>;
  liveChildren: readonly RoadmapChild[];
  allShown: readonly RoadmapChild[];
  jump: JumpController;
  standalone?: boolean;
}): ReactElement {
  const { host, openSettings, theme: { colors } } = useBase();
  const cache = useQueryClient();
  const sessionMaps = useRpc(boardSessionMaps);
  const [expandedChapters, setExpandedChapters] = useState<Record<string, boolean>>({});
  const [expandedTurns, setExpandedTurns] = useState<Record<string, boolean>>({});
  const [reweaveNote, setReweaveNote] = useState<'weaving' | 'paused' | null>(null);
  const [reweaveHover, setReweaveHover] = useState(false);

  const hasUntaggedChapters = useMemo(() => map.chapters.some((chapter) => !chapter.tag), [map.chapters]);
  const canFilterTopics = topics.length >= 2;

  useEffect(() => {
    if (reweaveNote === 'weaving' && map.chapters.length > 0 && !hasUntaggedChapters) {
      setReweaveNote(null);
    }
  }, [reweaveNote, map.chapters.length, hasUntaggedChapters]);

  useEffect(() => {
    if (reweaveNote !== 'weaving') return;
    const timer = setInterval(() => {
      void cache.invalidateQueries({ queryKey: ['task-base', host.id, 'session-map'] });
    }, 3_500);
    return () => clearInterval(timer);
  }, [reweaveNote, cache, host.id]);

  const reweave = useMutation({
    mutationFn: () => sessionMaps({ action: 'reweave', session: map.session }),
    onSuccess(result) {
      onSelectTopic(null);
      setReweaveNote(result.weavingMode === 'paused' ? 'paused' : 'weaving');
      void cache.invalidateQueries({ queryKey: ['task-base', host.id, 'session-map'] });
    },
  });

  if (chapterGroups.length === 0 && liveChildren.length === 0) {
    if (reweaveNote === 'weaving') {
      return <Empty title="Weaving session map…" text="Building fresh chapters with topic tags for this session. They appear here automatically as soon as weaving completes." />;
    }
    return <Empty title="No map yet" text={`This session has ${map.turns} ${map.turns === 1 ? 'turn' : 'turns'}. Its map is written once they have been summarised; sessions from before maps existed are queued from settings.`}
      action={<Button label="Open settings" kind="line" onPress={() => openSettings('projects')} />} />;
  }

  const visibleChapterGroups = filterChaptersByTopic(chapterGroups, selectedTopic);
  const isTopicFiltered = selectedTopic !== null;
  const turnHeaders = map.turn_headers ?? [];
  const hasLiveSection = liveChildren.length > 0 && !isTopicFiltered;
  const totalTimelineNodes = visibleChapterGroups.length + (hasLiveSection ? 1 : 0);
  const currentChapterKey = hasLiveSection
    ? 'live'
    : visibleChapterGroups.length > 0
      ? `chapter/${visibleChapterGroups[visibleChapterGroups.length - 1]!.chapter.position}`
      : '';

  // Default-open turn: only the very latest turn inside the current/latest Level-1 node.
  const latestChildren = hasLiveSection
    ? liveChildren
    : visibleChapterGroups.length > 0
      ? visibleChapterGroups[visibleChapterGroups.length - 1]!.children
      : [];
  const latestTurnGroups = groupByTurn(latestChildren, turnHeaders);
  const defaultOpenTurnKey = latestTurnGroups.length > 0
    ? `${currentChapterKey}/${latestTurnGroups[latestTurnGroups.length - 1]!.key}`
    : undefined;

  const isChapterOpen = (key: string): boolean => expandedChapters[key] ?? (key === currentChapterKey);
  const toggleChapter = (key: string): void => setExpandedChapters((prev) => ({ ...prev, [key]: !(prev[key] ?? (key === currentChapterKey)) }));

  const isTurnOpen = (fullKey: string): boolean => expandedTurns[fullKey] ?? (fullKey === defaultOpenTurnKey);
  const toggleTurn = (fullKey: string): void => setExpandedTurns((prev) => ({ ...prev, [fullKey]: !(prev[fullKey] ?? (fullKey === defaultOpenTurnKey)) }));
  const toggleTopic = (key: string): void => onSelectTopic(selectedTopic === key ? null : key);

  return <View style={{ paddingTop: standalone ? 0 : 10 }}>
    <View style={{ gap: 7, marginBottom: 12 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <View style={{ width: 2.5, height: 11, borderRadius: 1.5, backgroundColor: colors.accent }} />
        <Txt size="tiny" tone="muted" style={{ fontWeight: '700', letterSpacing: 0.9, textTransform: 'uppercase' }}>Map</Txt>
        <Spacer />
        {map.chapters.length > 0 && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={hasUntaggedChapters ? 'Re-weave map to add topic tags' : 'Re-weave session map'}
            disabled={reweave.isPending || reweaveNote === 'weaving'}
            onPress={() => reweave.mutate()}
            onHoverIn={() => setReweaveHover(true)}
            onHoverOut={() => setReweaveHover(false)}
            hitSlop={6}
            style={({ pressed }) => ({
              flexDirection: 'row',
              alignItems: 'center',
              gap: 4,
              paddingVertical: 1.5,
              paddingHorizontal: 6,
              borderRadius: 5,
              backgroundColor: reweaveHover ? colors.surface2 : 'transparent',
              opacity: reweave.isPending || reweaveNote === 'weaving' ? 0.55 : pressed ? 0.72 : 1,
            })}
          >
            <Icon name="RefreshCw" size={11} color={reweaveHover || hasUntaggedChapters ? colors.accent : colors.foregroundMuted} />
            <Txt size="label" tone={reweaveHover || hasUntaggedChapters ? 'accent' : 'muted'}>
              {reweave.isPending || reweaveNote === 'weaving' ? 'Weaving…' : hasUntaggedChapters ? 'Add tags' : 'Re-weave'}
            </Txt>
          </Pressable>
        )}
      </View>
      {reweaveNote === 'paused' && (
        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
          <Txt size="label" tone="warning">Queued — context weaving is paused.</Txt>
          <LinkButton label="Resume in Settings" onPress={() => openSettings('projects')} />
        </View>
      )}
      {reweaveNote === 'weaving' && (
        <Txt size="label" tone="muted">Weaving fresh chapters with topic tags…</Txt>
      )}
      {reweave.isError && (
        <Txt size="label" tone="warning">{reweave.error.message}</Txt>
      )}
      {showTopicStrip && (
        <TopicFilterStrip topics={topics} totalChapters={chapterGroups.length} selectedKey={selectedTopic} onSelect={onSelectTopic} />
      )}
      <RoadmapLegend items={allShown} />
    </View>
    {visibleChapterGroups.map(({ chapter, children }, index) => {
      const chapterKey = `chapter/${chapter.position}`;
      const isLast = !hasLiveSection && index === visibleChapterGroups.length - 1;
      const isCurrentNode = chapterKey === currentChapterKey;
      const rawDotOpacity = railDotOpacity(index, totalTimelineNodes);
      const rawTitleOpacity = railTitleOpacity(index, totalTimelineNodes);
      const dotOpacity = isTopicFiltered ? Math.max(rawDotOpacity, 0.88) : rawDotOpacity;
      const titleOpacity = isTopicFiltered ? Math.max(rawTitleOpacity, 0.94) : rawTitleOpacity;
      const topic = chapterTopicOf(chapter.tag, topics);
      const node = <ChapterNode key={chapter.position} chapter={chapter} topic={topic} canFilterTopics={canFilterTopics}
        isTopicSelected={topic !== undefined && selectedTopic === topic.key} onToggleTopic={toggleTopic}
        chapterKey={chapterKey}
        turnGroups={groupByTurn(children, turnHeaders)}
        isFirst={index === 0} isLast={isLast} isCurrent={isCurrentNode} dotOpacity={dotOpacity} titleOpacity={titleOpacity}
        isOpen={isChapterOpen(chapterKey)} onToggle={() => toggleChapter(chapterKey)}
        isTurnOpen={isTurnOpen} onToggleTurn={toggleTurn}
        jump={jump} standalone={standalone} />;
      return isLast ? <ScrollTarget key={chapter.position}>{node}</ScrollTarget> : node;
    })}
    {hasLiveSection && <ScrollTarget>
      <LiveChapterNode turnGroups={groupByTurn(liveChildren, turnHeaders)} isFirst={visibleChapterGroups.length === 0}
        isOpen={isChapterOpen('live')} onToggle={() => toggleChapter('live')}
        isTurnOpen={isTurnOpen} onToggleTurn={toggleTurn}
        jump={jump} standalone={standalone} />
    </ScrollTarget>}
  </View>;
}

/**
 * Vertical timeline rail beside a Level-1 node: current dot is accented at full opacity; historical dots use
 * `colors.foreground` faded smoothly from near (darker/crisper) to far (lighter/softer) via `dotOpacity`.
 */
function Rail({ isFirst, isLast, isCurrent, dotOpacity, surfaceBg }: {
  isFirst: boolean; isLast: boolean; isCurrent: boolean; dotOpacity: number; surfaceBg: string;
}): ReactElement {
  const { colors } = useBase().theme;
  const dotTop = isCurrent ? 11 : 7;
  const dotCenter = isCurrent ? 16 : 11;
  return <View style={{ width: 14, flexShrink: 0 }}>
    <View style={{
      position: 'absolute', left: 5.75, width: 2.5, top: isFirst ? dotCenter : 0,
      backgroundColor: isCurrent ? colors.accent : colors.border,
      ...(isLast ? { height: isFirst ? 0 : dotCenter } : { bottom: 0 }),
    }} />
    {!isCurrent && <View style={{
      position: 'absolute', left: 3, top: dotTop, width: 8, height: 8, borderRadius: 4, backgroundColor: surfaceBg,
    }} />}
    <View style={isCurrent
      ? { position: 'absolute', left: 2, top: dotTop, width: 10, height: 10, borderRadius: 5, backgroundColor: colors.accent }
      : { position: 'absolute', left: 3, top: dotTop, width: 8, height: 8, borderRadius: 4, backgroundColor: colors.foreground, opacity: dotOpacity }} />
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

/** Level-3 item anchor inside an expanded turn: icon + concise summary + direct jump into Paseo chat. */
function RoadmapItem({ child, jump }: { child: RoadmapChild; jump: JumpController }): ReactElement {
  const { colors } = useBase().theme;
  const [isHovered, setHovered] = useState(false);
  const isLocating = jump.locatingKey === child.key;
  const isLocated = jump.locatedKey === child.key;
  const role = childRoleLabel(child);
  const marker = isLocating ? '…' : isLocated ? '✓' : '›';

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
      paddingVertical: 4, paddingHorizontal: 6, marginHorizontal: -4, borderRadius: 6,
      backgroundColor: isHovered || isLocating || isLocated ? colors.surface2 : 'transparent',
      opacity: pressed ? 0.72 : 1,
    })}>
    <View style={{ marginTop: 3 }}><NodeMark kind={child.kind} status={child.status} /></View>
    <Txt size="row" lines={2} style={{ flex: 1, minWidth: 0 }}>{child.text}</Txt>
    <Txt size="small" tone={isHovered || isLocating || isLocated ? 'accent' : 'muted'} lines={1} style={{ flexShrink: 0, paddingTop: 1 }}>
      {marker}
    </Txt>
  </Pressable>;
}

/** Level-2 turn header inside a chapter: expands on press to reveal that turn's Level-3 item anchors. */
function TurnNode({ group, isOpen, onToggle, jump }: {
  group: TurnGroup;
  isOpen: boolean;
  onToggle(): void;
  jump: JumpController;
}): ReactElement {
  const { colors } = useBase().theme;
  const [isHovered, setHovered] = useState(false);

  return <View style={{ marginBottom: isOpen ? 3 : 1 }}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: isOpen }}
      accessibilityLabel={`Turn ${group.turn}: ${group.title}`} onPress={onToggle}
      onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
      style={({ pressed }) => ({
        flexDirection: 'row', alignItems: 'center', gap: 6,
        paddingVertical: 4, paddingHorizontal: 6, marginHorizontal: -6, borderRadius: 6,
        backgroundColor: isHovered ? colors.surface2 : 'transparent',
        opacity: pressed ? 0.75 : 1,
      })}>
      <Txt size="small" tone="muted" style={{ width: 9 }}>{isOpen ? '▾' : '▸'}</Txt>
      <Txt size="small" tone={isOpen ? 'accent' : 'muted'} isBold={isOpen} style={{ flexShrink: 0 }}>t{group.turn}</Txt>
      <Txt size="row" lines={1} isBold={isOpen} style={{ flex: 1, minWidth: 0 }}>{group.title}</Txt>
      {!isOpen && <Txt size="small" tone="muted" style={{ flexShrink: 0 }}>{group.items.length}</Txt>}
    </Pressable>

    {isOpen && <View style={{
      marginLeft: 4, marginTop: 2, paddingLeft: 11, borderLeftWidth: 1, borderLeftColor: colors.border, gap: 1,
    }}>
      {group.items.map((child) => <RoadmapItem key={child.key} child={child} jump={jump} />)}
    </View>}
  </View>;
}

/**
 * Level-1 chapter node on the roadmap rail. When a session-scoped topic tag is present, renders a two-row layout:
 *   Row 1 (eyebrow): chapter number + color-coded topic pill + optional `open` chip + right-aligned turn-span jump.
 *   Row 2 (title): full-width chapter headline so narrow side panels never crush titles into awkward wraps.
 * Legacy untagged chapters keep the compact single-row layout cleanly.
 */
function ChapterNode({
  chapter, topic, canFilterTopics, isTopicSelected, onToggleTopic, chapterKey, turnGroups, isFirst, isLast, isCurrent, dotOpacity, titleOpacity, isOpen, onToggle, isTurnOpen, onToggleTurn, jump, standalone = false,
}: {
  chapter: Chapter;
  topic: ChapterTopic | undefined;
  canFilterTopics: boolean;
  isTopicSelected: boolean;
  onToggleTopic(key: string): void;
  chapterKey: string;
  turnGroups: readonly TurnGroup[];
  isFirst: boolean;
  isLast: boolean;
  isCurrent: boolean;
  dotOpacity: number;
  titleOpacity: number;
  isOpen: boolean;
  onToggle(): void;
  isTurnOpen(fullKey: string): boolean;
  onToggleTurn(fullKey: string): void;
  jump: JumpController;
  standalone?: boolean;
}): ReactElement {
  const { colors } = useBase().theme;
  const [isHovered, setHovered] = useState(false);
  const turnsLabel = shortTurnSpan(chapter.first_turn, chapter.last_turn);
  const isLocating = jump.locatingKey === chapterKey;
  const isLocated = jump.locatedKey === chapterKey;
  const chapterSuffix = isLocating ? ' …' : isLocated ? ' ✓' : ' ›';
  const firstChild = turnGroups[0]?.items[0];
  const hasChildren = turnGroups.length > 0;
  const effectiveTitleOpacity = isCurrent ? 1 : (isOpen || isHovered) ? Math.max(titleOpacity, 0.92) : titleOpacity;
  const positionOpacity = isCurrent ? 1 : Math.min(1, effectiveTitleOpacity + 0.12);
  const tagOpacity = isCurrent || isOpen || isHovered || isTopicSelected ? 1 : Math.max(0.68, titleOpacity + 0.14);

  const jumpButton = (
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
  );

  return <View style={{ flexDirection: 'row', columnGap: 10 }}>
    <Rail isFirst={isFirst} isLast={isLast} isCurrent={isCurrent} dotOpacity={dotOpacity} surfaceBg={standalone ? colors.surface1 : colors.surface0} />
    <View style={[{ flex: 1, minWidth: 0, paddingBottom: isLast ? 4 : topic ? 13 : 11 }, isCurrent && {
      paddingTop: 8, paddingHorizontal: 10, paddingBottom: 8, marginTop: -3, marginBottom: 6,
      borderWidth: 1, borderColor: colors.accent, borderRadius: 8, backgroundColor: standalone ? colors.surface0 : colors.surface1,
    }]}>
      {topic ? (
        <View style={{ gap: 3 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Txt size="small" tone="muted" style={{ flexShrink: 0, opacity: positionOpacity }}>{chapter.position}</Txt>
            <ChapterTagPill
              label={topic.label}
              color={topic.color}
              isSelected={isTopicSelected}
              opacity={tagOpacity}
              onPress={canFilterTopics ? () => onToggleTopic(topic.key) : undefined}
            />
            {!chapter.closed && <ToneChip label="open" tone="accent" />}
            <Spacer />
            {jumpButton}
          </View>
          {hasChildren ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: isOpen }}
              accessibilityLabel={`Chapter ${chapter.position}, ${topic.label}: ${chapter.title}`}
              onPress={onToggle}
              onHoverIn={() => setHovered(true)}
              onHoverOut={() => setHovered(false)}
              style={({ pressed }) => ({
                paddingVertical: 1.5,
                paddingHorizontal: 4,
                marginHorizontal: -4,
                borderRadius: 5,
                backgroundColor: isHovered ? colors.surface2 : 'transparent',
                opacity: pressed ? 0.75 : 1,
              })}
            >
              <Txt size="row" isBold lines={2} style={{ opacity: effectiveTitleOpacity }}>{chapter.title}</Txt>
            </Pressable>
          ) : (
            <Txt size="row" isBold lines={2} style={{ opacity: effectiveTitleOpacity }}>{chapter.title}</Txt>
          )}
        </View>
      ) : (
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 6 }}>
          {hasChildren ? <Pressable accessibilityRole="button" accessibilityState={{ expanded: isOpen }}
            accessibilityLabel={`Chapter ${chapter.position}: ${chapter.title}`} onPress={onToggle}
            onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
            style={({ pressed }) => ({
              flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'flex-start', gap: 6,
              paddingVertical: 1, paddingHorizontal: 4, marginHorizontal: -4, borderRadius: 5,
              backgroundColor: isHovered ? colors.surface2 : 'transparent',
              opacity: pressed ? 0.75 : 1,
            })}>
            <Txt size="row" tone="muted" style={{ flexShrink: 0, opacity: positionOpacity }}>{chapter.position}</Txt>
            <Txt size="row" isBold lines={2} style={{ flex: 1, minWidth: 0, opacity: effectiveTitleOpacity }}>{chapter.title}</Txt>
            {!chapter.closed && <ToneChip label="open" tone="accent" />}
          </Pressable> : <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'flex-start', gap: 6 }}>
            <Txt size="row" tone="muted" style={{ flexShrink: 0, opacity: positionOpacity }}>{chapter.position}</Txt>
            <Txt size="row" isBold lines={2} style={{ flex: 1, minWidth: 0, opacity: effectiveTitleOpacity }}>{chapter.title}</Txt>
            {!chapter.closed && <ToneChip label="open" tone="accent" />}
          </View>}
          {jumpButton}
        </View>
      )}

      {isOpen && hasChildren && <View style={{
        marginLeft: topic ? 6 : 14, marginTop: 5, gap: 2,
      }}>
        {turnGroups.map((group) => {
          const fullKey = `${chapterKey}/${group.key}`;
          return <TurnNode key={fullKey} group={group} isOpen={isTurnOpen(fullKey)} onToggle={() => onToggleTurn(fullKey)} jump={jump} />;
        })}
      </View>}
    </View>
  </View>;
}

/** Live unmapped turns arriving after the last closed chapter, immediately jumpable without waiting for summarisation. */
function LiveChapterNode({ turnGroups, isFirst, isOpen, onToggle, isTurnOpen, onToggleTurn, jump, standalone = false }: {
  turnGroups: readonly TurnGroup[];
  isFirst: boolean;
  isOpen: boolean;
  onToggle(): void;
  isTurnOpen(fullKey: string): boolean;
  onToggleTurn(fullKey: string): void;
  jump: JumpController;
  standalone?: boolean;
}): ReactElement {
  const { colors } = useBase().theme;
  const firstTurn = turnGroups[0]!.turn;
  const lastTurn = turnGroups[turnGroups.length - 1]!.turn;
  const span = firstTurn === lastTurn ? `t${firstTurn}` : `t${firstTurn}–${lastTurn}`;
  return <View style={{ flexDirection: 'row', columnGap: 10 }}>
    <Rail isFirst={isFirst} isLast isCurrent dotOpacity={1} surfaceBg={standalone ? colors.surface1 : colors.surface0} />
    <View style={{
      flex: 1, minWidth: 0, paddingTop: 8, paddingHorizontal: 10, paddingBottom: 8, marginTop: -3, marginBottom: 6,
      borderWidth: 1, borderColor: colors.accent, borderRadius: 8, backgroundColor: standalone ? colors.surface0 : colors.surface1,
    }}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: isOpen }}
        accessibilityLabel="Latest turns" onPress={onToggle}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Txt size="row" isBold style={{ flex: 1, minWidth: 0 }}>Latest turns</Txt>
        <ToneChip label="live" tone="accent" />
        <Txt size="small" tone="muted">{span}</Txt>
      </Pressable>
      {isOpen && <View style={{ marginLeft: 10, marginTop: 5, gap: 2 }}>
        {turnGroups.map((group) => {
          const fullKey = `live/${group.key}`;
          return <TurnNode key={fullKey} group={group} isOpen={isTurnOpen(fullKey)} onToggle={() => onToggleTurn(fullKey)} jump={jump} />;
        })}
      </View>}
    </View>
  </View>;
}

/** Compact one-line legend placed below Overview and above the timeline, showing only node kinds in this session. */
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
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 4 }}>
    {active.map((key) => {
      const meta = LEGEND_META[key];
      return <View key={key} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
        <NodeMark kind={meta.kind} status={meta.status} />
        <Txt size="label" tone="muted">{meta.label}</Txt>
      </View>;
    })}
  </View>;
}
