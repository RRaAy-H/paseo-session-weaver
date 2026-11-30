import type { PluginClientContext } from '@getpaseo/plugin/client';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { boardAddressRoute } from './board-address.ts';
import { useBoard } from './board-ui.tsx';
import { referenceLabel } from './work-sources.ts';

const types = {
  p_: 'Projects', m_: 'Milestones', t_: 'Tasks', d_: 'Decisions', b_: 'Blockers', q_: 'Questions',
  question: 'Questions', s: 'Conversation sources', event: 'Changes', digest: 'Digests', chunk: 'Excerpts',
} as const;

export function StewardSources({ references, labels, openScreen }: {
  references: string[]; labels: Record<string, string>; openScreen: PluginClientContext['openScreen'];
}) {
  const { theme: { colors } } = useBoard();
  const [selected, select] = useState<string>();
  const groups = new Map<string, string[]>();
  for (const ref of new Set(references)) {
    const prefix = ref.includes(':') ? ref.split(':', 1)[0] : ref.slice(0, 2);
    const type = types[prefix as keyof typeof types];
    if (!type) continue;
    const group = groups.get(type);
    if (group) group.push(ref);
    else groups.set(type, [ref]);
  }
  const entries = [...groups].sort((a, b) => b[1].length - a[1].length);
  const total = entries.reduce((sum, [, group]) => sum + group.length, 0);
  if (total < 6 || entries.length < 2) return null;
  const maximum = entries[0][1].length;
  return <View style={{ backgroundColor: colors.surface1, borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: 12, gap: 2 }}>
    <Text style={{ color: colors.foreground, fontWeight: '600', fontSize: 15, marginBottom: 4 }}>Sources cited · {total}</Text>
    {entries.map(([type, refs]) => <View key={type}>
      <Pressable accessibilityRole="button" accessibilityLabel={type + ', ' + refs.length + (refs.length === 1 ? ' source' : ' sources')}
        accessibilityState={{ expanded: selected === type }} onPress={() => select(current => current === type ? undefined : type)}
        style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36, backgroundColor: pressed ? colors.surface2 : colors.surface1 })}>
        <Text style={{ fontSize: 13, color: colors.foreground, width: '35%', maxWidth: 145 }}>{type}</Text>
        <View style={{ flex: 1, height: 6, borderRadius: 3, backgroundColor: colors.surface2 }}>
          <View style={{ height: 6, borderRadius: 3, width: `${refs.length * 100 / maximum}%`, backgroundColor: colors.accent }} />
        </View>
        <Text style={{ fontSize: 13, color: colors.foreground, fontVariant: ['tabular-nums'] }}>{refs.length}</Text>
        <Text accessibilityElementsHidden importantForAccessibility="no" style={{ color: colors.foregroundMuted }}>{selected === type ? '▾' : '▸'}</Text>
      </Pressable>
      {selected === type && refs.map((ref, i) => {
        const route = boardAddressRoute(ref);
        if (!route) return null;
        const title = labels[ref] || (ref.startsWith('s:') ? referenceLabel(ref) : 'View record ' + (i + 1));
        return <Pressable key={ref} accessibilityRole="link" accessibilityHint={ref} onPress={() => openScreen(route)}
          style={{ minHeight: 36, justifyContent: 'center', paddingHorizontal: 7, paddingVertical: 5 }}>
          <Text style={{ color: colors.accent, fontSize: 14 }}>{title}</Text>
        </Pressable>;
      })}
    </View>)}
  </View>;
}
