import { Icon } from '@getpaseo/plugin/client/ui';
import { useState, type ReactNode } from 'react';
import { Pressable, Text, View, type TextStyle } from 'react-native';

import type { Citation } from './steward-citations.ts';
import { useBoard } from './board-ui.tsx';
import type { AnswerBlock, Inline } from './steward-answer-model.ts';

type Table = Extract<AnswerBlock, { kind: 'table' }>;
type Rich = (parts: Inline, style?: TextStyle, header?: boolean, lines?: number) => ReactNode;

export function StewardTable({ table, wide, rich, sourceLabel, open }: {
  table: Table; wide: boolean; rich: Rich; sourceLabel(c: Citation): string; open(c: Citation): void;
}) {
  const { theme: { colors } } = useBoard();
  const [expandedCell, setExpandedCell] = useState<string>();
  const [openRow, setOpen] = useState<number | null>(0);
  const columns = table.rows.reduce((n, cells) => Math.max(n, cells.length), table.headers.length);
  const grid = wide && columns <= 4;
  const caption: TextStyle = { color: colors.foregroundMuted, fontSize: 12, lineHeight: 17, fontWeight: '600' };
  const rows = table.rows.length ? table.rows : [[]];
  const weight = (i: number) => columns === 3 && i === 1 ? 2 : 1;
  function cellContent(parts: Inline, style: TextStyle, key?: string) {
    const sources = parts.flatMap(s => s.citation ? [s.citation] : []);
    if (!sources.length || parts.some(s => !s.citation && !/^[\s,;，；·]*$/.test(s.text))) {
      const length = parts.reduce((sum, span) => sum + (span.citation ? sourceLabel(span.citation) : span.text).length, 0);
      if (!key || length < 280) return rich(parts, style);
      const expanded = expandedCell === key;
      return <View style={{ gap: 3 }}>
        {rich(parts, style, false, expanded ? undefined : 3)}
        <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpandedCell(expanded ? undefined : key)}
          style={{ alignSelf: 'flex-start', paddingVertical: 5 }}>
          <Text style={{ fontSize: 12, color: colors.accent, fontWeight: '600' }}>{expanded ? 'Show less' : 'Show details'}</Text>
        </Pressable>
      </View>;
    }
    return <View style={{ gap: 4, alignItems: 'flex-start' }}>{sources.map((source, i) =>
      <Pressable key={i} accessibilityRole="link" accessibilityLabel={sourceLabel(source)} accessibilityHint={source.address}
        onPress={() => open(source)} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', maxWidth: '100%', gap: 6,
          paddingHorizontal: 8, paddingVertical: 5, borderRadius: 5, backgroundColor: pressed ? colors.surface1 : colors.surface2 })}>
        <Icon name="Link" size={13} color={colors.foregroundMuted} />
        <Text numberOfLines={2} style={{ flexShrink: 1, color: colors.accent, fontSize: 13, lineHeight: 18 }}>{sourceLabel(source)}</Text>
      </Pressable>)}</View>;
  }
  return <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 10, overflow: 'hidden', backgroundColor: colors.surface1 }}>
    {grid && <View style={{ flexDirection: 'row', backgroundColor: colors.surface2, paddingHorizontal: 14, paddingVertical: 10, gap: 18 }}>
      {Array.from({ length: columns }, (_, i) => <View key={i} style={{ flex: weight(i), minWidth: 0 }}>
        {rich(table.headers[i] ?? [], caption)}
      </View>)}
    </View>}
    {rows.map((cells, index) => {
      const title = cells[0]?.map(span => span.text).join('') || table.headers[0]?.map(span => span.text).join('') || String(index + 1);
      const border = { borderTopWidth: grid || index ? 1 : 0, borderColor: colors.border };
      if (grid) return <View key={index} style={{ ...border, flexDirection: 'row', paddingHorizontal: 14, paddingVertical: 12, gap: 18 }}>
        {Array.from({ length: columns }, (_, i) => <View key={i} style={{ flex: weight(i), minWidth: 0 }}>
          {cellContent(cells[i] ?? [], { fontSize: 14, lineHeight: 21, fontWeight: i === 0 ? '600' : '400' }, i > 0 ? index + ':' + i : undefined)}
        </View>)}
      </View>;
      const expanded = openRow === index;
      const toggle = () => setOpen(current => current === index ? null : index);
      return <View key={index} style={border}>
        <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, backgroundColor: expanded ? colors.surface2 : colors.surface1 }}>
          {cells[0]?.some(span => span.citation) ? <>
            <View style={{ flex: 1, paddingVertical: 10 }}>{rich(cells[0], { fontWeight: '600' })}</View>
            <Pressable accessibilityRole="button" accessibilityLabel={(expanded ? 'Collapse ' : 'Expand ') + title} accessibilityState={{ expanded }}
              onPress={toggle} style={{ padding: 12 }}>
              <Icon name={expanded ? 'ChevronUp' : 'ChevronDown'} size={16} color={colors.foregroundMuted} />
            </Pressable>
          </> : <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ expanded }} onPress={toggle}
            style={{ flex: 1, flexDirection: 'row', alignItems: 'center', minHeight: 46, paddingVertical: 9, gap: 8 }}>
            <View style={{ flex: 1 }}>{rich(cells[0]?.length ? cells[0] : table.headers[0] ?? [], { fontSize: 14, fontWeight: '600', lineHeight: 20 })}</View>
            <Icon name={expanded ? 'ChevronUp' : 'ChevronDown'} size={16} color={colors.foregroundMuted} />
          </Pressable>}

        </View>
        {expanded && <View style={{ paddingHorizontal: 14, paddingVertical: 12, gap: 10 }}>
          {Array.from({ length: columns - 1 }, (_, i) => <View key={i} style={{ gap: 2 }}>
            {!!table.headers[i + 1]?.length && rich(table.headers[i + 1], caption)}
            {!!cells[i + 1]?.length && cellContent(cells[i + 1], { fontSize: 14, lineHeight: 21 })}
          </View>)}
        </View>}
      </View>;
    })}
  </View>;
}
