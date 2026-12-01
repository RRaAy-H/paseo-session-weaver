import { useState, type ReactElement, type ReactNode } from 'react';
import { Pressable, ScrollView, View } from 'react-native';

import { useBase } from './data.ts';
import { Deleted, ItemLine, ItemList, ItemRow, useCard, type Card, type Item } from './items.tsx';
import { placeOutcomes, routePath, type Box, type PathNode, type Sizes } from './path-layout.ts';
import { LinkButton, ToneChip, Txt, useLayout } from './ui.tsx';

// The Path card: the outcomes as a small graph of boxes and right-angled lines, the finished ones folded into one box,
// the one selected shown in full under the graph.

type Status = 'planned' | 'doing' | 'done' | 'dropped';
const STATUSES: Status[] = ['done', 'doing', 'planned', 'dropped'];
/** The box that stands for every finished outcome while they are folded; no item id holds a `#`. */
const FINISHED = '#finished';
const PADDING = 10;
const ACROSS = { nodeHeight: 60, layerGap: 30, rowGap: 12, minWidth: 112, maxWidth: 160 };
const DOWN = { nodeHeight: 62, layerGap: 20, rowGap: 12, minWidth: 104, maxWidth: 170 };

/** An outcome's status as the host's status marks draw it: filled, half filled, hollow, struck through. */
function OutcomeMark({ status }: { status: Status }): ReactElement {
  const { colors } = useBase().theme;
  return <View accessibilityLabel={status} style={{
    width: 11, height: 11, borderRadius: 5.5, borderWidth: 1.5, flexShrink: 0, overflow: status === 'dropped' ? 'visible' : 'hidden',
    borderColor: status === 'doing' ? colors.accent : colors.foregroundMuted, backgroundColor: status === 'done' ? colors.foregroundMuted : 'transparent',
  }}>
    {status === 'doing' && <View style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 4, backgroundColor: colors.accent }} />}
    {status === 'dropped' && <View style={{ position: 'absolute', left: -3.5, right: -3.5, top: 3.25, borderTopWidth: 1.5, borderColor: colors.foregroundMuted }} />}
  </View>;
}

/** One outcome of the graph; without a `status`, the box that stands for the finished ones and unfolds them. */
function OutcomeBox({ box, status, title, isSelected, onPress }: { box: Box; status: Status | undefined; title: string; isSelected: boolean; onPress(): void }): ReactElement {
  const { colors } = useBase().theme;
  const [isHovered, setHovered] = useState(false);
  const isDropped = status === 'dropped';
  return <Pressable accessibilityRole="button" accessibilityLabel={status ? title : `${title}: show them`} accessibilityState={{ selected: isSelected }} onPress={onPress} onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
    style={{
      position: 'absolute', ...box, flexDirection: 'row', alignItems: 'flex-start', gap: 6, borderRadius: 7, borderWidth: isSelected ? 2 : 1, padding: isSelected ? 6 : 7,
      borderStyle: status ? 'solid' : 'dashed', borderColor: isSelected ? colors.accent : isHovered || status === 'doing' ? colors.foregroundMuted : colors.border,
      backgroundColor: isSelected ? colors.surface2 : isDropped || !status ? colors.surface0 : colors.surface1,
    }}>
    <View style={{ marginTop: 2 }}><OutcomeMark status={status ?? 'done'} /></View>
    <Txt size="row" lines={3} tone={isDropped || !status ? 'muted' : 'normal'} isStruck={isDropped} isBold={!isDropped && status !== undefined} style={{ flex: 1, fontSize: 12, lineHeight: 15 }}>
      {title}
    </Txt>
  </Pressable>;
}

export function PathCard({ card }: { card: Card }): ReactElement {
  const { colors } = useBase().theme;
  const { stored } = useCard();
  const isNarrow = useLayout() !== 'desktop';
  const [width, setWidth] = useState<number>();
  const [isFinishedOpen, setFinishedOpen] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [deletedEvent, setDeletedEvent] = useState<number>();
  const list = card.slots[0];
  const finished = list.shown.filter((item) => item.settled);
  const statusOf = (item: Item): Status => item.content.status as Status;
  const isFolded = (item: Item): boolean => item.settled && !isFinishedOpen;

  // Shown outcomes in rank order; the finished ones, while folded, as one box where the first of them stood.
  const nodes: PathNode[] = [];
  for (const item of list.shown) {
    if (isFolded(item)) {
      if (item === finished[0]) nodes.push({ id: FINISHED, requires: [] });
      continue;
    }
    const requires = (item.content.depends_on as string[]).map((id) => (finished.some((each) => each.id === id) && !isFinishedOpen ? FINISHED : id));
    nodes.push({ id: item.id, requires });
  }
  const placement = placeOutcomes(nodes);
  const rows = Math.max(0, ...placement.layers.map((layer) => layer.length));
  const shape = isNarrow ? DOWN : ACROSS;
  // Boxes take the room there is, between a width that keeps eight words on three lines and one that reads as a box.
  const across = isNarrow ? rows : placement.layers.length;
  const gap = isNarrow ? shape.rowGap : shape.layerGap;
  const nodeWidth = width === undefined ? shape.minWidth : Math.max(shape.minWidth, Math.min(shape.maxWidth, Math.floor((width - 2 * PADDING - (across - 1) * gap) / across)));
  const sizes: Sizes = { isVertical: isNarrow, nodeWidth, nodeHeight: shape.nodeHeight, layerGap: shape.layerGap, rowGap: shape.rowGap, padding: PADDING };
  const drawing = routePath(placement, sizes);

  const titleOf = (id: string): string | undefined => {
    const item = list.shown.find((each) => each.id === id) ?? stored?.[0].active.find((each) => each.id === id);
    return item && String(item.content.title);
  };
  const chosen = list.shown.find((item) => item.id === selected);
  const dropped = finished.filter((item) => statusOf(item) === 'dropped').length;
  const box = (id: string): ReactNode => {
    const item = list.shown.find((each) => each.id === id);
    return <OutcomeBox key={id} box={drawing.boxes.get(id)!} status={item ? statusOf(item) : undefined} isSelected={id === selected}
      title={item ? String(item.content.title) : `${finished.length - dropped} done${dropped > 0 ? `, ${dropped} dropped` : ''}`}
      onPress={() => (item ? setSelected(id === selected ? undefined : id) : setFinishedOpen(true))} />;
  };
  const legend = (status: Status): ReactNode => <View key={status} style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}><OutcomeMark status={status} /><Txt size="label" tone="muted">{status}</Txt></View>;

  return <View>
    {nodes.length > 0 && <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 8, backgroundColor: colors.surface0, overflow: 'hidden' }}>
      <ScrollView horizontal contentContainerStyle={{ minWidth: '100%', justifyContent: 'center' }}>
        <View style={{ width: drawing.width, height: drawing.height }}>
          {drawing.segments.map((segment, index) => <View key={index} style={{
            position: 'absolute', left: segment.left, top: segment.top, width: segment.isVertical ? 0 : segment.length, height: segment.isVertical ? segment.length + 1 : 0,
            borderColor: colors.foregroundMuted, borderTopWidth: segment.isVertical ? 0 : 1, borderLeftWidth: segment.isVertical ? 1 : 0,
          }} />)}
          {[...drawing.boxes.keys()].map(box)}
        </View>
      </ScrollView>
    </View>}
    {nodes.length > 0 && <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14, rowGap: 4, marginTop: 6 }}>
      {STATUSES.map(legend)}<Txt size="label" tone="muted">a line means “requires”</Txt>
      {isFinishedOpen && finished.length > 0 && <LinkButton label={`Fold the ${finished.length} finished`} onPress={() => { setFinishedOpen(false); setSelected(undefined); }} />}
    </View>}
    {deletedEvent !== undefined && <Deleted eventId={deletedEvent} onUndone={() => setDeletedEvent(undefined)} />}
    {chosen && <View style={{ marginTop: 8, paddingHorizontal: 10, paddingVertical: 4, borderWidth: 1, borderColor: colors.border, borderRadius: 7, backgroundColor: colors.surface0 }}>
      <ItemRow key={chosen.id} list={list} item={chosen} order={list.shown.map((item) => item.id)} onDeleted={(eventId) => { setSelected(undefined); setDeletedEvent(eventId); }}>
        {(marks) => {
          const required = (chosen.content.depends_on as string[]).map(titleOf).filter((title) => title !== undefined);
          return <ItemLine marks={marks} details={[`Done when · ${String(chosen.content.done_when)}`, ...(required.length > 0 ? [`Requires · ${required.join(' · ')}`] : [])]}
            text={<View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
              <Txt isBold>{String(chosen.content.title)}</Txt><ToneChip label={statusOf(chosen)} tone={statusOf(chosen) === 'doing' ? 'accent' : 'muted'} />
            </View>} />;
        }}
      </ItemRow>
    </View>}
    <View style={{ marginTop: 4 }}>
      <ItemList list={list} shown={[]} empty="No outcomes yet." addLabel="Add an outcome" row={(item, marks) =>
        <ItemLine lead={<View style={{ marginTop: 3 }}><OutcomeMark status={statusOf(item)} /></View>} text={String(item.content.title)}
          details={[`Done when · ${String(item.content.done_when)}`]} marks={marks} />} />
    </View>
  </View>;
}
