import type { PluginClientContext, PluginComposer, PluginScreenProps } from '@getpaseo/plugin/client';
import { PluginComposersProvider, type PluginComposersSource } from '@getpaseo/plugin/client/host';
import { Icon } from '@getpaseo/plugin/client/ui';
import { useEffect, useState, useSyncExternalStore, type ReactElement } from 'react';
import { Pressable, ScrollView, Text, useWindowDimensions, View } from 'react-native';

import { useBaseQuery } from '../client/base/data.ts';
import { AreaSettings, SessionMapSettings } from '../client/base/settings.tsx';
import { SettingsLook, settingsLook } from '../client/settings-look.tsx';
import { baseHome, baseSessionMap, baseSessions } from '../shared/base.ts';

import type { FakeBase } from './fake-base.ts';

// What Paseo draws around the plugin's agent surfaces, in the preview: a workspace with its agent tabs, the active
// conversation with its composer and pills, and the single workspace Explorer panel that automatically follows the
// active agent tab (over it, where the window is narrow). Paseo's own parts are stand-ins, drawn plainly.

type Panel = Extract<Parameters<PluginClientContext['addWorkspacePanel']>[0], { context?: 'workspace' }>;
type Pill = Parameters<PluginClientContext['addComposerPill']>[0];
/** An agent as Paseo's agent list gives it; `serverId` is the host it runs on, which its Session map is read by. */
export type Agent = { agentId: string; serverId: string; workspaceId: string; title: string };

/** Beside it, the conversation is at least this wide; below, the panel covers it as the Explorer does on a phone. */
const SIDE_BY_SIDE_MIN_WIDTH = 800;
const PANEL_WIDTH = 420;
const TAB = { setModified() {}, state: undefined, setState() {} };

/** Every agent the fake base knows a Paseo agent for, as Paseo's agent list would give it. */
export async function fixtureAgents(fake: FakeBase): Promise<Agent[]> {
  const home = await fake.invoke(baseHome.name, { language: 'en' }) as { value: { lines: Array<{ project_id: string }> } };
  const lists = await Promise.all([...home.value.lines.map((line) => line.project_id), undefined].map(async (project) => {
    const rows = await fake.invoke(baseSessions.name, project === undefined ? {} : { project }) as { value: Array<{ title: string; agent: { agentId: string; serverId: string } | null }> };
    return rows.value.flatMap((row) => (row.agent ? [{ ...row.agent, workspaceId: 'workspace-' + (project ?? 'none'), title: row.title }] : []));
  }));
  // Paseo lists an agent as soon as it starts; the collector has not seen this one yet.
  return [...lists.flat(), { agentId: 'agent-new', serverId: 'preview-host', workspaceId: 'workspace-none', title: 'A session started a moment ago' }];
}

function stubComposer(agentId: string): PluginComposer {
  return {
    context: 'agent',
    prompt: '',
    attachments: [],
    agent: { provider: 'claude', model: null, mode: null, thinking: null, options: {}, metadata: { previewAgentId: agentId } },
    setPrompt() {},
    insertText() {},
    async focus() {},
    addAttachment() {},
    removeAttachment() {},
    async setProvider() {},
    async setModel() {},
    async setMode() {},
    async setThinking() {},
    async setOptions() {},
    async setMetadata() {},
  };
}

/** The part of Paseo's client the Session map registers with, and the screen that shows what it registered. */
export function createAgentHost(agents: Promise<Agent[]>) {
  const panels = new Map<string, Panel>();
  const pills = new Map<string, Pill[]>();
  // Explorer panel state is workspace-scoped, matching Paseo's real workspace Explorer sidebar.
  const opened = new Map<string, string>();
  const composerCache = new Map<string, PluginComposer>();
  const composerResultCache = new Map<string, readonly PluginComposer[]>();
  const EMPTY_COMPOSERS: readonly PluginComposer[] = [];
  let focusedAgentId: string | null = null;
  const focusListeners = new Set<() => void>();
  const listeners = new Set<() => void>();
  let version = 0;
  const changed = (): void => {
    version += 1;
    for (const listener of listeners) listener();
  };
  const getComposerList = (agentId: string): readonly PluginComposer[] => {
    let list = composerResultCache.get(agentId);
    if (!list) {
      const composer = composerCache.get(agentId) ?? stubComposer(agentId);
      composerCache.set(agentId, composer);
      list = [composer];
      composerResultCache.set(agentId, list);
    }
    return list;
  };
  const setFocusedAgent = (agentId: string | null): void => {
    if (focusedAgentId === agentId) return;
    focusedAgentId = agentId;
    for (const listener of [...focusListeners]) listener();
  };
  const composersSource: PluginComposersSource = {
    subscribe(_selector, listener) {
      focusListeners.add(listener);
      return () => { focusListeners.delete(listener); };
    },
    resolve(selector) {
      if ('agentId' in selector) return getComposerList(selector.agentId);
      return focusedAgentId ? getComposerList(focusedAgentId) : EMPTY_COMPOSERS;
    },
  };

  const client: Pick<PluginClientContext, 'addWorkspacePanel' | 'addComposerPill' | 'openPanel' | 'paseo' | 'composers'> = {
    addWorkspacePanel(panel) {
      if (panel.context !== 'agent') panels.set(panel.id, panel);
      return () => void panels.delete(panel.id);
    },
    addComposerPill(pill) {
      pills.set(pill.agentId, [...(pills.get(pill.agentId) ?? []), pill]);
      changed();
      return { update() {}, remove() { pills.set(pill.agentId, pills.get(pill.agentId)!.filter((each) => each !== pill)); changed(); } };
    },
    openPanel(id, { workspaceId }) {
      opened.set(workspaceId, id);
      changed();
    },
    composers(selector) {
      return composersSource.resolve(selector);
    },
    // Only what following the agent list uses: one snapshot, no updates.
    paseo: { agents: { list: async () => ({ subscription: { subscribe(observer: { snapshot(snapshot: unknown): void }) {
      void agents.then((list) => observer.snapshot({ entries: list.map(({ agentId, workspaceId }) => ({ agent: { id: agentId, workspaceId } })) }));
      return () => {};
    } } }) } } as unknown as PluginClientContext['paseo'],
  };

  function Screen(props: PluginScreenProps): ReactElement {
    const { params, theme, layout } = props;
    const { colors } = theme;
    useSyncExternalStore((listener) => { listeners.add(listener); return () => void listeners.delete(listener); }, () => version);
    const [directory, setDirectory] = useState<Agent[]>([]);
    const [activeAgentId, setActiveAgentId] = useState<string | undefined>(params.agent);
    const [width, setWidth] = useState(0);
    // Paseo gives a workspace the window's height, and the panel scrolls inside it; the bare page would grow instead.
    const { height } = useWindowDimensions();
    useEffect(() => void agents.then(setDirectory), []);
    useEffect(() => setActiveAgentId(params.agent), [params.agent]);
    const agent = directory.find((each) => each.agentId === activeAgentId) ?? directory.find((each) => each.agentId === params.agent);
    useEffect(() => {
      setFocusedAgent(agent?.agentId ?? null);
      return () => setFocusedAgent(null);
    }, [agent?.agentId]);

    if (!agent) {
      return <ScrollView style={{ flex: 1, backgroundColor: colors.surface0 }} contentContainerStyle={{ padding: 16, gap: 6 }}>
        <Text style={{ color: colors.foreground, fontWeight: '600' }}>Pick an agent (p.agent)</Text>
        {directory.map((each) => <Pressable key={each.agentId} onPress={() => props.navigation?.openAgent({ agentId: each.agentId })}>
          <Text style={{ color: colors.foregroundMuted }}>{each.agentId} · {each.title}</Text>
        </Pressable>)}
      </ScrollView>;
    }
    const siblings = directory.filter((each) => each.workspaceId === agent.workspaceId);
    const panel = opened.has(agent.workspaceId) ? panels.get(opened.get(agent.workspaceId)!) : undefined;
    const isSideBySide = width >= SIDE_BY_SIDE_MIN_WIDTH;
    const drawn = panel && <View style={{ width: isSideBySide ? PANEL_WIDTH : undefined, flex: isSideBySide ? undefined : 1, minHeight: 0, borderLeftWidth: isSideBySide ? 1 : 0, borderColor: colors.border }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 6, paddingHorizontal: 10, borderBottomWidth: 1, borderColor: colors.border }}>
        <Icon name={String(panel.icon)} size={13} color={colors.foregroundMuted} />
        <Text style={{ color: colors.foreground, fontSize: 12, flex: 1 }}>{String(panel.title)}</Text>
        <Pressable accessibilityLabel="Close panel" onPress={() => { opened.delete(agent.workspaceId); changed(); }}><Text style={{ color: colors.foregroundMuted }}>×</Text></Pressable>
      </View>
      {/* Paseo gives a workspace panel the host and workspaceId; the panel follows whichever agent tab is active. */}
      <panel.Component {...props} host={{ ...props.host, id: agent.serverId }} workspaceId={agent.workspaceId} params={{}} revision={1} tab={TAB} context="workspace" />
    </View>;
    return <PluginComposersProvider source={composersSource}>
      <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={{ flex: 1, flexDirection: 'row', minHeight: 0, maxHeight: height, backgroundColor: colors.surface0 }}>
        {(isSideBySide || !panel) && <Conversation agent={agent} siblings={siblings} onSelectAgent={(nextId) => setActiveAgentId(nextId)}
          pills={pills.get(agent.agentId) ?? []} isPanelOpen={opened.has(agent.workspaceId)} isCompact={layout.compact} host={props.host} theme={theme} layout={layout} />}
        {drawn}
      </View>
    </PluginComposersProvider>;
  }
  return { client, Screen };
}

/** Paseo's conversation, drawn as the mockup draws it: workspace agent tabs, the turns that hold a key moment, and the composer with its pills. */
function Conversation({ agent, siblings, onSelectAgent, pills, isPanelOpen, isCompact, host, theme, layout }: {
  agent: Agent;
  siblings: readonly Agent[];
  onSelectAgent(agentId: string): void;
  pills: Pill[];
  isPanelOpen: boolean;
  isCompact: boolean;
  host: PluginScreenProps['host'];
  theme: PluginScreenProps['theme'];
  layout: PluginScreenProps['layout'];
}): ReactElement {
  const { colors } = theme;
  const map = useBaseQuery(baseSessionMap, { agentId: agent.agentId, serverId: agent.serverId });
  const value = map.data && 'value' in map.data ? map.data.value : null;
  const nodes = value?.nodes ?? [];
  return <View style={{ flex: 1, minWidth: 0 }}>
    {siblings.length > 1 && <View style={{ flexDirection: 'row', gap: 4, paddingVertical: 6, paddingHorizontal: 12, borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }}>
      {siblings.map((sibling) => {
        const isActive = sibling.agentId === agent.agentId;
        return <Pressable key={sibling.agentId} accessibilityRole="tab" accessibilityLabel={`Agent tab: ${sibling.title}`} onPress={() => onSelectAgent(sibling.agentId)}
          style={{ paddingVertical: 4, paddingHorizontal: 10, borderRadius: 6, backgroundColor: isActive ? colors.surface0 : 'transparent', borderWidth: 1, borderColor: isActive ? colors.border : 'transparent' }}>
          <Text numberOfLines={1} style={{ color: isActive ? colors.foreground : colors.foregroundMuted, fontSize: 12, fontWeight: isActive ? '600' : '400' }}>{sibling.title}</Text>
        </Pressable>;
      })}
    </View>}
    <View style={{ paddingVertical: 10, paddingHorizontal: 16, borderBottomWidth: 1, borderColor: colors.border }}>
      <Text style={{ color: colors.foreground, fontWeight: '600', fontSize: 14 }}>{agent.title}</Text>
      <Text style={{ color: colors.foregroundMuted, fontSize: 11.5 }}>Paseo’s conversation, drawn by the preview{value ? ` · turn ${value.turns}` : ''}</Text>
    </View>
    <ScrollView testID="agent-chat-scroll" style={{ flex: 1 }} contentContainerStyle={{ paddingVertical: 6, paddingHorizontal: 16 }}>
      {nodes.map((node) => <View key={node.key} style={{ paddingVertical: 16, borderBottomWidth: 1, borderColor: colors.border, gap: 4 }}>
        <Text style={{ color: colors.foreground, fontWeight: '600', fontSize: 12.5 }}>Turn {node.turn}</Text>
        <Text style={{ color: colors.foreground, fontSize: 13 }}>
          <Text style={{ color: colors.foregroundMuted }}>{node.kind === 'user' ? 'You  ' : 'Agent  '}</Text>
          {node.text}
        </Text>
      </View>)}
    </ScrollView>
    <View style={{ paddingVertical: 10, paddingHorizontal: isCompact ? 12 : 16, gap: 8, borderTopWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }}>
      <View style={{ paddingVertical: 9, paddingHorizontal: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 8, backgroundColor: colors.surface0 }}>
        <Text style={{ color: colors.foregroundMuted }}>Message the agent…</Text>
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
        {['Tasks · 3', 'Subagents · 2'].map((label) => <View key={label} style={{ paddingVertical: 2, paddingHorizontal: 10, borderRadius: 12, borderWidth: 1, borderColor: colors.border }}>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{label}</Text>
        </View>)}
        {pills.map((pill) => {
          const isOn = isPanelOpen;
          const { behavior, icon } = pill.button;
          const iconColor = isOn ? colors.accentForeground : colors.foregroundMuted;
          const IconComponent = typeof icon === 'function' ? icon : null;
          return <Pressable key={pill.id} accessibilityRole="button" accessibilityLabel={String(pill.button.title)} onPress={() => void (behavior.kind === 'action' && behavior.onPress())}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 2, paddingHorizontal: 10, borderRadius: 12, borderWidth: 1,
              borderColor: isOn ? colors.accent : colors.border, backgroundColor: isOn ? colors.accent : 'transparent' }}>
            {IconComponent
              ? <IconComponent context="agent" workspaceId={agent.workspaceId} agentId={agent.agentId} size={12} color={iconColor} host={host} theme={theme} layout={layout} />
              : <Icon name={String(icon)} size={12} color={iconColor} />}
            <Text style={{ color: iconColor, fontSize: 12 }}>{String(pill.button.label ?? pill.button.title)}</Text>
          </Pressable>;
        })}
      </View>
    </View>
  </View>;
}

/** The settings screen's Projects tab, in the settings screen's look, without the rest of that screen. */
export function SettingsStandIn({ theme, layout, host }: PluginScreenProps): ReactElement {
  const [width, setWidth] = useState(0);
  const isWide = !layout.compact && width >= 960;
  return <ScrollView onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
    contentContainerStyle={{ paddingHorizontal: layout.compact ? 12 : 16, paddingVertical: 16, gap: 12 }}>
    <SettingsLook.Provider value={settingsLook(theme, layout.compact)}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>Projects · Name the areas Home switches between, and summarise sessions that have no map yet.</Text>
      <View style={{ flexDirection: isWide ? 'row' : 'column', gap: isWide ? 24 : 12 }}>
        <View style={{ flex: isWide ? 1 : undefined, minWidth: 0 }}><AreaSettings hostId={host.id} /></View>
        <View style={{ width: isWide ? '44%' : undefined, minWidth: 0 }}><SessionMapSettings hostId={host.id} /></View>
      </View>
    </SettingsLook.Provider>
  </ScrollView>;
}
