import type { RpcOutput } from '@getpaseo/plugin';
import { createContext, useContext, useState, type ReactElement, type ReactNode } from 'react';
import { Pressable, TextInput, View, type ViewStyle } from 'react-native';

import type { SlotDefinition } from '../../../src/domain/modules/definition.ts';
import { MODULES } from '../../../src/domain/modules/templates.ts';
import type { baseModule, baseProject } from '../../shared/base.ts';

import { useBase, useOperate } from './data.ts';
import { changedContent, contentOf, draftOf, fieldsOf, movedOrder, type Draft, type Field } from './fields.ts';
import { Button, Fold, HoverRow, LinkButton, LockMark, Menu, SourceChip, SourceList, Txt, UndoNotice, useLayout, type MenuItem } from './ui.tsx';

// One item of a module card, wherever it is drawn: its marks (lock, sources, delete), editing it in place, moving,
// finishing and deleting it with a way back; and the list around such items with its fold line and "Add".

export type Board = NonNullable<Extract<RpcOutput<typeof baseProject>, { value: unknown }>['value']>;
export type Card = Board['modules'][number];
export type List = Card['slots'][number];
export type Stored = NonNullable<Extract<RpcOutput<typeof baseModule>, { value: unknown }>['value']>[number];
/** An item as a row draws it, from the page's read (what is shown) or the module's (what sits below the line). */
export type Item = {
  id: string; seq: number; content: Record<string, unknown>; locks: string[]; settled: boolean; source_count: number; sources: string[]; source_labels: Record<string, string>;
  created_at: string;
};

/** What every item of a card shares: where it lives, all its module holds, and the card's "Clear below the line". */
export type CardScope = {
  project: string;
  card: Card;
  /** `base.module` for the card; `undefined` until it has been read. */
  stored: Stored[] | undefined;
  /** The lists of the card with items below the line. Clearing takes all of them: it is one operation per module. */
  overflow: string[];
  /** Where the last clear was asked for (a list's id, or `card`), how many it took, and the event that undoes it. */
  cleared: { at: string; count: number; eventId: number } | undefined;
  clear(at: string): void;
  undoClear(): void;
  isClearing: boolean;
};

const CardContext = createContext<CardScope | null>(null);
export const CardProvider = CardContext.Provider;
export const useCard = (): CardScope => useContext(CardContext)!;

export const fromStored = (item: Stored['active'][number]): Item => ({ ...item, settled: false, source_count: item.sources.length });
export const slotDefinition = (card: Card, list: string): SlotDefinition => MODULES[card.id].slots.find((slot) => slot.id === list)!;
/** The words an item is known by: its list's headline field. */
export const headlineOf = (card: Card, list: string, content: Record<string, unknown>): string => String(content[slotDefinition(card, list).headline]);

const FIELD_LABELS: Record<string, string> = {
  title: 'Title', done_when: 'Done when', status: 'Status', depends_on: 'Requires', statement: 'Hypothesis', metric: 'Metric', strongest_evidence: 'Strongest evidence',
  change: 'What changed', value: 'Value', unit: 'Unit', conclusion: 'Conclusion', pros: 'For, one per line', cons: 'Against, one per line', due: 'Decide by', chosen: 'Chosen',
  reason: 'Why', name: 'Name', count: 'How many', terminal: 'Stage', item: 'Item', stage: 'Stuck at', since: 'Not moved since', passing: 'Last check', verified_at: 'Verified at',
  summary: 'What happened', on: 'On', period: 'Period', next_due: 'Next due', delivered_on: 'Delivered on', on_time: 'Delivery', note: 'Note', decision: 'Decision',
  decided_on: 'Decided on', rank: 'order', state: 'place in the list', text: 'wording',
};
const SWITCH_LABELS: Record<string, [string, string]> = { passing: ['Pass', 'Fail'], on_time: ['On time', 'Late'], terminal: ['Items end here', 'Still in flight'] };
const FORMATS: Partial<Record<Field['kind'], string>> = { date: 'YYYY-MM-DD', instant: 'YYYY-MM-DDTHH:MM:SSZ' };

/** The inputs for an item's fields, and its Save and Cancel. `actions` are what else can be done to it. */
function Editor({ list, item, onSubmit, onCancel, actions, isRunning }: {
  list: List; item: Item | undefined; onSubmit(draft: Draft, fields: Field[]): void; onCancel(): void; actions?: ReactNode; isRunning: boolean;
}): ReactElement {
  const { card, stored } = useCard();
  const { colors } = useBase().theme;
  const definition = slotDefinition(card, list.id);
  const [fields] = useState(() => fieldsOf(definition));
  const [draft, setDraft] = useState(() => draftOf(fields, item?.content ?? {}));
  const set = (name: string, value: Draft[string]): void => setDraft({ ...draft, [name]: value });
  // The items a reference may name: the live ones of the list it refers to, never the item itself.
  const target = definition.refers && (stored?.find((each) => each.id === definition.refers!.slot)?.active.map(fromStored) ?? card.slots.find((each) => each.id === definition.refers!.slot)!.shown);
  const choices = (target ?? []).filter((each) => each.id !== item?.id).map((each) => ({ value: each.id, label: headlineOf(card, definition.refers!.slot, each.content) }));
  const input = { paddingVertical: 5, paddingHorizontal: 9, borderWidth: 1, borderRadius: 6, borderColor: colors.border, backgroundColor: colors.surface0, color: colors.foreground, fontSize: 13 };
  const choose = (options: ReadonlyArray<{ value: string; label: string }>, isOn: (value: string) => boolean, onPress: (value: string) => void): ReactNode =>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
      {options.map((option) => <Button key={option.value} size="small" kind={isOn(option.value) ? 'primary' : 'line'} label={option.label} onPress={() => onPress(option.value)} />)}
    </View>;

  return <View style={{ gap: 8, paddingVertical: 8 }}>
    {fields.map((field) => {
      const value = draft[field.name];
      const isLong = field.kind === 'text' || field.kind === 'lines';
      let control: ReactNode;
      if (field.kind === 'boolean') {
        const [on, off] = SWITCH_LABELS[field.name] ?? ['Yes', 'No'];
        control = choose([{ value: 'on', label: on }, { value: 'off', label: off }], (option) => (option === 'on') === value, (option) => set(field.name, option === 'on'));
      } else if (field.kind === 'choice') {
        control = choose(field.options.map((option) => ({ value: option, label: option })), (option) => option === value, (option) => set(field.name, option));
      } else if (field.kind === 'items') {
        const picked = value as string[];
        control = choices.length === 0 ? <Txt size="small" tone="muted">Nothing else to require.</Txt>
          : choose(choices, (id) => picked.includes(id), (id) => set(field.name, picked.includes(id) ? picked.filter((each) => each !== id) : [...picked, id]));
      } else if (field.kind === 'item') {
        control = choose(choices, (id) => id === value, (id) => set(field.name, id));
      } else {
        control = <TextInput accessibilityLabel={FIELD_LABELS[field.name]} value={value as string} onChangeText={(text) => set(field.name, text)} autoFocus={field.name === fields[0].name}
          multiline={isLong} numberOfLines={isLong ? (field.kind === 'lines' ? 3 : 2) : 1} placeholder={FORMATS[field.kind] ?? (field.isNullable ? 'Optional' : undefined)}
          placeholderTextColor={colors.foregroundMuted} keyboardType={field.kind === 'number' ? 'decimal-pad' : 'default'} style={input} />;
      }
      const isLocked = item?.locks.includes(field.name) ?? false;
      return <View key={field.name} style={{ gap: 3 }}>
        {(fields.length > 1 || isLocked) && <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          {fields.length > 1 && <Txt size="label" tone="muted">{FIELD_LABELS[field.name]}</Txt>}
          {isLocked && <LockMark />}
        </View>}
        {control}
      </View>;
    })}
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, rowGap: 6 }}>
      <Button size="small" kind="primary" label={isRunning ? 'Saving…' : item ? 'Save' : 'Add'} isDisabled={isRunning} onPress={() => onSubmit(draft, fields)} />
      <Button size="small" kind="line" label="Cancel" onPress={onCancel} />
      {actions}
    </View>
    <Txt size="label" tone="muted">{item ? 'Saving locks the fields you change, so the model will not overwrite them.' : 'Added by you, so the model will not overwrite it.'}</Txt>
  </View>;
}

/**
 * One item: what `children` draws, given the marks to place (lock, source count, and the delete that shows on
 * pointing). Pressing it opens it for editing, where everything else that can be done to it is; on a phone a long
 * press opens the same as a menu. `order` is the list as shown, for moving.
 */
export function ItemRow({ list, item, order, onDeleted, cell, children }: {
  list: List; item: Item; order: readonly string[]; onDeleted(eventId: number): void; cell?: ViewStyle; children(marks: ReactNode): ReactNode;
}): ReactElement {
  const { project, card } = useCard();
  const { run, isRunning, error } = useOperate();
  const isPhone = useLayout() === 'phone';
  const [isEditing, setEditing] = useState(false);
  const [isShowingSources, setShowingSources] = useState(false);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number }>();
  // A list whose items carry a status keeps them in place: they are finished by changing that field, not marked done.
  const canComplete = slotDefinition(card, list.id).statusField === undefined;
  const move = (by: -1 | 1): void => {
    const ids = movedOrder(order, item.id, by);
    if (ids) void run({ op: 'rank_module_items', args: { project, module: card.id, slot: list.id, ids } });
  };
  const remove = async (): Promise<void> => {
    const applied = await run({ op: 'delete_module_item', args: { project, id: item.id } });
    if (applied) onDeleted(applied.event_id!);
  };
  const actions: MenuItem[] = [
    ...(isEditing ? [] : [{ label: 'Edit', onPress: () => setEditing(true) }]),
    ...(movedOrder(order, item.id, -1) ? [{ label: 'Move up', onPress: () => move(-1) }] : []),
    ...(movedOrder(order, item.id, 1) ? [{ label: 'Move down', onPress: () => move(1) }] : []),
    ...(canComplete ? [{ label: 'Mark done', onPress: () => void run({ op: 'complete_module_item', args: { project, id: item.id } }) }] : []),
    ...item.locks.map((field) => ({ label: `Unlock ${FIELD_LABELS[field] ?? field}`, onPress: () => void run({ op: 'unlock_field', args: { table: 'module_items', id: item.id, field } }) })),
    { label: 'Delete', isDestructive: true, onPress: () => void remove() },
  ];
  async function save(draft: Draft, fields: Field[]): Promise<void> {
    const content = changedContent(fields, item.content, draft);
    if (Object.keys(content).length === 0 || await run({ op: 'edit_module_item', args: { project, id: item.id, content } })) setEditing(false);
  }
  const marks = (isHovered: boolean): ReactNode => <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, flexShrink: 0 }}>
    {item.locks.length > 0 && <LockMark />}
    {item.source_count > 0 && <SourceChip count={item.source_count} isOpen={isShowingSources} onPress={() => setShowingSources(!isShowingSources)} />}
    {/* The place is kept while hidden, so pointing at a row does not shift it. */}
    {!isPhone && <Pressable accessibilityRole="button" accessibilityLabel="Delete" disabled={!isHovered} hitSlop={6} onPress={() => void remove()} style={{ width: 10, opacity: isHovered ? 1 : 0 }}>
      <Txt size="body" tone="muted" style={{ lineHeight: 15 }}>×</Txt>
    </Pressable>}
  </View>;

  // An item drawn as one cell of a row (an option, a stage) takes the whole row while it is edited.
  return <View style={isEditing ? { width: '100%' } : cell}>
    {isEditing
      ? <Editor list={list} item={item} isRunning={isRunning} onSubmit={(draft, fields) => void save(draft, fields)} onCancel={() => setEditing(false)}
        actions={actions.map((action) => <LinkButton key={action.label} label={action.label} isDisabled={isRunning} onPress={action.onPress} />)} />
      : <HoverRow onPress={() => setEditing(true)} onLongPress={isPhone ? setMenuAt : undefined}>{(isHovered) => children(marks(isHovered))}</HoverRow>}
    {isShowingSources && <SourceList addresses={item.sources} label={(address) => item.source_labels[address]} />}
    {error !== '' && <Txt size="small" tone="warning">{error}</Txt>}
    {isPhone && <Menu at={menuAt} items={actions} onClose={() => setMenuAt(undefined)} />}
  </View>;
}

/** The plain row of an item: what leads it, its words and the lines under them, and its marks. */
export function ItemLine({ lead, text, details = [], marks }: { lead?: ReactNode; text: ReactNode; details?: ReadonlyArray<ReactNode>; marks: ReactNode }): ReactElement {
  return <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8, paddingVertical: 4 }}>
    {lead}
    <View style={{ flex: 1, minWidth: 0 }}>
      {typeof text === 'string' ? <Txt>{text}</Txt> : text}
      {details.map((detail, index) => typeof detail === 'string' ? <Txt key={index} size="small" tone="muted" style={{ marginTop: 1 }}>{detail}</Txt> : <View key={index}>{detail}</View>)}
    </View>
    <View style={{ paddingTop: 2 }}>{marks}</View>
  </View>;
}

/** What a delete leaves where the item was, until it is undone or the page is left. */
export function Deleted({ eventId, onUndone }: { eventId: number; onUndone(): void }): ReactElement {
  const { run, isRunning, error } = useOperate();
  return <View>
    <UndoNotice text="Deleted. The model will not add it back without new facts." isDisabled={isRunning} onUndo={() => void run({ op: 'revert_event', args: { event_id: eventId } }).then((applied) => { if (applied) onUndone(); })} />
    {error !== '' && <Txt size="small" tone="warning">{error}</Txt>}
  </View>;
}

/** A new item for `list`, from the inputs of its fields, put at the end. */
export function AddItem({ list, label = 'Add' }: { list: List; label?: string }): ReactElement {
  const { project, card } = useCard();
  const { run, isRunning, error } = useOperate();
  const [isAdding, setAdding] = useState(false);
  if (!isAdding) return <View style={{ alignItems: 'flex-start', paddingTop: 4 }}><LinkButton label={'+ ' + label} isUnderlined={false} onPress={() => setAdding(true)} /></View>;
  return <View>
    <Editor list={list} item={undefined} isRunning={isRunning} onCancel={() => setAdding(false)}
      onSubmit={(draft, fields) => void run({ op: 'add_module_item', args: { project, module: card.id, slot: list.id, content: contentOf(fields, draft) } }).then((applied) => { if (applied) setAdding(false); })} />
    {error !== '' && <Txt size="small" tone="warning">{error}</Txt>}
  </View>;
}

/**
 * A list of a card: its shown items, then the fold line with "N more" (the rest, from the module's read) and, when it
 * is the only list of the card with anything below the line, "Clear below the line". `row` draws one item given its
 * marks; `wrap` lays out a run of rows and `cell` styles each (option cards side by side). `shown` replaces the shown
 * items when they are drawn elsewhere (the Path graph). `empty` is said when there is nothing at all; `null` says
 * nothing. A list of one item offers "Add" only while empty: a second would push the first out of sight.
 */
export function ItemList({ list, row, wrap = (rows) => rows, cell, shown, addLabel, empty = 'None yet.' }: {
  list: List; row(item: Item, marks: ReactNode): ReactNode; wrap?(rows: ReactNode[]): ReactNode; cell?: ViewStyle; shown?: Item[]; addLabel?: string; empty?: string | null;
}): ReactElement {
  const { stored, overflow, cleared, clear, undoClear, isClearing } = useCard();
  const [isOpen, setOpen] = useState(false);
  // Deleted items vanish from the reads; where each one was is kept, with its Undo, in the part it was in.
  const [deletions, setDeletions] = useState<Array<{ id: string; part: 'shown' | 'rest'; index: number; eventId: number }>>([]);
  const isDeleted = (item: Item): boolean => deletions.some((deletion) => deletion.id === item.id);
  const lists = stored?.find((each) => each.id === list.id);
  const top = (shown ?? list.shown).filter((item) => !isDeleted(item));
  const rest = isOpen && lists ? lists.active.filter((item) => lists.below_line.includes(item.id)).map(fromStored).filter((item) => !isDeleted(item)) : [];
  const order = [...top, ...rest].map((item) => item.id);
  const draw = (part: 'shown' | 'rest', items: Item[]): ReactNode[] => {
    const rows = items.map((item, index) => <ItemRow key={item.id} list={list} item={item} order={order} cell={cell}
      onDeleted={(eventId) => setDeletions((earlier) => [...earlier, { id: item.id, part, index, eventId }])}>{(marks) => row(item, marks)}</ItemRow>);
    for (const deletion of deletions.filter((each) => each.part === part).sort((a, b) => a.index - b.index)) {
      rows.splice(deletion.index, 0, <View key={'deleted-' + deletion.eventId} style={{ width: '100%' }}>
        <Deleted eventId={deletion.eventId} onUndone={() => setDeletions((earlier) => earlier.filter((each) => each.eventId !== deletion.eventId))} />
      </View>);
    }
    return rows;
  };
  const has = (part: 'shown' | 'rest', items: Item[]): boolean => items.length > 0 || deletions.some((each) => each.part === part);
  const isEmpty = list.shown.length === 0 && list.below_line === 0;
  return <View>
    {has('shown', top) ? wrap(draw('shown', top)) : isEmpty && empty !== null && <Txt size="small" tone="muted" style={{ paddingVertical: 4 }}>{empty}</Txt>}
    {list.below_line > 0 && <Fold count={list.below_line} isOpen={isOpen} onToggle={() => setOpen(!isOpen)}
      trailing={overflow.length === 1 && <LinkButton label="Clear below the line" isDisabled={isClearing} onPress={() => clear(list.id)} />} />}
    {cleared?.at === list.id && <View style={{ marginTop: 6 }}><UndoNotice text={`Cleared ${cleared.count} below the line.`} isDisabled={isClearing} onUndo={undoClear} /></View>}
    {isOpen && list.below_line > 0 && <View style={{ opacity: 0.75, paddingTop: 2 }}>
      {has('rest', rest) ? wrap(draw('rest', rest)) : lists === undefined && <Txt size="small" tone="muted">Loading…</Txt>}
    </View>}
    {(list.cap > 1 || isEmpty) && <AddItem list={list} label={addLabel} />}
  </View>;
}

/** The small heading over one list of a card: "Now", "Done when". */
export function ListHeading({ children, isFirst = false }: { children: string; isFirst?: boolean }): ReactElement {
  return <Txt size="label" tone="muted" style={{ marginTop: isFirst ? 0 : 10, marginBottom: 2 }}>{children}</Txt>;
}
