import type { RpcOutput } from '@getpaseo/plugin';
import type { PluginScreenProps } from '@getpaseo/plugin/client';
import { useState, type ReactElement, type ReactNode } from 'react';
import { Pressable, View } from 'react-native';

import { monthDay } from '../../../src/domain/modules/definition.ts';
import { TEMPLATE_IDS, TEMPLATES, type TemplateId } from '../../../src/domain/modules/templates.ts';
import { PRIORITIES } from '../../../src/shared/vocab.ts';
import { baseAreas, baseModule, baseProject, baseSessions } from '../../shared/base.ts';
import { useOpenSteward } from '../steward.tsx';

import { SCREENS, sessionMapRoute } from './address.ts';
import { useBase, useBaseQuery, useNow, useOperate } from './data.ts';
import { collectHostCounts, HostBadges, HostChip, HostFilterBar, matchesHostFilter, toggleHostSelection } from './hosts.tsx';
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
const HISTORY_COLUMNS: Column[] = [52, 84, { flex: 1 }, 64];
const HISTORY_COLUMNS_NARROW: Column[] = [52, { flex: 1 }, 64];
const HISTORY_SHOWN = 5;
const RECENT_PREVIEW = 5;
const WAITING = ['needs_input', 'failed', 'review'] as const;
const RAIL_MODULE_IDS = new Set(['sessions', 'goal', 'decisions']);

/** Clean module card: concise module title on the left, subtle trailing meta on the right. */
function Frame({ title, subtitle, trailing, elevated = false, children }: {
  title: ReactNode;
  subtitle?: string;
  trailing?: ReactNode;
  elevated?: boolean;
  children: ReactNode;
}): ReactElement {
  const { colors } = useBase().theme;
  const isNarrow = useLayout() !== 'desktop';
  return (
    <View style={{
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 10,
      backgroundColor: colors.surface1,
      paddingHorizontal: isNarrow ? 12 : 16,
      paddingTop: elevated ? 13 : 11,
      paddingBottom: elevated ? 14 : 13,
    }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 }}>
        {typeof title === 'string' ? <Txt isBold style={{ fontSize: 13.5, lineHeight: 18 }}>{title}</Txt> : title}
        {subtitle !== undefined && <Txt size="small" tone="muted" lines={1} style={{ flexShrink: 1 }}>{subtitle}</Txt>}
        {trailing !== undefined && <><Spacer />{trailing}</>}
      </View>
      {children}
    </View>
  );
}

/** Full-width page container with consistent vertical spacing. */
function PageContainer({ children }: { children: ReactNode }): ReactElement {
  return <View style={{ width: '100%', gap: 14 }}>{children}</View>;
}

/** One session row with colored host tag, direct Map button (works for any host & archived sessions), and optional Chat jump. */
function SessionRow({ session }: { session: Session }): ReactElement {
  const { navigation, openScreen, theme: { colors } } = useBase();
  const now = useNow();
  const [hovered, setHovered] = useState(false);
  const agent = navigation && session.agent;
  const mapRoute = sessionMapRoute(session.address);
  const openMap = (): void => {
    if (mapRoute) openScreen(mapRoute);
  };

  return (
    <View style={{
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingVertical: 7,
      paddingHorizontal: 6,
      borderRadius: 7,
      backgroundColor: hovered ? colors.surface2 : 'transparent',
    }}>
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={`${session.title}, open Session Map`}
        onPress={openMap}
        onHoverIn={() => setHovered(true)}
        onHoverOut={() => setHovered(false)}
        style={{ flex: 1, minWidth: 0, gap: 3 }}
      >
        <Txt size="row" tone={session.ended ? 'muted' : 'normal'} isBold={!session.ended} lines={1} style={{ textDecorationLine: hovered ? 'underline' : 'none' }}>
          {session.title}
        </Txt>
        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
          {session.host && <HostChip host={session.host} compact />}
          {session.reason !== null && !session.ended && <Txt size="tiny" tone="muted" lines={1} style={{ flexShrink: 1 }}>{session.reason}</Txt>}
          <Txt size="tiny" tone="muted">{ago(session.since, now)}</Txt>
        </View>
      </Pressable>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 }}>
        <Button size="small" kind="line" label="Map" accessibilityLabel={`Open map for ${session.title}`} onPress={openMap} />
        {agent && (
          <Button size="small" kind="plain" label="Chat ›" accessibilityLabel={`Open ${session.title} in Paseo`} onPress={() => navigation.openAgent(agent)} />
        )}
      </View>
    </View>
  );
}

/** The Sessions card: active/waiting sessions first, plus recent ended sessions so every session's Map is 1 click away. */
function Sessions({ project, showHostFilter = false }: { project: string | undefined; showHostFilter?: boolean }): ReactElement {
  const sessions = useBaseQuery(baseSessions, project === undefined ? { include_recent: true } : { project, include_recent: true });
  const [recentOpen, setRecentOpen] = useState(false);
  const [selectedHosts, setSelectedHosts] = useState<string[]>([]);
  const toggleHost = (name: string): void => setSelectedHosts((prev) => toggleHostSelection(prev, name));

  return <Loaded query={sessions}>{(allRows) => {
    const hostOptions = showHostFilter
      ? collectHostCounts(allRows.map((row) => ({ hosts: row.host ? [row.host] : [] })))
      : [];
    const rows = showHostFilter && selectedHosts.length > 0
      ? allRows.filter((row) => matchesHostFilter(row.host ? [row.host] : [], selectedHosts))
      : allRows;
    const activeRows = rows.filter((row) => !row.ended && row.bucket !== 'done');
    const recentRows = rows.filter((row) => row.ended || row.bucket === 'done');
    const groups = SESSION_STATES
      .map((state) => ({ state, rows: activeRows.filter((session) => session.bucket === state) }))
      .filter((group) => group.rows.length > 0);
    const showRecentByDefault = groups.length === 0;
    const visibleRecent = recentOpen ? recentRows : showRecentByDefault ? recentRows.slice(0, RECENT_PREVIEW) : [];
    const moreRecent = recentRows.length - visibleRecent.length;

    return <View style={{ gap: 6 }}>
      {showHostFilter && hostOptions.length > 1 && (
        <View style={{ marginBottom: 4 }}>
          <HostFilterBar hosts={hostOptions} selected={selectedHosts} onToggle={toggleHost} onClear={() => setSelectedHosts([])} />
        </View>
      )}
      {groups.length === 0 && recentRows.length === 0 && (
        <Txt size="row" tone="muted">No sessions recorded yet.</Txt>
      )}
      {groups.map((group, index) => (
        <View key={group.state} style={{ marginTop: index === 0 ? 0 : 8 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 3, paddingHorizontal: 6 }}>
            <SessionMark state={group.state} />
            <Txt size="label" tone="muted" isBold>{SESSION_STATE_LABELS[group.state]}</Txt>
            <Txt size="label" tone="muted">{group.rows.length}</Txt>
          </View>
          {group.rows.map((session) => <SessionRow key={session.address} session={session} />)}
        </View>
      ))}
      {recentRows.length > 0 && (
        <View style={{ marginTop: groups.length > 0 ? 8 : 0 }}>
          {groups.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: recentOpen }}
              onPress={() => setRecentOpen((open) => !open)}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4, paddingHorizontal: 6 }}
            >
              <Txt size="small" tone="muted">{recentOpen ? '▾' : '▸'} Recent sessions ({recentRows.length})</Txt>
            </Pressable>
          ) : (
            <View style={{ paddingHorizontal: 6, marginBottom: 3 }}>
              <Txt size="label" tone="muted" isBold>Recent · {recentRows.length}</Txt>
            </View>
          )}
          {visibleRecent.map((session) => <SessionRow key={session.address} session={session} />)}
          {moreRecent > 0 && showRecentByDefault && (
            <Pressable accessibilityRole="button" onPress={() => setRecentOpen(true)} style={{ paddingVertical: 4, paddingHorizontal: 6 }}>
              <Txt size="small" tone="muted">▸ Show {moreRecent} more</Txt>
            </Pressable>
          )}
          {recentOpen && showRecentByDefault && recentRows.length > RECENT_PREVIEW && (
            <Pressable accessibilityRole="button" onPress={() => setRecentOpen(false)} style={{ paddingVertical: 4, paddingHorizontal: 6 }}>
              <Txt size="small" tone="muted">▾ Show fewer</Txt>
            </Pressable>
          )}
        </View>
      )}
    </View>;
  }}</Loaded>;
}

function StatusHero({ board, card }: { board: Board; card: Card }): ReactElement {
  const now = useNow();
  const { sessions } = board;
  const waiting = WAITING.filter((state) => sessions[state] > 0).map((state) => `${sessions[state]} ${SESSION_STATE_LABELS[state].toLowerCase()}`);
  const why = board.health === 'needs_you' ? waiting.join(', ') : sessions.running > 0 ? `${sessions.running} running` : `active ${agoPhrase(board.last_activity_at, now)}`;
  const summarySlot = card.slots[0];

  return (
    <Frame
      elevated
      title={
        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, flex: 1 }}>
          <HealthBar health={board.health} />
          <Txt isBold>{HEALTH_LABELS[board.health]}</Txt>
          <Txt size="small" tone="muted">{why}</Txt>
          <HostBadges hosts={board.hosts} max={4} />
        </View>
      }
      trailing={<Txt size="small" tone="muted">Updated {agoPhrase(board.updated_at, now)}</Txt>}
    >
      <View style={{ gap: 6 }}>
        {board.position !== null && (
          <Txt size="lead" isBold style={{ lineHeight: 22 }}>{board.position}</Txt>
        )}
        <ItemList list={summarySlot} empty={board.position === null ? 'No status summary yet.' : null} row={(item, marks) => <ItemLine text={String(item.content.text)} marks={marks} />} />
      </View>
    </Frame>
  );
}

/** A module card wired with full `base.module` reads and overflow clearing. */
function ModuleCard({ board, card }: { board: Board; card: Card }): ReactElement {
  const project = board.project.id;
  const stored = useBaseQuery(baseModule, { project, module: card.id }, card.slots.length > 0);
  const clearing = useOperate();
  const [cleared, setCleared] = useState<CardScope['cleared']>();
  const scope: CardScope = {
    project, card, cleared, isClearing: clearing.isRunning,
    stored: stored.data && 'value' in stored.data ? stored.data.value ?? undefined : undefined,
    clear: (list) => void clearing.run({ op: 'clear_module_overflow', args: { project, module: card.id, slot: list } }).then((applied) => {
      if (applied) setCleared({ at: list, count: card.slots.find((slot) => slot.id === list)!.below_line, eventId: applied.event_id! });
    }),
    undoClear: () => void clearing.run({ op: 'revert_event', args: { event_id: cleared!.eventId } }).then((applied) => { if (applied) setCleared(undefined); }),
  };
  const Body = MODULE_BODIES[card.id];
  const itemCount = card.slots.reduce((sum, slot) => sum + slot.shown.length + slot.below_line, 0);

  if (card.id === 'status') {
    return (
      <CardProvider value={scope}>
        <StatusHero board={board} card={card} />
        {clearing.error !== '' && <Txt size="small" tone="warning">{clearing.error}</Txt>}
      </CardProvider>
    );
  }

  return (
    <CardProvider value={scope}>
      <Frame title={card.label} trailing={card.id !== 'sessions' && itemCount > 0 ? <Txt size="label" tone="muted">{itemCount}</Txt> : undefined}>
        {card.id === 'sessions' ? <Sessions project={project} /> : Body && <Body card={card} />}
        {clearing.error !== '' && <Txt size="small" tone="warning">{clearing.error}</Txt>}
      </Frame>
    </CardProvider>
  );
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

/** Everything that has left the cards, by module, folded until asked for. */
function History({ board }: { board: Board }): ReactElement {
  const [isOpen, setOpen] = useState(false);
  const total = board.modules.reduce((sum, card) => sum + card.slots.reduce((inCard, slot) => inCard + slot.done + slot.superseded + slot.archived, 0), 0);
  return (
    <Frame
      title={
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: isOpen }} onPress={() => setOpen(!isOpen)}
          style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Txt size="small" tone="muted" style={{ width: 10 }}>{isOpen ? '▾' : '▸'}</Txt>
          <Txt isBold>History</Txt>
          <Txt size="small" tone="muted">{total}</Txt>
        </Pressable>
      }
    >
      {isOpen
        ? board.modules.filter((card) => card.slots.length > 0).map((card) => <ModuleHistory key={card.id} project={board.project.id} card={card} />)
        : <Txt size="small" tone="muted">Completed, superseded, and deleted items.</Txt>}
    </Frame>
  );
}

/** Priority, area or template, changed from the "⋯" menu, with Undo. */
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
      <Txt>Switch to {to}? The page will show {to}’s modules while preserving existing items.</Txt>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button size="small" kind="primary" label={`Switch to ${to}`} isDisabled={isRunning} onPress={() => apply({ op: 'set_template', args: { project: project.id, template: switching } }, `Switched to ${to}.`)} />
        <Button size="small" kind="line" label={project.template ? `Keep ${TEMPLATES[project.template].label}` : 'Cancel'} onPress={() => setSwitching(undefined)} />
      </View>
    </View>;
  }
  return <View style={{ gap: 8, padding: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 10, backgroundColor: colors.surface1 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <Txt isBold>{{ priority: 'Priority', area: 'Area', template: 'Template' }[setting]}</Txt>
      {setting === 'priority' && project.priority_locked && <><LockMark /><Txt size="small" tone="muted">locked</Txt></>}
      {setting === 'area' && project.area_locked && <><LockMark /><Txt size="small" tone="muted">locked</Txt></>}
      <Spacer /><LinkButton label="Close" onPress={onClose} />
    </View>
    {setting === 'template' && remark && <Txt size="row" tone="muted">Suggested: {TEMPLATES[remark.template].label} — {remark.reason}</Txt>}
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
  const meta = project && <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 7 }}>
    {project.priority && <PriorityTag priority={project.priority} />}
    {project.template && <TemplateLabel template={project.template} />}
    {project.area !== null && <Txt size="small" tone="muted">{project.area}</Txt>}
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

function ProjectBody({ value, setting, onCloseSetting }: {
  value: Board;
  setting: Setting | undefined;
  onCloseSetting(): void;
}): ReactElement {
  const isDesktop = useLayout() === 'desktop';
  const statusCard = value.modules.find((card) => card.id === 'status');
  const mainCards = value.modules.filter((card) => card.id !== 'status' && !RAIL_MODULE_IDS.has(card.id));
  const railOrder = ['sessions', 'goal', 'decisions'];
  const railCards = value.modules
    .filter((card) => RAIL_MODULE_IDS.has(card.id))
    .sort((a, b) => railOrder.indexOf(a.id) - railOrder.indexOf(b.id));

  return <>
    {setting && <Settings key={setting} board={value} setting={setting} onClose={onCloseSetting} />}
    {statusCard && <ModuleCard board={value} card={statusCard} />}
    {isDesktop ? (
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 14 }}>
        <View style={{ flex: 1.4, minWidth: 0, gap: 14 }}>
          {mainCards.map((card) => <ModuleCard key={card.id} board={value} card={card} />)}
        </View>
        <View style={{ flex: 1, minWidth: 330, gap: 14 }}>
          {railCards.map((card) => <ModuleCard key={card.id} board={value} card={card} />)}
          <History board={value} />
        </View>
      </View>
    ) : (
      <View style={{ gap: 12 }}>
        {railCards.filter((card) => card.id === 'sessions').map((card) => <ModuleCard key={card.id} board={value} card={card} />)}
        {mainCards.map((card) => <ModuleCard key={card.id} board={value} card={card} />)}
        {railCards.filter((card) => card.id !== 'sessions').map((card) => <ModuleCard key={card.id} board={value} card={card} />)}
        <History board={value} />
      </View>
    )}
  </>;
}

function ProjectPage({ id }: { id: string }): ReactElement {
  const board = useBaseQuery(baseProject, { id, language: LANGUAGE });
  const [setting, setSetting] = useState<Setting>();

  return <Screen bar={<Bar board={board.data && 'value' in board.data ? board.data.value : undefined} onSetting={setSetting} />}>
    <PageContainer>
      <Loaded query={board}>{(value) => (
        value === null
          ? <Txt tone="muted">This project no longer exists.</Txt>
          : <ProjectBody value={value} setting={setting} onCloseSetting={() => setSetting(undefined)} />
      )}</Loaded>
    </PageContainer>
  </Screen>;
}

/** The sessions linked to no project: filterable by host, with direct Map + Chat buttons. */
function NoProject(): ReactElement {
  const { openScreen } = useBase();
  return <Screen bar={<>
    <Button kind="line" label="‹ Projects" onPress={() => openScreen({ screenId: SCREENS.home })} />
    <View style={{ flexShrink: 1 }}>
      <Txt size="title" isBold>Unassigned sessions</Txt>
      <Txt size="small" tone="muted">Sessions not yet linked to a project</Txt>
    </View>
  </>}>
    <PageContainer>
      <Frame title="Sessions" subtitle="Click Map to inspect any session’s roadmap">
        <Sessions project={undefined} showHostFilter />
      </Frame>
    </PageContainer>
  </Screen>;
}

/** A project's page: Status hero on top, Execution + Progress in main column, Sessions + Reference in side rail. */
export function Project({ params }: Pick<PluginScreenProps, 'params'>): ReactElement {
  return params.id === undefined ? <NoProject /> : <ProjectPage id={params.id} />;
}
