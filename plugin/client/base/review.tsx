import type { RpcOutput } from '@getpaseo/plugin';
import { useRpc } from '@getpaseo/plugin/client';
import { useState, type ReactElement, type ReactNode } from 'react';
import { Pressable, View } from 'react-native';

import { TEMPLATES } from '../../../src/domain/modules/templates.ts';
import { PRIORITIES, type Priority } from '../../../src/shared/vocab.ts';
import { baseBriefing, baseHome, baseProject, baseProjectChanges, baseSeen } from '../../shared/base.ts';

import { projectRoute, SCREENS } from './address.ts';
import { useBase, useBaseQuery, useOperate } from './data.ts';
import {
  Box, BoxRow, Button, HealthBar, LinkButton, Loaded, PriorityTag, Screen, SectionHeader, SessionMarks, Spacer, TemplateLabel, Txt, UndoNotice, useLayout,
} from './ui.tsx';

type Line = Extract<RpcOutput<typeof baseHome>, { value: unknown }>['value']['lines'][number];
type Board = NonNullable<Extract<RpcOutput<typeof baseProject>, { value: unknown }>['value']>;
type Change = Extract<RpcOutput<typeof baseProjectChanges>, { value: unknown }>['value']['changes'][number];
/** What the user chose for a project. Nothing is written until the review is finished, so a choice can be changed. */
type Decision = { action: 'continue' } | { action: 'reprioritize'; priority: Priority } | { action: 'park' };
/** A module's items below the line that the user cleared during this review, and the event that undoes it. */
type Cleared = { count: number; eventId: number };

const LANGUAGE = 'en';
const BRIEFING = -1;
const CHANGE_LABELS: Record<Change['op'], string> = {
  add_module_item: 'Added', edit_module_item: 'Changed', rank_module_items: 'Reordered', complete_module_item: 'Marked done', supersede_module_item: 'Superseded',
};

/** `focus` is how many projects the review will go through. */
function Briefing({ focus, onStart }: { focus: number; onStart(): void }): ReactElement {
  const briefing = useBaseQuery(baseBriefing, { language: LANGUAGE });
  const markSeen = useRpc(baseSeen);
  return <Loaded query={briefing}>{({ items, omitted, through_event_id }) => <>
    <Txt size="title" isBold>Right now in {items.length} {items.length === 1 ? 'sentence' : 'sentences'}</Txt>
    <Txt size="small" tone="muted" style={{ marginTop: 2, marginBottom: 12 }}>The briefing: what is most worth knowing right now, ranked. Steward and the voice agent read the same list.</Txt>
    <Box>
      {items.map((item, index) => <View key={index} style={{ flexDirection: 'row', gap: 8, paddingVertical: 8, paddingHorizontal: 12 }}>
        <Txt tone="muted" style={{ width: 20 }}>{index + 1}</Txt>
        <Txt style={{ flex: 1 }}>{item.sentence}</Txt>
      </View>)}
      {items.length === 0 && <BoxRow><Txt size="row" tone="muted">No session waits for you, and no position changed since your last visit.</Txt></BoxRow>}
      {omitted > 0 && <BoxRow><Txt size="small" tone="muted">{omitted} more below these.</Txt></BoxRow>}
    </Box>
    <Actions>
      <Button size="large" kind="primary" isDisabled={focus === 0} label={focus === 0 ? 'No Focus project to review' : `Start review · ${focus} Focus ${focus === 1 ? 'project' : 'projects'}`}
        // The user has now read the briefing, so the next one starts after it.
        onPress={() => { void markSeen({ through: through_event_id }); onStart(); }} />
    </Actions>
  </>}</Loaded>;
}

/** The row of buttons that ends a step, under a line. */
function Actions({ children }: { children: ReactNode }): ReactElement {
  const { colors } = useBase().theme;
  return <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: 18, paddingTop: 14, borderTopWidth: 1, borderColor: colors.border }}>{children}</View>;
}

function ChangeRow({ change, onUndone }: { change: Change; onUndone(isUndone: boolean): void }): ReactElement {
  const { run, isRunning, error } = useOperate();
  const { colors } = useBase().theme;
  const isNarrow = useLayout() !== 'desktop';
  const isUndone = change.reverted_by !== null;
  // Undoing writes a revert event, and reverting that event brings the change back. The change then names no revert,
  // so undoing it once more reverts the redo, which is kept here.
  const [redoneBy, setRedoneBy] = useState<number>();
  async function toggle(): Promise<void> {
    const applied = await run({ op: 'revert_event', args: { event_id: change.reverted_by ?? redoneBy ?? change.event_id } });
    if (!applied) return;
    setRedoneBy(isUndone ? applied.event_id! : undefined);
    onUndone(!isUndone);
  }
  const kind = <View style={{ width: isNarrow ? undefined : 78, alignItems: 'flex-start' }}>
    <View style={{ paddingHorizontal: 5, borderRadius: 4, borderWidth: 1, borderColor: colors.border }}><Txt size="tiny" tone="muted">{CHANGE_LABELS[change.op]}</Txt></View>
  </View>;
  return <View style={{ paddingVertical: 6, paddingHorizontal: 10, gap: 3 }}>
    {isNarrow && kind}
    <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 10 }}>
      {!isNarrow && kind}
      <Txt size="row" tone={isUndone ? 'muted' : 'normal'} style={{ flex: 1 }}>
        <Txt size="row" tone={isUndone ? 'muted' : 'normal'} isStruck={isUndone}>{change.text}</Txt> <Txt size="small" tone="muted">{change.list}</Txt>
      </Txt>
      <LinkButton label={isUndone ? 'Redo' : 'Undo'} isDisabled={isRunning} onPress={() => void toggle()} />
    </View>
    {error !== '' && <Txt size="small" tone="warning">{error}</Txt>}
  </View>;
}

function Changes({ project, onUndone }: { project: string; onUndone(eventId: number, isUndone: boolean): void }): ReactElement {
  const week = useBaseQuery(baseProjectChanges, { project });
  return <>
    <SectionHeader title="The model changed this week" count={week.data && 'value' in week.data ? week.data.value.changes.length : undefined} />
    <Loaded query={week}>{({ changes }) => <Box>
      {changes.map((change) => <ChangeRow key={change.event_id} change={change} onUndone={(isUndone) => onUndone(change.event_id, isUndone)} />)}
      {changes.length === 0 && <BoxRow><Txt size="row" tone="muted">Nothing changed this week.</Txt></BoxRow>}
    </Box>}</Loaded>
  </>;
}

function BelowLineRow({ project, module, count, cleared, onCleared }: {
  project: string; module: Board['modules'][number]; count: number; cleared: Cleared | undefined; onCleared(cleared: Cleared | undefined): void;
}): ReactElement {
  const { run, isRunning, error } = useOperate();
  async function clear(): Promise<void> {
    const applied = await run({ op: 'clear_module_overflow', args: { project, module: module.id } });
    if (applied) onCleared({ count, eventId: applied.event_id! });
  }
  async function restore(): Promise<void> {
    if (await run({ op: 'revert_event', args: { event_id: cleared!.eventId } })) onCleared(undefined);
  }
  return <View>
    <BoxRow>
      <Txt size="row" tone={cleared ? 'muted' : 'normal'} style={{ flex: 1 }}>{module.label}</Txt>
      <Txt size="small" tone="muted">{cleared ? `cleared ${cleared.count}` : `${count} ${count === 1 ? 'item' : 'items'}`}</Txt>
      <LinkButton label={cleared ? 'Undo' : 'Clear'} isDisabled={isRunning} onPress={() => void (cleared ? restore() : clear())} />
    </BoxRow>
    {error !== '' && <View style={{ paddingHorizontal: 10, paddingBottom: 6 }}><Txt size="small" tone="warning">{error}</Txt></View>}
  </View>;
}

/** The model's note that the project now looks like another kind; only the user switches, and the switch can be undone. */
function TemplateRemark({ board }: { board: Board }): ReactElement | null {
  const { colors } = useBase().theme;
  const { run, isRunning, error } = useOperate();
  const isNarrow = useLayout() !== 'desktop';
  const [isConfirming, setConfirming] = useState(false);
  // Once switched the remark is gone from the project, so what the notice says and undoes is kept here.
  const [switched, setSwitched] = useState<{ to: string; eventId: number }>();
  const remark = board.project.template_remark;
  if (switched !== undefined) return <View style={{ marginTop: 10 }}><UndoNotice text={`Switched to ${switched.to}.`} isDisabled={isRunning}
    onUndo={() => void run({ op: 'revert_event', args: { event_id: switched.eventId } }).then((applied) => { if (applied) setSwitched(undefined); })} /></View>;
  if (remark === null) return null;
  const label = TEMPLATES[remark.template].label;
  return <View style={{
    flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, marginTop: 14, paddingVertical: 8, paddingHorizontal: 10, borderWidth: 1, borderLeftWidth: 3,
    borderColor: colors.border, borderLeftColor: colors.foregroundMuted, borderTopRightRadius: 7, borderBottomRightRadius: 7,
  }}>
    <Txt style={isNarrow ? { flexBasis: '100%' } : { flex: 1 }}>The model thinks this now looks like {label}: {remark.reason}</Txt>
    {isConfirming
      ? <><Button size="small" kind="primary" label={`Switch to ${label}`} isDisabled={isRunning}
        onPress={() => void run({ op: 'set_template', args: { project: board.project.id, template: remark.template } }).then((applied) => { if (applied) setSwitched({ to: label, eventId: applied.event_id! }); })} />
        <Button size="small" kind="line" label="Keep" onPress={() => setConfirming(false)} /></>
      : <Button size="small" kind="line" label={`Switch to ${label}…`} onPress={() => setConfirming(true)} />}
    {error !== '' && <Txt size="small" tone="warning" style={{ flexBasis: '100%' }}>{error}</Txt>}
  </View>;
}

function Step({ line, decision, cleared, onDecide, onCleared, onUndone, onMove }: {
  line: Line; decision: Decision | undefined; cleared(module: string): Cleared | undefined; onDecide(decision: Decision): void;
  onCleared(module: string, cleared: Cleared | undefined): void; onUndone(eventId: number, isUndone: boolean): void; onMove(by: number): void;
}): ReactElement {
  const { openScreen } = useBase();
  const isNarrow = useLayout() !== 'desktop';
  const [isChoosingPriority, setChoosingPriority] = useState(false);
  const project = useBaseQuery(baseProject, { id: line.project_id, language: LANGUAGE });
  const action = (name: Decision['action'], label: string, onPress: () => void): ReactNode =>
    <Button size="large" label={label} kind={decision ? (decision.action === name ? 'primary' : 'plain') : name === 'continue' ? 'primary' : 'plain'} onPress={onPress} />;
  return <Loaded query={project}>{(board) => {
    if (board === null) return <><Txt tone="muted">{line.title} no longer exists.</Txt><Actions><Button kind="line" label="Skip project" onPress={() => onMove(1)} /></Actions></>;
    const below = board.modules.map((module) => ({ module, count: module.slots.reduce((sum, slot) => sum + slot.below_line, 0) }))
      .filter(({ module, count }) => count > 0 || cleared(module.id) !== undefined);
    return <>
      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 4 }}>
        <HealthBar health={board.health} /><Txt size="title" isBold style={{ flexShrink: 1 }}>{board.project.title}</Txt>
        {board.project.template && <TemplateLabel template={board.project.template} />}
        {board.project.area !== null && <Txt size="small" tone="muted">{board.project.area}</Txt>}
        {board.project.priority && <PriorityTag priority={board.project.priority} />}
        <Spacer /><LinkButton label="Open project ›" onPress={() => openScreen(projectRoute(board.project.id))} />
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 14, rowGap: 6 }}>
        <Txt isBold tone={board.position === null ? 'muted' : 'normal'}>{board.position ?? 'No position yet'}</Txt><SessionMarks counts={board.sessions} />
      </View>
      <TemplateRemark board={board} />
      <Changes project={board.project.id} onUndone={onUndone} />
      <SectionHeader title="Below the line" count={below.reduce((sum, { module, count }) => sum + (cleared(module.id) ? 0 : count), 0)} note="kept, not shown; the model never deletes" />
      <Box>
        {below.map(({ module, count }) => <BelowLineRow key={module.id} project={board.project.id} module={module} count={count} cleared={cleared(module.id)}
          onCleared={(change) => onCleared(module.id, change)} />)}
        {below.length === 0 && <BoxRow><Txt size="row" tone="muted">Nothing sits below the line.</Txt></BoxRow>}
      </Box>
      <Actions>
        {action('continue', 'Continue', () => onDecide({ action: 'continue' }))}
        {action('reprioritize', 'Reprioritize', () => setChoosingPriority(!isChoosingPriority))}
        {action('park', 'Park', () => onDecide({ action: 'park' }))}
        {isChoosingPriority && <>
          <Txt size="small" tone="muted">New priority</Txt>
          {PRIORITIES.filter((priority) => priority !== board.project.priority).map((priority) =>
            <Button key={priority} kind="line" label={priority} onPress={() => onDecide({ action: 'reprioritize', priority })} />)}
        </>}
        {isNarrow ? <View style={{ flexBasis: '100%' }} /> : <Spacer />}
        {decision && <Txt size="small" tone="muted">
          {decision.action === 'reprioritize' ? `Reprioritize ${board.project.priority ?? 'unset'} → ${decision.priority}` : decision.action === 'park' ? 'Park' : 'Continue'}
        </Txt>}
        <Button kind="line" label="‹ Previous" onPress={() => onMove(-1)} />
        <Button kind="line" label={decision ? 'Next ›' : 'Skip project'} onPress={() => onMove(1)} />
      </Actions>
    </>;
  }}</Loaded>;
}

function Summary({ queue, decisions, undone, cleared, onGoTo }: {
  queue: Line[]; decisions: Record<string, Decision>; undone: number; cleared: number; onGoTo(step: number): void;
}): ReactElement {
  const { openScreen } = useBase();
  const write = useOperate();
  const [applied, setApplied] = useState<string[]>([]);
  const pending = queue.filter((line) => !applied.includes(line.project_id) && decisions[line.project_id] !== undefined && decisions[line.project_id].action !== 'continue');
  async function finish(): Promise<void> {
    for (const line of pending) {
      const decision = decisions[line.project_id];
      const done = await write.run(decision.action === 'reprioritize'
        ? { op: 'set_priority', args: { project: line.project_id, priority: decision.priority } }
        : { op: 'transition_stage', args: { project: line.project_id, stage: 'parked' } });
      // What was written stays written: pressing again after a refusal continues with the rest.
      if (!done) return;
      setApplied((earlier) => [...earlier, line.project_id]);
    }
    openScreen({ screenId: SCREENS.home });
  }
  const groups: Array<[Decision['action'] | undefined, string]> = [['continue', 'Continue'], ['reprioritize', 'Reprioritize'], ['park', 'Park'], [undefined, 'Skipped']];
  return <>
    <Txt size="title" isBold>Review complete</Txt>
    <Txt size="small" tone="muted" style={{ marginTop: 2 }}>{queue.length} {queue.length === 1 ? 'project' : 'projects'} · priorities and parking are written when you finish</Txt>
    {groups.map(([action, label]) => {
      const lines = queue.filter((line) => decisions[line.project_id]?.action === action);
      return lines.length > 0 && <View key={label}>
        <SectionHeader title={label} count={lines.length} />
        <Box>{lines.map((line) => {
          const decision = decisions[line.project_id];
          return <BoxRow key={line.project_id}>
            <Txt lines={1} style={{ flexShrink: 1 }}>{line.title}</Txt>{line.template && <TemplateLabel template={line.template} />}
            {decision?.action === 'reprioritize' && <Txt size="small" tone="muted">{line.priority ?? 'unset'} → {decision.priority}</Txt>}
            {applied.includes(line.project_id) && <Txt size="small" tone="muted">written</Txt>}
            <Spacer /><LinkButton label="Change" isDisabled={applied.includes(line.project_id)} onPress={() => onGoTo(queue.indexOf(line))} />
          </BoxRow>;
        })}</Box>
      </View>;
    })}
    <SectionHeader title="Also done" />
    <Box>
      <BoxRow><Txt size="row" tone="muted" style={{ width: 150 }}>Model changes undone</Txt><Txt>{undone}</Txt></BoxRow>
      <BoxRow><Txt size="row" tone="muted" style={{ width: 150 }}>Cleared below the line</Txt><Txt>{cleared} {cleared === 1 ? 'item' : 'items'}</Txt></BoxRow>
    </Box>
    {write.error !== '' && <Txt size="small" tone="warning" style={{ marginTop: 10 }}>{write.error}</Txt>}
    <Actions>
      <Button size="large" kind="primary" isDisabled={write.isRunning} onPress={() => void finish()}
        label={pending.length === 0 ? 'Finish review' : `Finish and write ${pending.length} ${pending.length === 1 ? 'change' : 'changes'}`} />
      <Button size="large" kind="line" label={`‹ Back to ${queue.length} of ${queue.length}`} onPress={() => onGoTo(queue.length - 1)} />
    </Actions>
  </>;
}

function Bar({ queue, step, decisions, onGoTo }: { queue: Line[]; step: number; decisions: Record<string, Decision>; onGoTo(step: number): void }): ReactElement {
  const { openScreen, theme: { colors } } = useBase();
  const isNarrow = useLayout() !== 'desktop';
  const progress = <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flexBasis: isNarrow ? '100%' : undefined }}>
    <View style={{ flexDirection: 'row', gap: 3 }}>
      {queue.map((line, index) => <Pressable key={line.project_id} accessibilityRole="button" accessibilityLabel={line.title} hitSlop={{ top: 8, bottom: 8 }} onPress={() => onGoTo(index)}
        style={{ width: isNarrow ? 14 : 22, height: 6, borderRadius: 2, backgroundColor: index === step ? colors.accent : decisions[line.project_id] ? colors.foregroundMuted : colors.border }} />)}
    </View>
    <Txt isBold>{step === BRIEFING ? 'Briefing' : step === queue.length ? 'Done' : `${step + 1} of ${queue.length}`}</Txt>
  </View>;
  const exit = <Button kind="line" label="Exit" onPress={() => openScreen({ screenId: SCREENS.home })} />;
  if (isNarrow) return <><Txt size="title" isBold>Weekly review</Txt><Spacer />{exit}{progress}</>;
  return <><View><Txt size="title" isBold>Weekly review</Txt><Txt size="small" tone="muted">Focus projects, by priority</Txt></View><Spacer />{progress}{exit}</>;
}

/** The weekly review: the briefing, then the Focus projects one at a time, then what was decided. */
export function Review(): ReactElement {
  const home = useBaseQuery(baseHome, { language: LANGUAGE });
  // The Focus projects as they were when the review started: a decision must not reshuffle the ones still to come.
  const [queue, setQueue] = useState<Line[]>([]);
  const [step, setStep] = useState(BRIEFING);
  const [decisions, setDecisions] = useState<Record<string, Decision>>({});
  const [undone, setUndone] = useState<number[]>([]);
  // By project and module, as `project/module`.
  const [cleared, setCleared] = useState<Record<string, Cleared>>({});
  const goTo = (next: number): void => setStep(Math.max(BRIEFING, Math.min(queue.length, next)));
  const line = queue[step];

  return <Screen bar={<Bar queue={queue} step={step} decisions={decisions} onGoTo={goTo} />}>
    <View style={{ width: '100%', maxWidth: 820, alignSelf: 'center' }}>
      {step === BRIEFING
        ? <Loaded query={home}>{({ lines }) => {
          const focus = queue.length > 0 ? queue : lines.filter((each) => each.tier === 'focus');
          return <Briefing focus={focus.length} onStart={() => { setQueue(focus); setStep(0); }} />;
        }}</Loaded>
        : step === queue.length
          ? <Summary queue={queue} decisions={decisions} undone={undone.length} cleared={Object.values(cleared).reduce((sum, { count }) => sum + count, 0)} onGoTo={goTo} />
          : <Step key={line.project_id} line={line} decision={decisions[line.project_id]} onMove={(by) => goTo(step + by)}
            cleared={(module) => cleared[line.project_id + '/' + module]}
            onDecide={(decision) => { setDecisions({ ...decisions, [line.project_id]: decision }); goTo(step + 1); }}
            onUndone={(eventId, isUndone) => setUndone(isUndone ? [...undone, eventId] : undone.filter((id) => id !== eventId))}
            onCleared={(module, change) => {
              const key = line.project_id + '/' + module;
              setCleared(change ? { ...cleared, [key]: change } : Object.fromEntries(Object.entries(cleared).filter(([other]) => other !== key)));
            }} />}
    </View>
  </Screen>;
}
