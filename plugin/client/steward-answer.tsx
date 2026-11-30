import { useRpc, type PluginClientContext } from '@getpaseo/plugin/client';
import { useQueries } from '@tanstack/react-query';
import { Fragment, useMemo, useState } from 'react';
import { Platform, Pressable, Text, View, type TextStyle } from 'react-native';

import { boardCitationLabels } from '../shared/board.ts';
import { Action, Card, useBoard } from './board-ui.tsx';
import { parseStewardAnswer, rawCitation, type AnswerBlock, type Inline } from './steward-answer-model.ts';
import type { Citation } from './steward-citations.ts';
import { StewardSources } from './steward-sources.tsx';

type OpenScreen = PluginClientContext['openScreen'];
const mono = Platform.OS === 'ios' ? 'Menlo' : 'monospace';

export function StewardAnswer({ text, openScreen }: { text: string; openScreen: OpenScreen }) {
  const { host, theme: { colors } } = useBoard();
  const [original, setOriginal] = useState(false);
  const model = useMemo(() => parseStewardAnswer(text), [text]);
  const read = useRpc(boardCitationLabels);
  const titles = useQueries({ queries: model.batches.map(refs => ({
    queryKey: ['task-board', host.id, boardCitationLabels.name.slice('board.'.length), { refs }],
    queryFn: () => read({ refs }), staleTime: 60_000, retry: false, enabled: !original,
  })) });
  const labels: Record<string, string> = { ...model.namedLabels };
  for (const { data } of titles) if (data && 'value' in data) Object.assign(labels, data.value);

  const body: TextStyle = { color: colors.foreground, fontSize: 15, lineHeight: 22 };
  const caption: TextStyle = { color: colors.foregroundMuted, fontSize: 12, lineHeight: 18, fontWeight: '500' };
  const sourceLabel = (citation: Citation) => rawCitation(citation) ? labels[citation.address] || citation.text : citation.text;
  const rich = (parts: Inline, style?: TextStyle, header = false) =>
    <Text accessibilityRole={header ? 'header' : undefined} style={[body, style]}>{parts.map((part, i) => {
      const font: TextStyle | undefined = part.style === 'strong' ? { fontWeight: '700' } : part.style === 'code' ? { fontFamily: mono } : undefined;
      if (!part.citation) return font ? <Text key={i} style={font}>{part.text}</Text> : part.text;
      const citation = part.citation;
      const label = sourceLabel(citation);
      return <Text key={i} accessibilityRole="link" accessibilityLabel={label} accessibilityHint={citation.address}
        style={[font, { color: colors.accent, textDecorationLine: 'underline' }]} onPress={() => openScreen(citation.route)}>{label}</Text>;
    })}</Text>;

  function blockView(block: AnswerBlock) {
    switch (block.kind) {
      case 'heading': return rich(block.text, { fontWeight: '600', fontSize: block.depth <= 2 ? 18 : 16, lineHeight: 25, marginTop: 4 }, true);
      case 'paragraph': return rich(block.text);
      case 'list': return <View style={{ flexDirection: 'row', gap: 8, paddingLeft: Math.min(28, block.indent * 4) }}>
        <Text style={body}>{block.marker}</Text><View style={{ flex: 1, minWidth: 0 }}>{rich(block.text)}</View>
      </View>;
      case 'divider': return <View style={{ height: 1, backgroundColor: colors.border }} />;
      case 'code': return <View style={{ backgroundColor: colors.surface2, padding: 10, borderRadius: 6, gap: 3 }}>
        {!!block.language && <Text style={caption}>{block.language}</Text>}
        <Text selectable style={[body, { fontFamily: mono, fontSize: 13 }]}>{block.text}</Text>
      </View>;
      case 'table': return <View style={{ gap: 8 }}>{(block.rows.length ? block.rows : [[]]).map((cells, i) =>
        <Card key={i}>{Array.from({ length: Math.max(cells.length, block.headers.length) }, (_, col) =>
          <View key={col} style={{ gap: 2 }}>
            {block.headers[col]?.length > 0 && rich(block.headers[col], caption)}
            {cells[col]?.length > 0 && rich(cells[col], col === 0 ? { fontWeight: '600' } : undefined)}
          </View>)}</Card>)}</View>;
      case 'flow': return <View style={{ alignItems: 'flex-start', gap: 3 }}>{block.steps.map((step, i) =>
        <Fragment key={i}>{i > 0 && <Text accessibilityElementsHidden importantForAccessibility="no" style={[caption, { paddingLeft: 15 }]}>↓</Text>}
          <Pressable accessibilityRole="link" accessibilityLabel={sourceLabel(step)} accessibilityHint={step.address}
            onPress={() => openScreen(step.route)} style={({ pressed }) => ({ maxWidth: '100%', paddingHorizontal: 13, paddingVertical: 9,
              borderRadius: 7, borderWidth: 1, borderColor: colors.border, backgroundColor: pressed ? colors.surface2 : colors.surface1 })}>
            <Text style={[body, { color: colors.accent, fontWeight: '600' }]}>{sourceLabel(step)}</Text>
          </Pressable>
        </Fragment>)}</View>;
      case 'chart': {
        const largest = block.bars.reduce((max, bar) => Math.max(max, bar.count), 1);
        return <Card>{block.bars.map(({ source, count }, i) =>
          <Pressable key={i} accessibilityRole="link" accessibilityLabel={sourceLabel(source) + ', ' + count} accessibilityHint={source.address}
            onPress={() => openScreen(source.route)} style={({ pressed }) => ({ gap: 5, paddingVertical: 6, opacity: pressed ? 0.75 : 1 })}>
            <View style={{ flexDirection: 'row', gap: 12, justifyContent: 'space-between' }}>
              <Text style={[body, { color: colors.accent, flexShrink: 1 }]}>{sourceLabel(source)}</Text>
              <Text style={[body, { fontVariant: ['tabular-nums'], fontWeight: '600' }]}>{count}</Text>
            </View>
            <View style={{ height: 5, borderRadius: 3, backgroundColor: colors.surface2, overflow: 'hidden' }}>
              <View style={{ height: '100%', width: `${100 * count / largest}%`, backgroundColor: colors.accent }} />
            </View>
          </Pressable>)}</Card>;
      }
    }
  }

  const formatted = model.references.length > 0 || model.blocks.some(block => block.kind !== 'paragraph' || block.text.some(span => span.style));
  return <View style={{ gap: 10, minWidth: 0 }}>
    {original ? <Text selectable style={[body, { fontFamily: mono, fontSize: 13 }]}>{text}</Text>
      : model.blocks.map((block, i) => {
        const sources = i === 0 && <StewardSources references={model.references} labels={labels} openScreen={openScreen} />;
        return <Fragment key={i}>{block.kind !== 'paragraph' && sources}{blockView(block)}{block.kind === 'paragraph' && sources}</Fragment>;
      })}
    {formatted && <Action label={original ? 'Show formatted answer' : 'Show original text'} onPress={() => setOriginal(!original)} />}
  </View>;
}
