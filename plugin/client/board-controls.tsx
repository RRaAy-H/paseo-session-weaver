import { useRpc } from '@getpaseo/plugin/client';
import { useMutation } from '@tanstack/react-query';
import { useState, type ReactElement, type ReactNode } from 'react';
import { TextInput, View } from 'react-native';

import type { RpcInput } from '@getpaseo/plugin';
import { describeOption } from './option-effect.ts';
import { entityNames, optionDetailProject } from '../../src/shared/operation-labels.ts';
import { PRIORITIES, STAGES } from '../../src/shared/vocab.ts';
import { stageLabels } from './labels.ts';
import { boardDirectory, boardProject, boardProjects, type BoardDetail, type BoardQuestion } from '../shared/board.ts';
import { boardAnswer, boardDismiss, boardOperate } from '../shared/board-writes.ts';
import { Action, Card, row, useBoard, useBoardQuery, Words } from './board-ui.tsx';

export function Input({ label, value, change, multiline = false }: {
  label: string; value: string; change(value: string): void; multiline?: boolean;
}): ReactElement {
  const { theme: { colors } } = useBoard();
  return <View style={{ gap: 3 }}><Words tone="muted">{label}</Words><TextInput accessibilityLabel={label} value={value}
    onChangeText={change} multiline={multiline} style={{ color: colors.foreground, backgroundColor: colors.surface0, borderColor: colors.border,
      borderWidth: 1, borderRadius: 6, padding: 9, minHeight: multiline ? 64 : 38 }} /></View>;
}

export type Choice = { value: string; label: string };
export function Choices({ label, choices, value, choose }: {
  label: string; choices: Choice[]; value: string; choose(value: string): void;
}): ReactElement {
  const [filter, setFilter] = useState('');
  const limit = 12;
  const matches = choices.filter(c => c.label.toLowerCase().includes(filter.trim().toLowerCase()) || c.value === value);
  const shown = matches.slice(0, limit);
  const selected = matches.find(c => c.value === value);
  if (selected && !shown.includes(selected)) shown.push(selected);
  return <View style={{ gap: 5 }}><Words tone="muted">{label}</Words>
    {choices.length > limit && <Input label={'Filter ' + label} value={filter} change={setFilter} />}
    <View style={row}>{shown.map(c => <Action key={c.value} label={c.label} selected={value === c.value} onPress={() => choose(c.value)} />)}</View>
    {!shown.length && <Words tone="muted">No matching options</Words>}
    {matches.length > shown.length && <Words tone="muted">Plus {matches.length - shown.length} more. Type to narrow the results.</Words>}
  </View>;
}

type Outcome = { status: string; message?: string; warnings?: string[] } | { ok: true } | { accepted: true };
export function WriteButton({ label, run, confirm, disabled, saved, onSaved }: {
  label: string; run(): Promise<Outcome>; confirm?: string; disabled?: boolean; saved?: string; onSaved?(): void;
}): ReactElement {
  const [confirming, setConfirming] = useState(false);
  const write = useMutation({ mutationFn: async () => {
    const outcome = await run();
    if ('status' in outcome && outcome.status === 'rejected') throw new Error(outcome.message);
    return outcome;
  }, onSuccess: () => { setConfirming(false); onSaved?.(); }, retry: false });
  return <View style={{ gap: 4, alignSelf: 'flex-start', maxWidth: '100%' }}>
    {confirming && <Words tone="warning">{confirm}</Words>}
    <View style={row}><Action label={write.isPending ? 'Saving…' : confirming ? 'Confirm ' + label : label}
      disabled={disabled || write.isPending} onPress={() => {
        if (confirm && !confirming) { write.reset(); setConfirming(true); }
        else write.mutate();
      }} />
      {confirming && <Action label="Cancel" disabled={write.isPending} onPress={() => { setConfirming(false); write.reset(); }} />}</View>
    {write.isError && <Words tone="warning">{write.error.message}</Words>}
    {write.isSuccess && saved && <Words tone="muted">{saved}</Words>}
    {write.data && 'warnings' in write.data && write.data.warnings?.map(warning => <Words key={warning} tone="warning">{warning}</Words>)}
  </View>;
}

export function Disclosure({ label, children }: { label: string; children(close: () => void): ReactNode }): ReactElement {
  const [isOpen, setOpen] = useState(false);
  return <View style={{ gap: 6 }}><Action label={isOpen ? 'Close · ' + label : label} selected={isOpen} onPress={() => setOpen(!isOpen)} />
    {isOpen && <Card>{children(() => setOpen(false))}</Card>}</View>;
}

type Field = { name: string; label: string; initial?: string; choices?: Choice[]; numeric?: boolean; nullable?: boolean; multiline?: boolean };
function Fields({ fields, op, args, editing, close }: {
  fields: Field[]; op: RpcInput<typeof boardOperate>['op']; args: Record<string, unknown>; editing?: boolean; close(): void;
}): ReactElement {
  const operate = useRpc(boardOperate);
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(fields.map(f => [f.name, f.initial ?? ''])));
  // Keep the original values while typing: sending untouched fields would acquire user locks or overwrite a concurrent edit.
  const [original] = useState(values);
  const changed = fields.filter(f => values[f.name] !== original[f.name]);
  return <>{fields.map(field => {
    const change = (value: string) => setValues(prior => ({ ...prior, [field.name]: value }));
    return field.choices ? <Choices key={field.name} label={field.label} choices={field.choices} value={values[field.name]} choose={change} />
      : <Input key={field.name} label={field.label} value={values[field.name]} change={change} multiline={field.multiline} />;
  })}
    <WriteButton label={editing ? 'Save changes' : 'Create'} disabled={editing && !changed.length} onSaved={close} run={() => {
      const submitted = editing ? changed : fields.filter(f => values[f.name] !== '');
      const patch = Object.fromEntries(submitted.map(f => {
        const value = values[f.name].trim();
        return [f.name, !value && (f.nullable || f.numeric) ? null : f.numeric ? Number(value) : value];
      }));
      return operate({ op, args: op === 'update_project' ? { ...args, fields: patch } : { ...args, ...patch } });
    }} />
  </>;
}

const priority = [{ label: 'Unset', value: '' }, ...PRIORITIES.map(value => ({ label: value, value }))];
const stages = STAGES.filter(s => s !== 'merged').map(value => ({ value, label: stageLabels[value] }));
const itemStatuses = [{ value: 'todo', label: 'To do' }, { value: 'doing', label: 'In progress' }, { value: 'done', label: 'Done' }];
const kinds = [{ value: 'technical', label: 'Technical' }, { value: 'user', label: 'Needs your input' }, { value: 'external', label: 'External dependency' }];
const fieldLabels: Record<string, string> = { title: 'Title', summary: 'Summary', why: 'Purpose', done_criteria: 'Success criteria', priority: 'Priority',
  status: 'Status', position: 'Position', milestone_id: 'Milestone' };

function Locks({ table, id, locks }: { table: string; id: string; locks: string[] }): ReactElement {
  const operate = useRpc(boardOperate);
  return <View style={row}>{locks.map(field => <WriteButton key={field} label={'Unlock ' + (fieldLabels[field] ?? field)}
    run={() => operate({ op: 'unlock_field', args: { table, id, field } })} />)}</View>;
}
export function ProjectEditor({ project }: { project?: BoardDetail }): ReactElement {
  return <Disclosure label={project ? 'Edit project' : 'New project'}>{close => <ProjectForm project={project} close={close} />}</Disclosure>;
}
export function ProjectForm({ project, close }: { project?: BoardDetail; close(): void }): ReactElement {
  const fields: Field[] = (['title', 'summary', 'why', 'done_criteria'] as const).map(name => ({
    name, label: fieldLabels[name], initial: String(project?.[name] ?? ''), multiline: name !== 'title',
  }));
  fields.push({ name: 'priority', label: 'Priority', initial: project?.priority ?? '', choices: priority, nullable: true });
  if (!project) fields.push({ name: 'stage', label: 'Stage', initial: 'idea', choices: stages });
  return <>
    <Fields fields={fields} op={project ? 'update_project' : 'create_project'} args={project ? { project: project.id } : {}} editing={!!project} close={close} />
    {project && <Locks table="projects" id={project.id} locks={project.locks} />}
  </>;
}

export function StageEditor({ project }: { project: BoardDetail }): ReactElement {
  return <Disclosure label="Change stage">{close => <Fields fields={[{ name: 'stage', label: 'Stage', initial: project.stage, choices: stages }]}
    op="transition_stage" args={{ project: project.id }} editing close={close} />}</Disclosure>;
}

type ItemKind = 'milestone' | 'todo' | 'decision' | 'blocker';
const items = {
  milestone: { label: 'milestone', save: 'upsert_milestone', remove: 'delete_milestone' },
  todo: { label: 'task', save: 'upsert_todo', remove: 'delete_todo' },
  decision: { label: 'decision', save: 'record_decision', remove: 'delete_decision' },
  blocker: { label: 'blocker', save: 'set_blocker', remove: 'delete_blocker' },
} as const;
type EditableItem = { id: string; title?: string; text?: string; status?: string; kind?: string; priority?: string | null;
  position?: number; milestone_id?: string | null; locks?: string[] };
export function ItemEditor({ project, kind, item }: { project: BoardDetail; kind: ItemKind; item?: EditableItem }): ReactElement {
  const operate = useRpc(boardOperate);
  const spec = items[kind];
  const args = { project: project.id, ...(item ? { id: item.id } : {}) };
  const isTask = kind === 'milestone' || kind === 'todo';
  const fields: Field[] = [{ name: isTask ? 'title' : 'text', label: isTask ? 'Title' : 'Details', initial: item?.title ?? item?.text }];
  if (isTask) fields.push({ name: 'status', label: 'Status', initial: item?.status ?? 'todo', choices: itemStatuses });
  if (kind === 'milestone') fields.push({ name: 'position', label: 'Position', initial: item?.position?.toString(), numeric: true });
  if (kind === 'todo') fields.push({ name: 'priority', label: 'Priority', initial: item?.priority ?? '', nullable: true, choices: priority },
    { name: 'milestone_id', label: 'Milestone', initial: item?.milestone_id ?? '', nullable: true,
      choices: [{ value: '', label: 'None' }, ...project.milestones.map(m => ({ value: m.id, label: m.title }))] });
  if (kind === 'blocker') fields.push({ name: 'kind', label: 'Blocker type', initial: item?.kind ?? 'technical', choices: kinds });
  const label = (item ? 'Manage ' : kind === 'decision' ? 'Record ' : 'Add ') + spec.label;
  return <Disclosure label={label}>{close => <>
    {(!item || kind !== 'decision') && <Fields fields={fields} op={spec.save} args={args} editing={!!item} close={close} />}
    {item?.locks && <Locks table={kind === 'todo' ? 'todos' : 'milestones'} id={item.id} locks={item.locks} />}
    {kind === 'blocker' && item?.status === 'open' && <WriteButton label="Clear blocker" run={() => operate({ op: 'clear_blocker', args })} onSaved={close} />}
    {item && <WriteButton label={'Delete ' + spec.label} confirm={'Delete “' + (item.title ?? item.text) + '”?'} run={() => operate({ op: spec.remove, args })} onSaved={close} />}
    {kind === 'decision' && item && <ItemEditor project={project} kind="decision" />}
  </>}</Disclosure>;
}

function OptionEffect({ option, owner, project }: { option: BoardQuestion['options'][number]; owner?: string; project?: BoardDetail }): ReactElement {
  const id = optionDetailProject(option, owner);
  const detail = useBoardQuery(boardProject, { id: id ?? '' }, !!id && id !== project?.id);
  const args = option.args;
  const projectRefs = [args?.project, args?.target, args?.source, args?.merge_into, args?.table === 'projects' ? args.id : null];
  const projects = useBoardQuery(boardProjects, {}, projectRefs.some(ref => typeof ref === 'string' && ref !== project?.id));
  const sessions = useBoardQuery(boardDirectory, {}, !!(option.args?.session || option.args?.from_session || option.args?.sessions));
  const current = id && id !== project?.id && detail.data && 'value' in detail.data ? detail.data.value : project;
  const titles = projects.data && 'value' in projects.data ? projects.data.value.map(p => [p.id, p.title] as const) : [];
  const names = entityNames(titles, current ?? undefined, sessions.data && 'value' in sessions.data ? sessions.data.value : []);
  return <Words tone="muted">{describeOption(option, names)}</Words>;
}

export function QuestionActions({ question, project, draft }: { question: BoardQuestion; project?: BoardDetail; draft?: { text: string; change(text: string): void } }): ReactElement {
  const answer = useRpc(boardAnswer);
  const dismiss = useRpc(boardDismiss);
  const [localText, setLocalText] = useState('');
  const text = draft?.text ?? localText;
  return <View style={{ gap: 6 }}>
    {question.recommended !== null && <Words tone="muted">Recommended · {question.options[question.recommended]?.label} {question.recommend_reason}</Words>}
    {question.kind === 'text' && <Input label="Your answer" value={text} change={draft?.change ?? setLocalText} />}
    {(question.kind === 'text' ? question.options.slice(0, 1) : question.options).map((option, index) => <View key={index} style={{ gap: 3 }}>
      {option.detail && <Words>{option.detail}</Words>}
      <OptionEffect option={option} owner={typeof question.project_id === 'string' ? question.project_id : undefined} project={project} />
      <WriteButton label={question.kind === 'text' ? 'Submit answer' : option.label} disabled={question.kind === 'text' && !text.trim()}
        run={() => answer({ id: question.id, answer: question.kind === 'text' ? { text } : { option_index: index } })} />
    </View>)}
    <WriteButton label="Dismiss question" run={() => dismiss({ id: question.id })} />
  </View>;
}
