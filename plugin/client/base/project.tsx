import type { RpcOutput } from '@getpaseo/plugin';
import type { PluginScreenProps } from '@getpaseo/plugin/client';
import { useState, type ReactElement, type ReactNode } from 'react';
import { Pressable, View } from 'react-native';

import { monthDay } from '../../../src/domain/modules/definition.ts';
import { MODULES, TEMPLATE_IDS, TEMPLATES, type TemplateId } from '../../../src/domain/modules/templates.ts';
import { PRIORITIES } from '../../../src/shared/vocab.ts';
import { baseAreas, baseModule, baseProject, baseSessions } from '../../shared/base.ts';
import { useOpenSteward } from '../steward.tsx';

import { SCREENS } from './address.ts';
import { useBase, useBaseQuery, useNow, useOperate } from './data.ts';
import { CardProvider, headlineOf, ItemLine, ItemList, ListHeading, type Board, type Card, type CardScope, type Stored } from './items.tsx';
import { ago } from './layout.ts';
import { agoPhrase, MODULE_BODIES } from './modules.tsx';
import {
  AlignedRow, Button, HEALTH_LABELS, HealthBar, LinkButton, Loaded, LockMark, MenuButton, PriorityTag, Screen, SESSION_STATE_LABELS, SESSION_STATES, SessionMark, Spacer,
  TemplateLabel, ToneChip, Txt, UndoNotice, useLayout, type Column,
} from './ui.tsx';

type Session = Extract<RpcOutput<typeof baseSessions>, { value: unknown }>['value'][number];
type Setting = 'priority' | 'area' | 'template';

// Positions are interface text, so they follow the interface; what they quote stays in the project's own language.
const LANGUAGE = 'en';
const COLUMN_WIDTH = 900;
// A session: its title and why it waits, how long it has, and where it opens.
const SESSION_COLUMNS: Column[] = [{ flex: 1 }, 78, 104];
const SESSION_COLUMNS_NARROW: Column[] = [{ flex: 1 }, 44];
// History: when, what happened, the item, what can be done.
const HISTORY_COLUMNS: Column[] = [52, 84, { flex: 1 }, 64];
const HISTORY_COLUMNS_NARROW: Column[] = [52, { flex: 1 }, 64];
const HISTORY_SHOWN = 5;
const WAITING = ['needs_input', 'failed', 'review'] as const;

/** One module card: its question as the title, its name on the right. */
function Frame({ question, label, children }: { question: ReactNode; label?: string; children: ReactNode }): ReactElement {
  const { colors } = useBase().theme;
  const isNarrow = useLayout() !== 'desktop';
  return <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 9, backgroundColor: colors.surface1, paddingHorizontal: isNarrow ? 12 : 14, paddingTop: 10, paddingBottom: 12 }}>
    <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8, marginBottom: 8 }}>
      {typeof question === 'string' ? <Txt isBold style={{ flex: 1, fontSize: 13.5, lineHeight: 19 }}>{question}</Txt> : question}
      {label !== undefined && <Txt size="label" tone="muted">{label}</Txt>}
    </View>
    {children}
  </View>;
}

/** The page's single column of cards, centred and no wider than reads well. */
function Column({ children }: { children: ReactNode }): ReactElement {
  return <View style={{ width: '100%', maxWidth: COLUMN_WIDTH, alignSelf: 'center', gap: 12 }}>{children}</View>;
}

function SessionRow({ session }: { session: Session }): ReactElement {
  const { navigation } = useBase();
  const now = useNow();
  const isNarrow = useLayout() !== 'desktop';
  const [isHovered, setHovered] = useState(false);
  // Paseo forgets a session it has not seen for long; such a row says so instead of opening nothing.
  const agent = navigation && session.agent;
  const title = <View>
    <Txt lines={1} style={{ textDecorationLine: isHovered && agent ? 'underline' : 'none' }}>{session.title}</Txt>
    {session.reason !== null && <Txt size="small" tone="muted" lines={1}>{session.reason}</Txt>}
  </View>;
  const waited = <Txt size="small" tone="muted" style={{ textAlign: 'right' }}>{ago(session.since, now)}</Txt>;
  return <Pressable accessibilityRole="link" accessibilityLabel={agent ? `${session.title}, open in Paseo` : session.title} disabled={!agent} onPress={() => agent && navigation.openAgent(agent)}
    onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}>
    {isNarrow
      ? <AlignedRow columns={SESSION_COLUMNS_NARROW} gap={12} style={{ paddingVertical: 4 }}>{title}{waited}</AlignedRow>
      : <AlignedRow columns={SESSION_COLUMNS} gap={12} style={{ paddingVertical: 4 }}>
        {title}{waited}<Txt size="small" tone="muted" style={{ textAlign: 'right' }}>{agent ? 'Open in Paseo ›' : 'Not in Paseo'}</Txt>
      </AlignedRow>}
  </Pressable>;
}

/** The Sessions card: the sessions in Paseo's four states, those that need the user first. Approving and stopping stay in Paseo. */
function Sessions({ project }: { project: string | undefined }): ReactElement {
  const sessions = useBaseQuery(baseSessions, project === undefined ? {} : { project });
  return <Loaded query={sessions}>{(rows) => {
    const groups = SESSION_STATES.map((state) => ({ state, rows: rows.filter((session) => session.bucket === state) })).filter((group) => group.rows.length > 0);
    if (groups.length === 0) return <Txt size="row" tone="muted">No session is waiting or running.</Txt>;
    return groups.map((group, index) => <View key={group.state}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: index === 0 ? 0 : 10, marginBottom: 2 }}>
        <SessionMark state={group.state} /><Txt size="small" tone="muted">{SESSION_STATE_LABELS[group.state]}</Txt><Txt size="small" tone="muted">{group.rows.length}</Txt>
      </View>
      {group.rows.map((session) => <SessionRow key={session.address} session={session} />)}
    </View>);
  }}</Loaded>;
}

function Status({ board, card }: { board: Board; card: Card }): ReactElement {
  const now = useNow();
  const { sessions } = board;
  const waiting = WAITING.filter((state) => sessions[state] > 0).map((state) => `${sessions[state]} ${SESSION_STATE_LABELS[state].toLowerCase()}`);
  const why = board.health === 'needs_you' ? waiting.join(', ') : sessions.running > 0 ? `${sessions.running} running` : `last active ${agoPhrase(board.last_activity_at, now)}`;
  return <>
    <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 10, rowGap: 2 }}>
      <HealthBar health={board.health} /><Txt isBold>{HEALTH_LABELS[board.health]}</Txt><Txt size="small" tone="muted">{why}</Txt>
      <Spacer /><Txt size="small" tone="muted">updated {agoPhrase(board.updated_at, now)}</Txt>
    </View>
    <Txt size="lead" isBold tone={board.position === null ? 'muted' : 'normal'} style={{ marginTop: 6 }}>{board.position ?? 'No position yet'}</Txt>
    <ItemList list={card.slots[0]} empty="No sentence yet." row={(item, marks) => <ItemLine text={String(item.content.text)} marks={marks} />} />
  </>;
}

/** A card of the page, with everything its items share: the module's full read and clearing. */
function ModuleCard({ board, card }: { board: Board; card: Card }): ReactElement {
  const { colors } = useBase().theme;
  const project = board.project.id;
  const stored = useBaseQuery(baseModule, { project, module: card.id }, card.slots.length > 0);
  const clearing = useOperate();
  const [cleared, setCleared] = useState<CardScope['cleared']>();
  const overflow = card.slots.filter((slot) => slot.below_line > 0);
  const below = overflow.reduce((sum, slot) => sum + slot.below_line, 0);
  const scope: CardScope = {
    project, card, overflow: overflow.map((slot) => slot.id), cleared, isClearing: clearing.isRunning,
    stored: stored.data && 'value' in stored.data ? stored.data.value ?? undefined : undefined,
    clear: (at) => void clearing.run({ op: 'clear_module_overflow', args: { project, module: card.id } }).then((applied) => {
      if (applied) setCleared({ at, count: below, eventId: applied.event_id! });
    }),
    undoClear: () => void clearing.run({ op: 'revert_event', args: { event_id: cleared!.eventId } }).then((applied) => { if (applied) setCleared(undefined); }),
  };
  const Body = MODULE_BODIES[card.id];
  return <CardProvider value={scope}><Frame question={card.question} label={card.label}>
    {card.id === 'status' ? <Status board={board} card={card} /> : card.id === 'sessions' ? <Sessions project={project} /> : Body && <Body card={card} />}
    {/* Clearing takes every list of the module at once; with more than one list overflowing, it is offered for the card. */}
    {overflow.length > 1 && <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10, paddingTop: 6, borderTopWidth: 1, borderStyle: 'dashed', borderColor: colors.border }}>
      <Txt size="small" tone="muted" style={{ flexShrink: 1 }}>{below} below the line in {overflow.map((slot) => slot.label).join(' and ')}</Txt>
      <Spacer /><LinkButton label="Clear below the line" isDisabled={clearing.isRunning} onPress={() => scope.clear('card')} />
    </View>}
    {cleared?.at === 'card' && <UndoNotice text={`Cleared ${cleared.count} below the line.`} isDisabled={clearing.isRunning} onUndo={scope.undoClear} />}
    {clearing.error !== '' && <Txt size="small" tone="warning">{clearing.error}</Txt>}
  </Frame></CardProvider>;
}

type Entry = { id: string; list: string; kind: 'done' | 'superseded' | 'archived' | 'deleted'; at: string; content: Record<string, unknown> };
const ENTRY_LABELS: Record<Entry['kind'], string> = { done: 'Done', superseded: 'Superseded', archived: 'Set aside', deleted: 'Deleted' };

function HistoryRow({ project, card, entry, onRestored }: { project: string; card: Card; entry: Entry; onRestored(eventId: number): void }): ReactElement {
  const { run, isRunning, error } = useOperate();
  const isNarrow = useLayout() !== 'desktop';
  const headline = headlineOf(card, entry.list, entry.content);
  const when = <Txt size="small" tone="muted">{monthDay(entry.at.slice(0, 10), 'en')}</Txt>;
  const kind = <View style={{ alignItems: 'flex-start' }}><ToneChip label={ENTRY_LABELS[entry.kind]} /></View>;
  const words = <Txt size="row">{entry.kind === 'superseded' ? `Was “${headline}” until ${monthDay(entry.at.slice(0, 10), 'en')}.` : headline}</Txt>;
  // What the user deleted and what the migration set aside can come back; what was finished stays finished.
  const restore = (entry.kind === 'deleted' || entry.kind === 'archived') && <View style={{ alignItems: 'flex-end' }}>
    <LinkButton label="Restore" isDisabled={isRunning} onPress={() => void run({ op: 'restore_module_item', args: { project, id: entry.id } }).then((applied) => { if (applied) onRestored(applied.event_id!); })} />
  </View>;
  return <View>
    {isNarrow
      ? <AlignedRow columns={HISTORY_COLUMNS_NARROW} gap={10} style={{ paddingVertical: 4 }}>{when}<View style={{ gap: 3 }}>{words}{kind}</View>{restore}</AlignedRow>
      : <AlignedRow columns={HISTORY_COLUMNS} gap={10} align="baseline" style={{ paddingVertical: 4 }}>{when}{kind}{words}{restore}</AlignedRow>}
    {error !== '' && <Txt size="small" tone="warning">{error}</Txt>}
  </View>;
}

function ModuleHistory({ project, card }: { project: string; card: Card }): ReactElement | null {
  const stored = useBaseQuery(baseModule, { project, module: card.id });
  const [isAll, setAll] = useState(false);
  // A restored item leaves the history at once; what it was and its Undo stay here, at the top of its module.
  const [restored, setRestored] = useState<Array<{ headline: string; eventId: number }>>([]);
  const undo = useOperate();
  const lists: Stored[] = stored.data && 'value' in stored.data ? stored.data.value ?? [] : [];
  const entries = lists.flatMap((list): Entry[] => [
    ...(['done', 'superseded', 'archived'] as const).flatMap((kind) => list[kind].map((item) => ({ id: item.id, list: list.id, kind, at: item.ended_at!, content: item.content }))),
    ...list.deleted.map((item) => ({ id: item.id, list: list.id, kind: 'deleted' as const, at: item.deleted_at, content: item.content })),
  ]).sort((a, b) => (a.at < b.at ? 1 : -1));
  if (entries.length === 0 && restored.length === 0) return null;
  return <View>
    <ListHeading>{card.label}</ListHeading>
    {restored.map((each) => <UndoNotice key={each.eventId} text={`Restored “${each.headline}”`} isDisabled={undo.isRunning}
      onUndo={() => void undo.run({ op: 'revert_event', args: { event_id: each.eventId } }).then((applied) => { if (applied) setRestored(restored.filter((other) => other !== each)); })} />)}
    {undo.error !== '' && <Txt size="small" tone="warning">{undo.error}</Txt>}
    {(isAll ? entries : entries.slice(0, HISTORY_SHOWN)).map((entry) => <HistoryRow key={entry.kind + entry.id} project={project} card={card} entry={entry}
      onRestored={(eventId) => setRestored([...restored, { headline: headlineOf(card, entry.list, entry.content), eventId }])} />)}
    {entries.length > HISTORY_SHOWN && <View style={{ alignItems: 'flex-start', paddingTop: 2 }}>
      <LinkButton label={isAll ? 'Show fewer' : `${entries.length - HISTORY_SHOWN} older`} onPress={() => setAll(!isAll)} />
    </View>}
  </View>;
}

/** Everything that has left the cards, by module, folded until asked for. Nothing leaves on its own. */
function History({ board }: { board: Board }): ReactElement {
  const isNarrow = useLayout() !== 'desktop';
  const [isOpen, setOpen] = useState(false);
  const total = board.modules.reduce((sum, card) => sum + card.slots.reduce((inCard, slot) => inCard + slot.done + slot.superseded + slot.archived, 0), 0);
  return <Frame question={<Pressable accessibilityRole="button" accessibilityState={{ expanded: isOpen }} onPress={() => setOpen(!isOpen)}
    style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
    <Txt size="small" tone="muted" style={{ width: 10 }}>{isOpen ? '▾' : '▸'}</Txt><Txt isBold>History</Txt><Txt tone="muted">{total}</Txt>
    {!isNarrow && <><Spacer /><Txt size="small" tone="muted">done, superseded and set aside, and what you deleted; nothing leaves on its own</Txt></>}
  </Pressable>}>
    {isOpen && board.modules.filter((card) => card.slots.length > 0).map((card) => <ModuleHistory key={card.id} project={board.project.id} card={card} />)}
  </Frame>;
}

/** Priority, area or template, changed from the "⋯" menu, with the way back once changed. */
function Settings({ board, setting, onClose }: { board: Board; setting: Setting; onClose(): void }): ReactElement {
  const { colors } = useBase().theme;
  const { run, isRunning, error } = useOperate();
  const areas = useBaseQuery(baseAreas, {}, setting === 'area');
  const [changed, setChanged] = useState<{ text: string; eventId: number }>();
  const [switching, setSwitching] = useState<TemplateId>();
  const { project } = board;
  const apply = (operation: Parameters<typeof run>[0], text: string): void => void run(operation).then((applied) => {
    if (applied) setChanged({ text, eventId: applied.event_id! });
    setSwitching(undefined);
  });
  // Choosing what is already set changes nothing, so it only closes the panel.
  const choice = (label: string, isCurrent: boolean, onPress: () => void): ReactNode =>
    <Button key={label} size="small" kind={isCurrent ? 'primary' : 'line'} label={label} isDisabled={isRunning} onPress={isCurrent ? onClose : onPress} />;
  const remark = project.template_remark;

  let body: ReactNode;
  if (setting === 'priority') {
    body = <>{[...PRIORITIES, null].map((priority) => choice(priority ?? 'None', priority === project.priority,
      () => apply({ op: 'set_priority', args: { project: project.id, priority } }, `Priority set to ${priority ?? 'none'}.`)))}</>;
  } else if (setting === 'area') {
    const names = areas.data && 'value' in areas.data ? areas.data.value : [];
    body = <>{[...names, null].map((area) => choice(area ?? 'No area', area === project.area,
      () => apply({ op: 'set_area', args: { project: project.id, area } }, area === null ? 'Taken out of its area.' : `Filed under ${area}.`)))}</>;
  } else if (switching === undefined) {
    body = <>{TEMPLATE_IDS.map((template) => choice(TEMPLATES[template].label + (remark?.template === template ? ' (suggested)' : ''), template === project.template, () => setSwitching(template)))}</>;
  } else {
    const to = TEMPLATES[switching].label;
    body = <View style={{ flexBasis: '100%', gap: 8 }}>
      <Txt>Switch to {to}? The page then shows {to}’s cards; the model carries what the current ones hold into them, and keeps the old items.</Txt>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button size="small" kind="primary" label={`Switch to ${to}`} isDisabled={isRunning} onPress={() => apply({ op: 'set_template', args: { project: project.id, template: switching } }, `Switched to ${to}.`)} />
        <Button size="small" kind="line" label={project.template ? `Keep ${TEMPLATES[project.template].label}` : 'Cancel'} onPress={() => setSwitching(undefined)} />
      </View>
    </View>;
  }
  return <View style={{ gap: 8, padding: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 9, backgroundColor: colors.surface1 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <Txt isBold>{{ priority: 'Priority', area: 'Area', template: 'Template' }[setting]}</Txt>
      {setting === 'priority' && project.priority_locked && <><LockMark /><Txt size="small" tone="muted">set by you; the model leaves it</Txt></>}
      <Spacer /><LinkButton label="Close" onPress={onClose} />
    </View>
    {setting === 'template' && remark && <Txt size="row" tone="muted">The model thinks this now looks like {TEMPLATES[remark.template].label}: {remark.reason}</Txt>}
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>{body}</View>
    {changed && <UndoNotice text={changed.text} isDisabled={isRunning}
      onUndo={() => void run({ op: 'revert_event', args: { event_id: changed.eventId } }).then((applied) => { if (applied) setChanged(undefined); })} />}
    {error !== '' && <Txt size="small" tone="warning">{error}</Txt>}
  </View>;
}

function Bar({ board, onSetting }: { board: Board | null | undefined; onSetting(setting: Setting): void }): ReactElement {
  const { openScreen } = useBase();
  const openSteward = useOpenSteward();
  const isNarrow = useLayout() !== 'desktop';
  const project = board?.project;
  const back = <Button kind="line" label="‹ Projects" onPress={() => openScreen({ screenId: SCREENS.home })} />;
  const title = <Txt size="title" isBold lines={isNarrow ? 2 : 1} style={{ flexShrink: 1 }}>{project?.title ?? (board === null ? 'No such project' : '…')}</Txt>;
  const meta = project && <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
    {project.template && <TemplateLabel template={project.template} />}
    {project.area !== null && <Txt size="small" tone="muted">{project.area}</Txt>}
    {project.priority && <PriorityTag priority={project.priority} />}
  </View>;
  const actions = project && <>
    <Button kind="primary" label="Ask Steward" onPress={() => openSteward({ projectId: project.id, projectTitle: project.title })} />
    <MenuButton label="⋯" accessibilityLabel="More" items={[
      { label: 'Change priority', onPress: () => onSetting('priority') },
      { label: 'Change area', onPress: () => onSetting('area') },
      { label: project.template_remark ? `Switch template (${TEMPLATES[project.template_remark.template].label}?)` : 'Switch template', onPress: () => onSetting('template') },
    ]} />
  </>;
  if (isNarrow) return <>{back}<Spacer />{actions}<View style={{ flexBasis: '100%' }}>{title}</View>{meta}</>;
  return <>{back}{title}{meta}<Spacer />{actions}</>;
}

function ProjectPage({ id }: { id: string }): ReactElement {
  const board = useBaseQuery(baseProject, { id, language: LANGUAGE });
  const [setting, setSetting] = useState<Setting>();
  return <Screen bar={<Bar board={board.data && 'value' in board.data ? board.data.value : undefined} onSetting={setSetting} />}>
    <Column>
      <Loaded query={board}>{(value) => value === null ? <Txt tone="muted">This project no longer exists.</Txt> : <>
        {setting && <Settings key={setting} board={value} setting={setting} onClose={() => setSetting(undefined)} />}
        {value.modules.map((card) => <ModuleCard key={card.id} board={value} card={card} />)}
        <History board={value} />
      </>}</Loaded>
    </Column>
  </Screen>;
}

/** The sessions linked to no project: the Sessions card alone. */
function NoProject(): ReactElement {
  const { openScreen } = useBase();
  return <Screen bar={<>
    <Button kind="line" label="‹ Projects" onPress={() => openScreen({ screenId: SCREENS.home })} />
    <View style={{ flexShrink: 1 }}><Txt size="title" isBold>No project</Txt><Txt size="small" tone="muted">Sessions linked to no project</Txt></View>
  </>}>
    <Column><Frame question={MODULES.sessions.question} label={MODULES.sessions.label}><Sessions project={undefined} /></Frame></Column>
  </Screen>;
}

/** A project's page: its template's cards in the server's order, each titled by its question, History last. No `id`: no project. */
export function Project({ params }: Pick<PluginScreenProps, 'params'>): ReactElement {
  return params.id === undefined ? <NoProject /> : <ProjectPage id={params.id} />;
}
