import type { RpcOutput } from '@getpaseo/plugin';
import { usePaseo, useRpc, type PluginClientContext } from '@getpaseo/plugin/client';
import { Icon } from '@getpaseo/plugin/client/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type Dispatch, type ReactElement, type ReactNode, type SetStateAction } from 'react';
import { BackHandler, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';

import { askSteward } from '../shared/models.ts';
import { BaseNavigationProvider, useBase } from './base/data.ts';
import { StewardAction, StewardAnswer } from './steward-answer.tsx';

const row = { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' } as const;

function Words({ children, tone = 'normal' }: { children: ReactNode; tone?: 'normal' | 'heading' | 'muted' | 'warning' }): ReactElement {
  const { theme: { colors } } = useBase();
  const size = { normal: 15, heading: 18, muted: 13, warning: 14 }[tone];
  return <Text style={{
    color: tone === 'muted' ? colors.foregroundMuted : tone === 'warning' ? colors.statusWarning : colors.foreground,
    fontSize: size, lineHeight: size + 7, fontWeight: tone === 'heading' ? '600' : '400',
  }}>{children}</Text>;
}

type Scope = { projectId?: string; projectTitle?: string };
type Agent = RpcOutput<typeof askSteward>;
type Conversation = { draft: string; agent?: Agent; attempt?: { text: string; key: string }; sending?: boolean; error?: string };
const empty: Conversation = { draft: '' };
const OpenSteward = createContext<(scope?: Scope) => void>(() => {});
export const useOpenSteward = () => useContext(OpenSteward);

type Threads = Record<string, Conversation>;
const ThreadContext = createContext<[Threads, Dispatch<SetStateAction<Threads>>] | null>(null);

export function StewardThreads({ children }: { children: ReactNode }) {
  const state = useState<Threads>({});
  return <ThreadContext.Provider value={state}>{children}</ThreadContext.Provider>;
}

export function StewardHost({ children, request, projectId, projectTitle, active, openSource }: Scope & {
  children: ReactNode; request?: string; active: boolean; openSource: PluginClientContext['openScreen'];
}) {
  const { layout } = useBase();
  const [width, setWidth] = useState(0);
  const [scope, select] = useState<Scope>();
  const [threads, setThreads] = useContext(ThreadContext)!;
  const open = useCallback((value: Scope = {}) => select(value), []);
  useEffect(() => { if (request) open({ projectId, projectTitle }); }, [request, projectId, projectTitle, open]);
  const split = !layout.compact && width >= 920;
  const key = scope?.projectId ?? '';
  const update = (patch: Partial<Conversation>) => setThreads(prior => ({
    ...prior, [key]: { ...(prior[key] ?? empty), ...patch },
  }));
  const close = useCallback(() => select(undefined), []);
  return <OpenSteward.Provider value={open}>
    <View style={{ flex: 1, minHeight: 0, flexDirection: 'row' }} onLayout={e => setWidth(e.nativeEvent.layout.width)}>
      <View style={{ flex: 1, minWidth: 0, minHeight: 0, display: scope && !split ? 'none' : 'flex' }}>{children}</View>
      {scope && <View style={{ width: split ? Math.min(420, Math.round(width * 0.34)) : '100%', minHeight: 0 }}>
        <BaseNavigationProvider openScreen={openSource}><StewardPane key={key} active={active} scope={scope} split={split} conversation={threads[key] ?? empty} update={update} close={close} /></BaseNavigationProvider>
      </View>}
    </View>
  </OpenSteward.Provider>;
}

function StewardPane({ active, scope, split, conversation, update, close }: {
  active: boolean; scope: Scope; split: boolean; conversation: Conversation; update(patch: Partial<Conversation>): void; close(): void;
}) {
  const { theme: { colors }, navigation, openScreen } = useBase();
  const api = usePaseo();
  const create = useRpc(askSteward);
  const cache = useQueryClient();
  const history = useRef<ScrollView>(null);
  const atEnd = useRef(true);
  const panel = useRef<View>(null);
  const input = useRef<TextInput>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const { draft, agent, sending, error } = conversation;

  const timeline = useQuery({
    queryKey: ['steward-conversation', agent?.serverId, agent?.agentId], enabled: active && !!agent, retry: false,
    queryFn: async () => {
      const handle = api.agents.ref(agent!.agentId);
      const page = await handle.timeline.refetch({ direction: 'tail', limit: 64, projection: 'projected' });
      if (page.error) throw new Error(page.error);
      const snapshot = page.agent ?? (await handle.refresh())?.agent;
      return { status: snapshot?.status ?? 'unavailable', permissions: !!snapshot?.pendingPermissions?.length, older: page.hasOlder,
        messages: page.entries.flatMap(({ item, seqStart }) => {
          if (item.type === 'error') return [{ seq: seqStart, role: 'Error', text: item.message }];
          if (item.type === 'assistant_message' || item.type === 'user_message') {
            return [{ seq: seqStart, role: item.type === 'assistant_message' ? 'Steward' : 'You', text: item.text }];
          }
          return [];
        }) };
    }, refetchInterval: q => q.state.data?.status === 'idle' ? 8000 : 2000,
  });

  async function send() {
    if (sending) return;
    const text = draft.trim();
    const attempt = conversation.attempt?.text === text ? conversation.attempt :
      { text, key: 'steward-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) };
    update({ sending: true, error: undefined, attempt });
    try {
      if (agent) {
        const handle = api.agents.ref(agent.agentId);
        await handle.refresh();
        if (handle.status !== 'idle') throw new Error('Wait for Steward to finish this turn before sending another question.');
        await handle.send(text, { messageId: attempt.key });
        atEnd.current = true;
        void cache.invalidateQueries({ queryKey: ['steward-conversation', agent.serverId, agent.agentId] });
        update({ sending: false, draft: '', attempt: undefined });
      } else {
        const created = await create({ question: text, projectId: scope.projectId, requestKey: attempt.key });
        update({ agent: created, sending: false, draft: '', attempt: undefined });
      }
    } catch (err) { update({ sending: false, error: err instanceof Error ? err.message : 'Could not send the question. Try again.' }); }
  }

  const back = useCallback(() => {
    close();
    const previous = previousFocus.current;
    if (previous) requestAnimationFrame(() => { if (previous.isConnected) previous.focus(); });
  }, [close]);
  useEffect(() => {
    if (!active) return;
    const element = panel.current as unknown as HTMLElement | null;
    const doc = element?.ownerDocument;
    previousFocus.current = doc?.activeElement as HTMLElement | null;
    if (doc) element?.focus({ preventScroll: true });
    // Escape inside the conversation should not consume keyboard shortcuts on the board.
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && element?.contains(event.target as Node)) {
        event.preventDefault(); event.stopPropagation(); back();
      }
    };
    element?.addEventListener?.('keydown', keydown);
    const listener = Platform.OS === 'android' ? BackHandler.addEventListener('hardwareBackPress', () => { back(); return true; }) : undefined;
    return () => { element?.removeEventListener?.('keydown', keydown); listener?.remove(); };
  }, [active, back]);

  const suggestions = scope.projectId ? ['What is blocking this project?', 'What changed recently?', 'What should I do next?']
    : ['Which projects need my input?', 'Summarize recent decisions.', 'What should I prioritize today?'];
  const composer = <View style={{ gap: 8 }}>
    <TextInput ref={input} multiline editable={!sending} accessibilityLabel="Your question"
      placeholder={agent ? 'Ask a follow-up…' : scope.projectId ? 'Ask about this project…' : 'Ask about your projects…'}
      value={draft} onChangeText={text => update({ draft: text })}
      placeholderTextColor={colors.foregroundMuted} style={{ minHeight: 76, maxHeight: 128, textAlignVertical: 'top', padding: 11,
        color: colors.foreground, borderWidth: 1, borderRadius: 8, borderColor: colors.border, backgroundColor: colors.surface0 }} />
    {error && <Words tone="warning">{error}</Words>}
    <StewardAction primary label={sending ? 'Sending…' : draft.trim() || agent ? 'Send question' : 'Get a briefing'}
      disabled={sending || (!!agent && (!draft.trim() || timeline.data?.status !== 'idle'))} onPress={() => void send()} />
  </View>;

  return <View ref={panel} role="region" tabIndex={-1} accessibilityLabel="Steward conversation" style={{ flex: 1, minHeight: 0, backgroundColor: colors.surface1,
    borderLeftWidth: split ? 1 : 0, borderColor: colors.border }}>
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
      <View style={{ ...row, paddingHorizontal: 14, minHeight: 52, borderBottomWidth: 1, borderColor: colors.border }}>
        {!split && <Pressable accessibilityRole="button" accessibilityLabel="Back to workspace" onPress={back} style={{ ...row, paddingVertical: 8, paddingRight: 8 }}>
          <Icon name="ArrowLeft" size={16} color={colors.foreground} /><Text style={{ color: colors.foreground }}>Back</Text>
        </Pressable>}
        <View style={{ flex: 1, ...row }}><Icon name="MessageCircle" size={16} color={colors.accent} /><Words tone="heading">Steward</Words></View>
        {split && <Pressable accessibilityRole="button" accessibilityLabel="Close Steward" onPress={back} style={{ padding: 8 }}>
          <Icon name="X" size={17} color={colors.foregroundMuted} /></Pressable>}
      </View>
      <View style={{ ...row, paddingHorizontal: 16, paddingVertical: 9, backgroundColor: colors.surface0 }}>
        <Icon name={scope.projectId ? 'Folder' : 'Layers'} size={14} color={colors.foregroundMuted} />
        <Text numberOfLines={2} style={{ flex: 1, color: colors.foregroundMuted, fontSize: 13 }}>{scope.projectTitle ?? scope.projectId ?? 'All projects'}</Text>
      </View>
      <ScrollView ref={history} keyboardShouldPersistTaps="handled" style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 14 }}
        scrollEventThrottle={100} onScroll={({ nativeEvent: e }) => { atEnd.current = e.contentSize.height - e.layoutMeasurement.height - e.contentOffset.y < 72; }}
        onContentSizeChange={() => { if (agent && atEnd.current) history.current?.scrollToEnd({ animated: false }); }}>
        {!agent ? <>{composer}<View style={{ gap: 2 }}>
          {suggestions.map(prompt => <Pressable key={prompt} accessibilityRole="button" disabled={sending}
            onPress={() => { update({ draft: prompt }); input.current?.focus(); }}
            style={({ pressed }) => ({ ...row, paddingVertical: 8, backgroundColor: pressed ? colors.surface2 : colors.surface1 })}>
            <Icon name="CornerDownRight" size={14} color={colors.foregroundMuted} />
            <Text style={{ flex: 1, color: colors.foreground, fontSize: 14 }}>{prompt}</Text>
          </Pressable>)}</View></> : <>
          {timeline.data?.older && <Words tone="muted">Showing recent messages.</Words>}
          {timeline.data?.messages.map(message => <View key={message.seq} style={{ gap: 4 }}>
            <Words tone={message.role === 'Error' ? 'warning' : 'muted'}>{message.role}</Words>
            {message.role === 'Steward' ? <StewardAnswer text={message.text} openScreen={openScreen} /> : <Words>{message.text}</Words>}
          </View>)}
          {timeline.isError ? <><Words tone="warning">{timeline.error.message}</Words><StewardAction label="Retry" onPress={() => void timeline.refetch()} /></>
            : timeline.data?.permissions ? <Words tone="warning">Open the conversation to review the permission request.</Words>
            : <Words tone="muted">{timeline.isPending ? 'Loading conversation…' : timeline.data.status === 'running' ? 'Steward is working…' : timeline.data.status === 'idle' ? 'Ready for a follow-up.' : timeline.data.status}</Words>}
          {navigation && <StewardAction label="Open conversation in Paseo" onPress={() => navigation.openAgent(agent)} />}
        </>}
      </ScrollView>
      {agent && <View style={{ padding: 14, borderTopWidth: 1, borderColor: colors.border }}>{composer}</View>}
    </KeyboardAvoidingView>
  </View>;
}
