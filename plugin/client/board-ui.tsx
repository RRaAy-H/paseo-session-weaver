import type { PluginRpcContract, SubscriptionEvent } from '@getpaseo/plugin';
import { useRpc, useSubscription, type PluginClientContext, type PluginHostProps, type PluginSurfaceProps } from '@getpaseo/plugin/client';
import { useQuery, useQueryClient, type QueryFilters, type UseQueryResult } from '@tanstack/react-query';
import { createContext, useContext, useState, type ReactElement, type ReactNode } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import type { z } from 'zod';

import { localTime, preciseTime } from '../../src/shared/board-time.ts';
import { boardChanges, boardOverview } from '../shared/board.ts';

type BoardNavigation = Pick<PluginClientContext, 'openScreen' | 'openSettings'>;
type Surface = PluginHostProps & BoardNavigation & Pick<PluginSurfaceProps, 'navigation'>;
const BoardContext = createContext<Surface | null>(null);
export const useBoard = (): Surface => useContext(BoardContext)!;

export function BoardNavigationProvider({ openScreen, children }: Pick<BoardNavigation, 'openScreen'> & { children: ReactNode }) {
  const surface = useBoard();
  const openSettings = (id: string) => id === 'collection' ? openScreen({ screenId: 'settings' }) : surface.openSettings(id);
  return <BoardContext.Provider value={{ ...surface, openScreen, openSettings }}>{children}</BoardContext.Provider>;
}

const affected: Record<Exclude<SubscriptionEvent<typeof boardChanges>, 'ready'>, readonly string[]> = {
  events: ['overview', 'projects', 'project', 'workspace', 'search', 'session', 'questions', 'merge.read'],
  sessions: ['overview', 'projects', 'project', 'workspace', 'session', 'turn', 'item', 'search', 'evidence', 'merge.read', 'directory'],
  questions: ['overview', 'projects', 'project', 'workspace', 'questions'],
  status: ['merge.read', 'overview', 'session', 'turn', 'item', 'search', 'evidence'],
};
export function BoardSurface({ surface, children }: { surface: Surface; children: ReactNode }): ReactElement {
  const cache = useQueryClient();
  useSubscription(boardChanges, {}, change => {
    const matching: QueryFilters = { queryKey: ['task-board', surface.host.id],
      predicate: q => change === 'ready' || affected[change].includes(String(q.queryKey[2])) };
    // Even a first read can be in flight with an older snapshot when the last preview notification arrives.
    void cache.cancelQueries(matching).then(() => cache.invalidateQueries(matching, { cancelRefetch: false }));
  });
  return <BoardContext.Provider value={surface}>{children}</BoardContext.Provider>;
}

export function useBoardQuery<I extends z.ZodType, O extends z.ZodType>(
  contract: PluginRpcContract<I, O>, input: Parameters<ReturnType<typeof useRpc<I, O>>>[0], isEnabled = true,
): UseQueryResult<z.output<O>> {
  const rpc = useRpc(contract);
  const { host } = useBoard();
  return useQuery({ queryKey: ['task-board', host.id, contract.name.slice('board.'.length), input],
    queryFn: () => rpc(input), enabled: isEnabled, staleTime: Infinity, retry: false });
}

export function Words({ children, tone = 'normal' }: { children: ReactNode; tone?: 'normal' | 'title' | 'heading' | 'muted' | 'warning' }): ReactElement {
  const { theme: { colors } } = useBoard();
  const size = { normal: 15, title: 25, heading: 18, muted: 13, warning: 14 }[tone];
  return <Text style={{ color: tone === 'muted' ? colors.foregroundMuted : tone === 'warning' ? colors.statusWarning : colors.foreground,
    fontSize: size, lineHeight: size + 7, fontWeight: tone === 'heading' || tone === 'title' ? '600' : '400' }}>{children}</Text>;
}
export function Action({ label, onPress, selected = false, disabled = false, primary = false }: { primary?: boolean; disabled?: boolean; label: string; onPress(): void; selected?: boolean }): ReactElement {
  const { theme: { colors } } = useBoard();
  return <Pressable accessibilityRole="button" accessibilityState={{ selected, disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => ({ opacity: disabled ? 0.45 : pressed ? 0.75 : 1, maxWidth: '100%', alignSelf: 'flex-start', borderRadius: 6, paddingHorizontal: 10, paddingVertical: 9, backgroundColor: selected || primary ? colors.accent : colors.surface2 })}>
    <Text style={{ color: selected || primary ? colors.accentForeground : colors.foreground, fontSize: 14 }}>{label}</Text>
  </Pressable>;
}
export function Tabs<T extends string>({ options, value, change, counts }: { counts?: Partial<Record<T, number>>; options: readonly T[]; value: T; change(tab: NoInfer<T>): void }) {
  const { theme: { colors } } = useBoard();
  return <View accessibilityRole="tablist" style={{ ...row, gap: 2 }}>{options.map(tab =>
    <Pressable key={tab} accessibilityRole="tab" accessibilityLabel={tab} accessibilityState={{ selected: value === tab }} onPress={() => change(tab)}
      style={{ paddingHorizontal: 9, paddingVertical: 10, borderBottomWidth: 2, borderColor: value === tab ? colors.accent : colors.border }}>
      <Text style={{ fontSize: 14, fontWeight: value === tab ? '600' : '400', color: value === tab ? colors.foreground : colors.foregroundMuted }}>{tab}{counts?.[tab] ? `  ${counts[tab]}` : ''}</Text>
    </Pressable>)}</View>;
}
export function Card({ children }: { children: ReactNode }): ReactElement {
  const { theme: { colors } } = useBoard();
  return <View style={{ gap: 6, padding: 14, borderWidth: 1, borderColor: colors.border, borderRadius: 9, backgroundColor: colors.surface1 }}>{children}</View>;
}
export function Page({ children }: { children: ReactNode }): ReactElement {
  const { layout, theme } = useBoard();
  return <ScrollView style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
    contentContainerStyle={{ alignSelf: 'center', width: '100%', maxWidth: 1040, padding: layout.compact ? 14 : 30, gap: 16 }}>
    {children}
    <CoverageNote />
  </ScrollView>;
}

export function CoverageNote(): ReactElement {
  const overview = useBoardQuery(boardOverview, {});
  if (!overview.data || !('value' in overview.data)) return <></>;
  const { overview: status, excluded, machines, contentGaps, incomplete } = overview.data.value;
  const warnings = [
    !machines.length && 'No hosts selected', excluded > 0 && excluded + ' hosts excluded',
    status.sources.length > 0 && status.sources.length + ' sources unavailable',
    contentGaps > 0 && contentGaps + ' timeline gaps', incomplete > 0 && incomplete + ' observations pending',
    status.undigested > 0 && status.undigested + ' sessions awaiting digests', status.refusals > 0 && status.refusals + ' refused digest windows',
  ].filter(Boolean);
  return <>{warnings.length > 0 && <Words tone="warning">Coverage · {warnings.join(' · ')}</Words>}</>;
}

export function Read<V>({ query, children }: { query: UseQueryResult<{ value: V } | { reason: string }>; children(value: V): ReactNode }): ReactElement {
  const { openSettings } = useBoard();
  if (query.isError) return <Card><Words tone="warning">{query.error.message}</Words><Action label="Retry" onPress={() => void query.refetch()} /></Card>;
  if (!query.data) return <Words tone="muted">Loading…</Words>;
  if ('reason' in query.data) return <Card><Words tone="heading">Center unavailable</Words><Words>{query.data.reason}</Words>
    <Action label="Open settings" onPress={() => openSettings('collection')} /></Card>;
  return <>{children(query.data.value)}</>;
}
export function BoardTime({ at, prefix = '', suffix = '', empty = 'Unknown time' }: { at: string | null; prefix?: string; suffix?: string; empty?: string }): ReactElement {
  const [expanded, setExpanded] = useState(false);
  const [hovered, setHovered] = useState(false);
  if (!at) return <Words tone="muted">{prefix}{empty}{suffix}</Words>;
  const full = preciseTime(at);
  return <Pressable accessibilityRole="button" accessibilityLabel={prefix + full + suffix} accessibilityState={{ expanded: expanded || hovered }}
    style={{ alignSelf: 'flex-start' }} onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)} onPress={() => setExpanded(!expanded)}>
    <Words tone="muted">{prefix}{expanded || hovered ? full : localTime(at)}{suffix}</Words>
  </Pressable>;
}

export function Provenance({ actor, at, checked, prefix = '' }: { actor: string; at: string | null; checked?: string | null; prefix?: string }): ReactElement {
  return <BoardTime at={checked ?? at} prefix={prefix + (actor === 'user' || checked ? 'Confirmed' : 'Inferred') + ' · as of '} suffix={checked ? ' · Verified' : ''} />;
}
export function openAddress(openScreen: BoardNavigation['openScreen'], address: string, project?: string | null): void {
  if (!address.startsWith('s:')) {
    openScreen({ screenId: 'project', params: { id: project ?? address } });
    return;
  }
  const [session, ordinal] = address.split('#');
  if (!ordinal) openScreen({ screenId: 'session', params: { address: session } });
  else openScreen({ screenId: 'turn', params: { address: session + '#' + ordinal.split('.')[0], ...(ordinal.includes('.') ? { item: address } : {}) } });
}
export const row = { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' } as const;
