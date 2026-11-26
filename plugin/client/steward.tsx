import type { RpcOutput } from '@getpaseo/plugin';
import { usePaseo, useRpc } from '@getpaseo/plugin/client';
import { Icon } from '@getpaseo/plugin/client/ui';
import { useMutation, useQuery } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Animated, BackHandler, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';

import { askSteward } from '../shared/models.ts';
import { Action, row, useBoard, Words } from './board-ui.tsx';

type Scope = { projectId?: string; projectTitle?: string };
type Agent = RpcOutput<typeof askSteward>;
type Conversation = { draft: string; agent?: Agent; attempt?: { text: string; key: string } };
const OpenSteward = createContext<(scope?: Scope) => void>(() => {});
export const useOpenSteward = () => useContext(OpenSteward);

export function StewardHost({ children, request, projectId, projectTitle }: Scope & { children: ReactNode; request?: string }) {
  const [scope, select] = useState<Scope>();
  const conversations = useRef(new Map<string, Conversation>());
  const open = useCallback((value: Scope = {}) => {
    const key = value.projectId ?? '';
    if (!conversations.current.has(key)) conversations.current.set(key, { draft: '' });
    select(value);
  }, []);
  const close = useCallback(() => select(undefined), []);
  useEffect(() => { if (request) open({ projectId, projectTitle }); }, [request, projectId, projectTitle, open]);
  return <OpenSteward.Provider value={open}><View style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
    <View aria-hidden={!!scope} importantForAccessibility={scope ? 'no-hide-descendants' : 'auto'}
      pointerEvents={scope ? 'none' : 'auto'} style={{ flex: 1, minHeight: 0, minWidth: 0 }}>{children}</View>
    {scope && <StewardDrawer key={scope.projectId ?? ''} scope={scope} conversation={conversations.current.get(scope.projectId ?? '')!} close={close} />}
  </View></OpenSteward.Provider>;
}

function StewardDrawer({ scope, conversation, close }: { scope: Scope; conversation: Conversation; close(): void }) {
  const { theme: { colors }, navigation } = useBoard();
  const api = usePaseo();
  const create = useRpc(askSteward);
  const input = useRef<TextInput>(null);
  const history = useRef<ScrollView>(null);
  const atEnd = useRef(true);
  const panel = useRef<View>(null);
  const offset = useRef(new Animated.Value(1)).current;
  const [question, setQuestion] = useState(conversation.draft);
  const [agent, setAgent] = useState(conversation.agent);
  const setDraft = (text: string) => { conversation.draft = text; setQuestion(text); };
  const timeline = useQuery({
    queryKey: ['steward-conversation', agent?.serverId, agent?.agentId], enabled: !!agent, retry: false,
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
  const send = useMutation({ mutationFn: async () => {
    const text = question.trim();
    if (conversation.attempt?.text !== text) conversation.attempt = { text, key: 'steward-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) };
    if (agent) {
      const handle = api.agents.ref(agent.agentId);
      await handle.refresh();
      if (handle.status !== 'idle') throw new Error('Wait for Steward to finish this turn before sending another question.');
      await handle.send(text, { messageId: conversation.attempt.key });
      atEnd.current = true;
    } else {
      const created = await create({ question: text, projectId: scope.projectId, requestKey: conversation.attempt.key });
      conversation.agent = created;
      setAgent(created);
    }
    conversation.attempt = undefined;
    setDraft('');
  }, onSuccess: () => { if (agent) void timeline.refetch(); }, retry: false });
  const dismiss = useCallback(() => { if (!send.isPending) close(); }, [send.isPending, close]);
  const onDismiss = useRef(dismiss);
  onDismiss.current = dismiss;
  useEffect(() => {
    const animation = Animated.timing(offset, { toValue: 0, duration: 180, useNativeDriver: Platform.OS !== 'web' });
    animation.start();
    // Web refs expose DOM focus methods. Keep keyboard interaction inside the drawer,
    // including when its parent is the browser's fullscreen element.
    const element = panel.current as unknown as HTMLElement | null;
    const doc = element?.ownerDocument;
    const previous = doc?.activeElement as HTMLElement | null;
    input.current?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onDismiss.current(); }
      if (event.key !== 'Tab' || !element || !doc) return;
      const nodes = Array.from(element.querySelectorAll<HTMLElement>('button,input,textarea,[tabindex="0"]'))
        .filter(el => el.tabIndex >= 0 && !el.matches(':disabled,[aria-disabled="true"]') && el.getClientRects().length);
      const first = nodes[0], last = nodes.at(-1);
      if (!first || !last) return;
      if (!element.contains(doc.activeElement) || (event.shiftKey ? doc.activeElement === first : doc.activeElement === last)) {
        event.preventDefault(); (event.shiftKey ? last : first).focus();
      }
    };
    doc?.addEventListener('keydown', keydown, true);
    const back = Platform.OS === 'android' ? BackHandler.addEventListener('hardwareBackPress', () => { onDismiss.current(); return true; }) : undefined;
    return () => { animation.stop(); back?.remove(); doc?.removeEventListener('keydown', keydown, true); previous?.focus?.(); };
  }, [offset]);
  const suggestions = scope.projectId ? ['What is blocking this project?', 'What changed recently?', 'What should I do next?']
    : ['Which projects need my input?', 'Summarize recent decisions.', 'What should I prioritize today?'];
  return <View style={[StyleSheet.absoluteFill, { zIndex: 10, alignItems: 'flex-end' }]}>
    <Pressable accessible={false} tabIndex={-1} onPress={dismiss} style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.35)' }]} />
    <Animated.View style={{ height: '100%', width: '100%', maxWidth: 440, backgroundColor: colors.surface1, borderLeftWidth: 1,
      borderColor: colors.border, transform: [{ translateX: offset.interpolate({ inputRange: [0, 1], outputRange: [0, 440] }) }] }}>
      <View ref={panel} role="dialog" aria-modal accessibilityViewIsModal accessibilityLabel="Ask Steward" style={{ flex: 1 }}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
          <View style={{ ...row, justifyContent: 'space-between', padding: 14, borderBottomWidth: 1, borderColor: colors.border }}>
            <View style={{ flex: 1 }}><Words tone="heading">Ask Steward</Words><Words tone="muted">{scope.projectTitle ?? scope.projectId ?? 'All projects'}</Words></View>
            <Pressable accessibilityRole="button" accessibilityLabel="Close Steward" disabled={send.isPending} onPress={dismiss} style={{ padding: 8 }}>
              <Icon name="X" size={18} color={colors.foregroundMuted} /></Pressable>
          </View>
          <ScrollView ref={history} keyboardShouldPersistTaps="handled" scrollEventThrottle={100}
            onScroll={({ nativeEvent: e }) => { atEnd.current = e.contentSize.height - e.layoutMeasurement.height - e.contentOffset.y < 72; }}
            onContentSizeChange={() => { if (agent && atEnd.current) history.current?.scrollToEnd({ animated: false }); }} style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 12 }}>
            {!agent ? <><Words tone="muted">Ask about progress, blockers or decisions.</Words>
              {suggestions.map(prompt => <Action key={prompt} label={prompt} selected={prompt === question} disabled={send.isPending} onPress={() => setDraft(prompt)} />)}</> : <>
              {timeline.data?.older && <Words tone="muted">Showing recent messages.</Words>}
              {timeline.data?.messages.map(message => <View key={message.seq} style={{ gap: 3 }}>
                <Words tone={message.role === 'Error' ? 'warning' : 'muted'}>{message.role}</Words><Words>{message.text}</Words></View>)}
              {timeline.isError ? <><Words tone="warning">{timeline.error.message}</Words><Action label="Retry" onPress={() => void timeline.refetch()} /></>
                : timeline.data?.permissions ? <Words tone="warning">Open the conversation to review the permission request.</Words>
                : <Words tone="muted">{timeline.isPending ? 'Loading conversation…' : timeline.data.status === 'running' ? 'Steward is working…' : timeline.data.status === 'idle' ? 'Ready for a follow-up.' : timeline.data.status}</Words>}
              {navigation && <Action label="Open conversation in Paseo" onPress={() => navigation.openAgent(agent)} />}
            </>}
          </ScrollView>
          <View style={{ padding: 14, gap: 8, borderTopWidth: 1, borderColor: colors.border }}>
            <TextInput ref={input} multiline editable={!send.isPending} accessibilityLabel="Your question" placeholder={agent ? 'Ask a follow-up…' : 'Your question…'}
              value={question} onChangeText={setDraft} placeholderTextColor={colors.foregroundMuted}
              style={{ minHeight: 66, maxHeight: 120, textAlignVertical: 'top', padding: 10, color: colors.foreground,
                borderWidth: 1, borderRadius: 8, borderColor: colors.border, backgroundColor: colors.surface0 }} />
            {send.isError && <Words tone="warning">{send.error.message}</Words>}
            <Action primary label={send.isPending ? 'Sending…' : question.trim() || agent ? 'Send question' : 'Get a briefing'}
              disabled={send.isPending || (!!agent && (!question.trim() || timeline.data?.status !== 'idle'))} onPress={() => send.mutate()} />
          </View>
        </KeyboardAvoidingView>
      </View>
    </Animated.View>
  </View>;
}
