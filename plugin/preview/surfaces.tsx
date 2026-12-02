import type { PluginClientContext, PluginScreenProps } from '@getpaseo/plugin/client';
import { Icon } from '@getpaseo/plugin/client/ui';
import { useEffect, useState, useSyncExternalStore, type ReactElement } from 'react';
import { Pressable, ScrollView, Text, useWindowDimensions, View } from 'react-native';

import { useBaseQuery } from '../client/base/data.ts';
import { AreaSettings, SessionMapSettings } from '../client/base/settings.tsx';
import { SettingsLook, settingsLook } from '../client/settings-look.tsx';
import { baseHome, baseSessionMap, baseSessions } from '../shared/base.ts';

import type { FakeBase } from './fake-base.ts';

// What Paseo draws around the plugin's agent surfaces, in the preview: a conversation with its composer, the pills
// the plugin put on it, and the panel a pill opens beside it (over it, where the window is narrow). Paseo's own parts
// are stand-ins, drawn plainly; only the pill's label and the panel are the plugin's.

type Panel = Parameters<PluginClientContext['addAgentPanel']>[0];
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

/** The part of Paseo's client the Session map registers with, and the screen that shows what it registered. */
export function createAgentHost(agents: Promise<Agent[]>) {
  const panels = new Map<string, Panel>();
  const pills = new Map<string, Pill[]>();
  const opened = new Map<string, string>();
  const listeners = new Set<() => void>();
  let version = 0;
  const changed = (): void => {
    version += 1;
    for (const listener of listeners) listener();
  };
  const client: Pick<PluginClientContext, 'addAgentPanel' | 'addComposerPill' | 'openPanel' | 'paseo'> = {
    addAgentPanel(panel) {
      panels.set(panel.id, panel);
      return () => void panels.delete(panel.id);
    },
    addComposerPill(pill) {
      pills.set(pill.agentId, [...(pills.get(pill.agentId) ?? []), pill]);
      changed();
      return { update() {}, remove() { pills.set(pill.agentId, pills.get(pill.agentId)!.filter((each) => each !== pill)); changed(); } };
    },
    openPanel(id, { agentId }) {
      opened.set(agentId!, id);
      changed();
    },
    // Only what following the agent list uses: one snapshot, no updates.
    paseo: { agents: { list: async () => ({ subscription: { subscribe(observer: { snapshot(snapshot: unknown): void }) {
      void agents.then((list) => observer.snapshot({ entries: list.map(({ agentId, workspaceId }) => ({ agent: { id: agentId, workspaceId } })) }));
      return () => {};
    } } }) } } as unknown as PluginClientContext['paseo'],
  };

  function Screen(props: PluginScreenProps): ReactElement {
    const { params, theme: { colors }, layout } = props;
    useSyncExternalStore((listener) => { listeners.add(listener); return () => void listeners.delete(listener); }, () => version);
    const [directory, setDirectory] = useState<Agent[]>([]);
    const [width, setWidth] = useState(0);
    // Paseo gives a workspace the window's height, and the panel scrolls inside it; the bare page would grow instead.
    const { height } = useWindowDimensions();
    useEffect(() => void agents.then(setDirectory), []);
    const agent = directory.find((each) => each.agentId === params.agent);
    if (!agent) {
      return <ScrollView style={{ flex: 1, backgroundColor: colors.surface0 }} contentContainerStyle={{ padding: 16, gap: 6 }}>
        <Text style={{ color: colors.foreground, fontWeight: '600' }}>Pick an agent (p.agent)</Text>
        {directory.map((each) => <Pressable key={each.agentId} onPress={() => props.navigation?.openAgent({ agentId: each.agentId })}>
          <Text style={{ color: colors.foregroundMuted }}>{each.agentId} · {each.title}</Text>
        </Pressable>)}
      </ScrollView>;
    }
    const panel = opened.has(agent.agentId) ? panels.get(opened.get(agent.agentId)!) : undefined;
    const isSideBySide = width >= SIDE_BY_SIDE_MIN_WIDTH;
    const drawn = panel && <View style={{ width: isSideBySide ? PANEL_WIDTH : undefined, flex: isSideBySide ? undefined : 1, minHeight: 0, borderLeftWidth: isSideBySide ? 1 : 0, borderColor: colors.border }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 6, paddingHorizontal: 10, borderBottomWidth: 1, borderColor: colors.border }}>
        <Icon name={String(panel.icon)} size={13} color={colors.foregroundMuted} />
        <Text style={{ color: colors.foreground, fontSize: 12, flex: 1 }}>{String(panel.title)}</Text>
        <Pressable accessibilityLabel="Close panel" onPress={() => { opened.delete(agent.agentId); changed(); }}><Text style={{ color: colors.foregroundMuted }}>×</Text></Pressable>
      </View>
      {/* Paseo gives a panel the host its agent runs on. */}
      <panel.Component {...props} host={{ ...props.host, id: agent.serverId }} workspaceId={agent.workspaceId} params={{ agentId: agent.agentId }} revision={1} tab={TAB} context="agent"
        agentId={agent.agentId} />
    </View>;
    return <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={{ flex: 1, flexDirection: 'row', minHeight: 0, maxHeight: height, backgroundColor: colors.surface0 }}>
      {(isSideBySide || !panel) && <Conversation agent={agent} pills={pills.get(agent.agentId) ?? []} isPanelOpen={opened.has(agent.agentId)} isCompact={layout.compact} colors={colors} />}
      {drawn}
    </View>;
  }
  return { client, Screen };
}

/** Paseo's conversation, drawn as the mockup draws it: the turns that hold a key moment, and the composer with its pills. */
function Conversation({ agent, pills, isPanelOpen, isCompact, colors }: {
  agent: Agent; pills: Pill[]; isPanelOpen: boolean; isCompact: boolean; colors: PluginScreenProps['theme']['colors'];
}): ReactElement {
  const map = useBaseQuery(baseSessionMap, { agentId: agent.agentId, serverId: agent.serverId });
  const value = map.data && 'value' in map.data ? map.data.value : null;
  const moments = value ? value.chapters.flatMap((chapter) => chapter.key_moments) : [];
  return <View style={{ flex: 1, minWidth: 0 }}>
    <View style={{ paddingVertical: 10, paddingHorizontal: 16, borderBottomWidth: 1, borderColor: colors.border }}>
      <Text style={{ color: colors.foreground, fontWeight: '600', fontSize: 14 }}>{agent.title}</Text>
      <Text style={{ color: colors.foregroundMuted, fontSize: 11.5 }}>Paseo’s conversation, drawn by the preview{value ? ` · turn ${value.turns}` : ''}</Text>
    </View>
    <ScrollView testID="agent-chat-scroll" style={{ flex: 1 }} contentContainerStyle={{ paddingVertical: 6, paddingHorizontal: 16 }}>
      {moments.map((moment, index) => <View key={`${moment.turn}-${index}`} style={{ paddingVertical: 18, borderBottomWidth: 1, borderColor: colors.border, gap: 4 }}>
        <Text style={{ color: colors.foreground, fontWeight: '600', fontSize: 12.5 }}>Turn {moment.turn.split('#')[1]}</Text>
        <Text style={{ color: colors.foreground, fontSize: 13 }}><Text style={{ color: colors.foregroundMuted }}>Agent  </Text>{moment.text}</Text>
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
          const { behavior } = pill.button;
          return <Pressable key={pill.id} accessibilityRole="button" accessibilityLabel={String(pill.button.title)} onPress={() => void (behavior.kind === 'action' && behavior.onPress())}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 2, paddingHorizontal: 10, borderRadius: 12, borderWidth: 1,
              borderColor: isOn ? colors.accent : colors.border, backgroundColor: isOn ? colors.accent : 'transparent' }}>
            <Icon name={String(pill.button.icon)} size={12} color={isOn ? colors.accentForeground : colors.foregroundMuted} />
            <Text style={{ color: isOn ? colors.accentForeground : colors.foregroundMuted, fontSize: 12 }}>{String(pill.button.label ?? pill.button.title)}</Text>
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
