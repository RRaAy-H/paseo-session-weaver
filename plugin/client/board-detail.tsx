import { useRpc, useWorkspace, type PluginScreenProps, type PluginWorkspacePanelProps } from '@getpaseo/plugin/client';
import { useState, type ReactElement, type ReactNode } from 'react';
import { View } from 'react-native';

import { entityNames } from '../../src/shared/operation-labels.ts';
import { actorLabel, entityLabel, opLabel, stageLabels } from './labels.ts';
import { boardItem, boardProject, boardSession, boardTurn, boardWorkspace, type BoardDetail, type BoardProjectCard } from '../shared/board.ts';
import { boardOperate } from '../shared/board-writes.ts';
import { Disclosure, ItemEditor, ProjectEditor, QuestionActions, StageEditor, WriteButton } from './board-controls.tsx';
import { blockingNow } from './project-board-model.ts';
import { useOpenSteward } from './steward.tsx';
import { ProjectTimeline } from './project-timeline.tsx';
import { Reference } from './board-reference.tsx';
import { groupWorkSources, referenceLabel } from './work-sources.ts';
import { LinkEditor } from './board-links.tsx';
import { MergeEditor } from './board-merge.tsx';
import { Action, BoardTime, Card, openAddress, Page, Provenance, Read, Tabs, row, useBoard, useBoardQuery, Words } from './board-ui.tsx';

const statusLabel: Record<string, string> = {
  todo: 'To do', doing: 'In progress', done: 'Done', open: 'Open', cleared: 'Cleared', working: 'Running', blocked: 'Needs input',
  idle: 'Idle', offline: 'Offline', ended: 'Ended', purged: 'Cleared', user: 'User', assistant: 'Assistant', tool: 'Tool',
};
type LedgerRow = { id: string; created_at: string; created_by: string; checked_at?: string | null; checked_ref?: string | null };
function LedgerEntry({ entry, title, status, evidence = [], children }: { children?: ReactNode; entry: LedgerRow; title: string; status?: string; evidence?: string[] }) {
  return <Card><Words>{title}</Words><Provenance prefix={status ? (statusLabel[status] ?? status) + ' · ' : ''} actor={entry.created_by} at={entry.created_at} checked={entry.checked_at} />
    {[...new Set([...evidence, ...(entry.checked_ref ? [entry.checked_ref] : [])])].map(ref => <Reference key={ref} address={ref} />)}{children}</Card>;
}

function ProjectBrief({ project, action, children, showFields = true }: { project: BoardProjectCard; action?: ReactNode; children?: ReactNode; showFields?: boolean }): ReactElement {
  const { layout } = useBoard();
  const fields = [['summary', 'Brief'], ['why', 'Purpose'], ['done_criteria', 'Success criteria']] as const;
  return <>
    <View style={{ ...row, justifyContent: 'space-between' }}><View style={{ flexShrink: 1 }}><Words tone="title">{project.title}</Words></View>{action}</View>
    <Words tone="muted">{stageLabels[project.stage]} · {project.priority ?? 'No priority'}</Words>
    {children}
    {showFields && <View style={{ flexDirection: layout.compact ? 'column' : 'row', gap: 12 }}>
      {fields.map(([field, label]) => project[field] && <View key={field} style={{ flexGrow: 1, flexBasis: layout.compact ? 'auto' : 0 }}>
        <Card><Words tone="heading">{label}</Words><Words>{project[field]}</Words>
          <Provenance actor={project.locks.includes(field) ? 'user' : project.created_by} at={project.last_activity_at} /></Card>
      </View>)}
    </View>}
  </>;
}

type Contribution = BoardDetail['contributions'][number];
type WorkItem = BoardDetail['todos'][number];

function WorkItemSources({ item, entity, project, sessions }: {
  item: WorkItem; entity: string; project: BoardDetail; sessions: ReadonlyMap<string, NonNullable<Contribution['session']>>;
}) {
  const sources = groupWorkSources(project.work_evidence?.[entity + ':' + item.id] ?? [], item.checked_ref, sessions, project.evidence_sessions);
  if (!sources.sessions.length && !sources.other.length) return null;
  return <View style={{ gap: 6 }}>
    <Words tone="muted">{entity === 'todos' ? 'Task sources' : 'Milestone sources'}</Words>
    {sources.sessions.map(({ session, references }) => <View key={session.short_id} style={row}>
      <Reference address={'s:' + session.short_id} label={session.title || 'Session ' + session.short_id} />
      {references.map(ref => <Reference key={ref} address={ref} label={referenceLabel(ref, true)} />)}
    </View>)}
    {!!sources.other.length && <View style={row}>{sources.other.map(ref => <Reference key={ref} address={ref} />)}</View>}
  </View>;
}

function ProjectWork({ project, sessions }: {
  project: BoardDetail; sessions: ReadonlyMap<string, NonNullable<Contribution['session']>>;
}) {
  const [includeDone, setIncludeDone] = useState(false);
  const completed = project.todos.filter(t => t.status === 'done').length;
  const groups = new Map<string | null, WorkItem[]>(project.milestones.map(m => [m.id, []]));
  const unassigned: WorkItem[] = [];
  for (const task of project.todos) (groups.get(task.milestone_id ?? null) ?? unassigned).push(task);
  const linked = new Map<string, Contribution[]>();
  for (const contribution of project.contributions) {
    if (!contribution.milestone_id) continue;
    const group = linked.get(contribution.milestone_id) ?? [];
    group.push(contribution);
    linked.set(contribution.milestone_id, group);
  }
  function taskCard(t: WorkItem) {
    return <Card key={t.id}><Words>{t.title}</Words>
      <Provenance prefix={[t.priority, statusLabel[t.status] ?? t.status].filter(Boolean).join(' · ') + ' · '}
        actor={t.created_by} at={t.created_at} checked={t.checked_at} />
      <WorkItemSources item={t} entity="todos" project={project} sessions={sessions} />
      <ItemEditor project={project} kind="todo" item={t} />
    </Card>;
  }
  return <>
    <View style={{ ...row, justifyContent: 'space-between' }}>
      <Words tone="heading">{includeDone ? 'Tasks' : 'Open tasks'} · {includeDone ? project.todos.length : project.todos.length - completed}</Words>
      <View style={row}><ItemEditor project={project} kind="todo" /><ItemEditor project={project} kind="milestone" /></View>
    </View>
    {(completed > 0 || project.milestones.some(m => m.status === 'done')) &&
      <Action label={includeDone ? 'Hide completed work' : 'Show completed work'} selected={includeDone} onPress={() => setIncludeDone(!includeDone)} />}
    {!project.todos.length && <Words tone="muted">No tasks yet.</Words>}
    {project.milestones.map(m => {
      const related = linked.get(m.id) ?? [];
      const tasks = groups.get(m.id)!;
      const openTasks = tasks.filter(t => t.status !== 'done');
      if (!includeDone && !openTasks.length && m.status === 'done') return null;
      return <View key={m.id} style={{ gap: 8 }}>
        <Words tone="muted">{m.id === project.current_milestone?.id ? 'Current milestone' : 'Milestone'}</Words>
        <Words tone="heading">{m.title}</Words>
        <Provenance actor={m.created_by} at={m.created_at} checked={m.checked_at}
          prefix={(statusLabel[m.status] ?? m.status) + ' · ' + (tasks.length ? (tasks.length - openTasks.length) + '/' + tasks.length + ' tasks done · ' : '')} />
        <WorkItemSources item={m} entity="milestones" project={project} sessions={sessions} />
        {!!related.length && <><Words tone="muted">Sessions linked to this milestone</Words>
          <View style={row}>{related.map(c => c.session ? <Reference key={c.id} address={'s:' + c.session.short_id} label={c.session.title || c.session.short_id} />
            : <Words key={c.id} tone="muted">{c.session_key} · Session unavailable</Words>)}</View></>}
        <ItemEditor project={project} kind="milestone" item={m} />
        {(includeDone ? tasks : openTasks).map(taskCard)}
      </View>;
    })}
    {unassigned.some(t => includeDone || t.status !== 'done') && <View style={{ gap: 8 }}>
      {!!project.milestones.length && <Words tone="heading">Tasks without a milestone</Words>}
      {unassigned.filter(t => includeDone || t.status !== 'done').map(taskCard)}
    </View>}
  </>;
}

export function ProjectScreen({ params }: PluginScreenProps): ReactElement {
  const ask = useOpenSteward();
  const operate = useRpc(boardOperate);
  const [allDecisions, showAllDecisions] = useState(false);
  const [showCleared, setShowCleared] = useState(false);
  const sections = ['Work', 'Sessions', 'History', 'Manage'] as const;
  const [section, setSection] = useState<typeof sections[number]>('Work');
  const project = useBoardQuery(boardProject, { id: params.id });
  return <Page><Read query={project}>{p => {
    if (!p) return <Words>Project not found.</Words>;
    const names = entityNames([], p);
    const blockedSessions = p.active_sessions.filter(s => s.effective_status === 'blocked');
    const decisions = allDecisions ? p.decisions : p.decisions.slice(0, 3);
    const clearedBlockers = p.blockers.filter(b => b.status !== 'open');
    const openBlockers = blockingNow(p);
    const likelyHandled = p.open_blockers.filter(b => b.likely_handled_at);
    const milestones = new Map(p.milestones.map(m => [m.id, m.title]));
    const sessions = new Map(p.contributions.flatMap(c => c.session ? [[c.session.short_id, c.session] as const] : []));
    return <>
      <ProjectBrief project={p} showFields={section === 'Work'} action={<Action label="Ask Steward" primary onPress={() => ask({ projectId: p.id, projectTitle: p.title })} />}>
        <Tabs options={sections} value={section} change={setSection} counts={{ Sessions: p.contributions.length }} />
      </ProjectBrief>
      {section === 'Manage' && <><ProjectEditor project={p} /><StageEditor project={p} />{p.stage !== 'merged' && <MergeEditor project={p} />}</>}
      {section === 'Work' && <>
        <ProjectTimeline project={p} />
        {(p.pending_questions.length > 0 || blockedSessions.length > 0) && <Words tone="heading">Needs your input</Words>}
        {blockedSessions.map(s => <View key={s.short_id} style={row}><Words tone="muted">Session waiting · {s.machine}</Words>
          <Reference address={'s:' + s.short_id} label={s.title || s.short_id} /></View>)}
        {p.pending_questions.map(q => <Card key={q.id}><Words>{q.prompt}</Words>{q.context && <Words>{q.context}</Words>}
          <Provenance actor={q.created_by} at={q.created_at} />{q.evidence.map(ref => <Reference key={ref} address={ref} />)}<QuestionActions question={q} project={p} /></Card>)}
        {!!openBlockers.length && <><Words tone="heading">Open blockers · {openBlockers.length}</Words><ItemEditor project={p} kind="blocker" />
          {openBlockers.map(b => <LedgerEntry key={b.id} entry={b} title={b.text} evidence={p.work_evidence?.['blockers:' + b.id]}>
            <Words tone="muted">{{ user: 'Waiting for you', external: 'External dependency', technical: 'Technical blocker' }[b.kind] ?? b.kind}</Words>
            <View style={row}><WriteButton label="Resolve blocker" run={() => operate({ op: 'clear_blocker', args: { project: p.id, id: b.id } })} />
              <ItemEditor project={p} kind="blocker" item={b} /></View>
          </LedgerEntry>)}</>}
        {!!likelyHandled.length && <Disclosure label={'Likely handled · ' + likelyHandled.length}>{() => likelyHandled.map(b =>
          <LedgerEntry key={b.id} entry={b} title={b.text} evidence={b.likely_handled_evidence}>
            <Words tone="muted">{b.likely_handled_reason}</Words>
            <View style={row}><WriteButton label="Resolve" run={() => operate({ op: 'clear_blocker', args: { project: p.id, id: b.id } })} />
              <WriteButton label="Still blocking" run={() => operate({ op: 'restore_blocker', args: { project: p.id, id: b.id } })} /></View>
          </LedgerEntry>)}</Disclosure>}
        <ProjectWork project={p} sessions={sessions} />
        <Words tone="heading">Decisions · {p.decisions.length}</Words><ItemEditor project={p} kind="decision" />
        {decisions.map(d => <LedgerEntry key={d.id} entry={d} title={d.text} evidence={[...d.evidence, ...(p.work_evidence?.['decisions:' + d.id] ?? [])]}>
          <ItemEditor project={p} kind="decision" item={d} /></LedgerEntry>)}
        {p.decisions.length > 3 && <Action label={allDecisions ? 'Show latest 3 decisions' : 'Show all ' + p.decisions.length + ' decisions'}
          onPress={() => showAllDecisions(!allDecisions)} />}
        {!openBlockers.length && <ItemEditor project={p} kind="blocker" />}
        {!!clearedBlockers.length && <Action label={(showCleared ? 'Hide' : 'Show') + ' cleared blockers · ' + clearedBlockers.length}
          onPress={() => setShowCleared(!showCleared)} />}
        {showCleared && clearedBlockers.map(b => <LedgerEntry key={b.id} entry={b} title={b.text} status={b.status} evidence={p.work_evidence?.['blockers:' + b.id]}>
          <ItemEditor project={p} kind="blocker" item={b} /></LedgerEntry>)}
      </>}
      {section === 'Sessions' && <><Words tone="heading">Linked sessions · {p.contributions.length}</Words><LinkEditor project={p} />
        {!p.contributions.length && <Words tone="muted">No sessions linked to this project yet.</Words>}
        {p.contributions.map(c => <Card key={c.id}>
          {c.session ? <><Reference address={'s:' + c.session.short_id} label={c.session.title || c.session.short_id} />
            <Words tone="muted">{c.session.machine} · {statusLabel[c.session.effective_status] ?? c.session.effective_status}</Words></>
            : <Words tone="muted">{c.session_key} · Session unavailable</Words>}
          <Words>{c.milestone_id && milestones.has(c.milestone_id) ? 'Milestone · ' + milestones.get(c.milestone_id) : 'Entire project'}</Words>
          {c.summary && <Words>{c.summary}</Words>}
          <BoardTime prefix={(c.actor === 'user' ? 'Confirmed' : 'Inferred') + ' · '} at={c.ts_end ?? c.created_at} />
        </Card>)}
      </>}
      {section === 'History' && <><Words tone="heading">Timeline</Words>
        {!p.events.length && !p.contributions.length && <Words tone="muted">No project history yet.</Words>}
      {[...p.events.map(e => ({ undo: e.reverted_by === null ? e.id : null, key: 'e' + e.id, at: e.occurred_at, text: [opLabel(e.op, 'Project update'), entityLabel(e.entity, names), e.reason].filter(Boolean).join(' · '),
        source: 'Recorded · ' + actorLabel(e.actor) + ' · ', state: e.reverted_by ? ' · Reverted' : e.reverts ? ' · Reverses an earlier change' : '', refs: e.evidence })),
        ...p.contributions.map(c => ({ undo: null, key: c.id, at: c.ts_end ?? c.created_at, text: c.summary ?? 'Linked sessions',
          source: (c.actor === 'user' ? 'Confirmed' : 'Inferred') + ' · ' + actorLabel(c.actor) + ' · as of ', state: '', refs: c.session ? ['s:' + c.session.short_id] : [] }))].sort((a, b) => b.at.localeCompare(a.at)).map(e =>
        <Card key={e.key}><Words>{e.text}</Words><BoardTime prefix={e.source} suffix={e.state} at={e.at} />{e.refs.map(ref => <Reference key={ref} address={ref} />)}
          {e.undo && <WriteButton label="Undo change" confirm={'Undo “' + e.text + '”?'} run={() => operate({ op: 'revert_event', args: { event_id: e.undo } })} />}</Card>)}
      </>}
    </>;
  }}</Read></Page>;
}

export function SessionScreen({ params }: PluginScreenProps): ReactElement {
  const { navigation, openScreen } = useBoard();
  const [before, setBefore] = useState<number>();
  const query = useBoardQuery(boardSession, { address: params.address, before });
  return <Page><Read query={query}>{({ session: s, agent, ignored, links }) => <>
    <Words tone="title">{s.title || s.address}</Words><Words tone="muted">{s.address} · {s.machine} · {statusLabel[s.status] ?? s.status}</Words>
    <Words tone="heading">Linked projects · {links.length}</Words>
    {links.length ? <View style={row}>{links.map(p => <Action key={p.id} label={p.title} onPress={() => openScreen({ screenId: 'project', params: { id: p.id } })} />)}</View>
      : <Words tone="muted">No linked project.</Words>}
    {agent && navigation && <Action label="Open in Paseo" onPress={() => navigation.openAgent(agent)} />}
    <LinkEditor sessionKey={s.key} ignored={ignored} links={links} />
    <Words tone="heading">Session brief</Words>
    {s.card ? <Card><Words tone="muted">Inferred · {s.card_as_of_turn === null ? 'Turn unknown' : 'Through turn ' + s.card_as_of_turn}</Words>
      {Object.entries({ 'Goal': s.card.goal, 'Progress': s.card.state, 'Waiting on': s.card.waiting_on, 'Next step': s.card.next, 'Notes': s.card.note })
        .map(([label, value]) => value && <Words key={label}>{label} · {value}</Words>)}</Card> : <Words tone="muted">No session brief yet.</Words>}
    <Words tone="heading">{s.no_turn_index ? 'Earlier digests' : 'Turns'}</Words>
    {s.no_turn_index && <Words tone="muted">No turn index is available yet.</Words>}
    {s.digests.map(d => <Card key={d.id}><BoardTime prefix="Inferred as of " at={d.ts_end} /><Reference address={'digest:' + d.id} /></Card>)}
    {s.turns.map(t => <Card key={t.n}><Action label={'Turn ' + t.n + (t.in_progress ? ' · In progress' : '')} onPress={() => openAddress(openScreen, t.address)} />
      {t.user && <Words>User · {t.user}</Words>}{t.assistant && <Words>Assistant · {t.assistant}</Words>}
      <Words tone="muted">Recorded · Tool calls: {t.tool_calls} · Failures: {t.tool_failures}{t.refused ? ' · Includes refused content' : ''}</Words>
    </Card>)}
    <View style={row}>{(s.earlier > 0 || s.earlier_digests > 0) && <Action label="Earlier records" onPress={() => setBefore(s.no_turn_index ? s.digests.at(-1)!.id : s.turns[0].n)} />}
      {before !== undefined && <Action label="Back to latest" onPress={() => setBefore(undefined)} />}</View>
  </>}</Read></Page>;
}

function ItemText({ address }: { address: string }) {
  const [offset, setOffset] = useState(0);
  const query = useBoardQuery(boardItem, { address, offset });
  return <Read query={query}>{page => <><Words>{page.text}</Words>
    <View style={row}>{offset > 0 && <Action label="Back to start" onPress={() => setOffset(0)} />}
      {page.next_offset !== null && <Action label="Next page" onPress={() => setOffset(page.next_offset!)} />}</View></>}</Read>;
}
export function TurnScreen({ params }: PluginScreenProps): ReactElement {
  const [expanded, setExpanded] = useState<string>();
  const [showFull, setShowFull] = useState(!params.item);
  const query = useBoardQuery(boardTurn, { address: params.address });
  return <Page><Read query={query}>{turn => {
    const cited = turn.address + '.' + params.item?.split('.').at(-1);
    const items = showFull ? turn.items : turn.items.filter(i => i.address === cited);
    return <><Words tone="title">Turn {turn.address.split('#')[1]}</Words><Words tone="muted">Recorded · {turn.address}</Words>
    <View style={row}><Reference address={turn.address.split('#')[0]} label="Open session" />
      {params.item && <Action label={showFull ? 'Show cited item' : 'Show full turn'} onPress={() => setShowFull(!showFull)} />}</View>
    {!showFull && <Words tone={items.length ? 'muted' : 'warning'}>{items.length ? 'Cited item' : 'The cited item is unavailable in this turn.'}</Words>}
    {items.map(item => <Card key={item.address}><Words tone="heading">{item.tool?.name ?? statusLabel[item.kind] ?? item.kind}</Words>
      <Words tone="muted">{item.address}{item.refused ? ' · Digest previously refused' : ''}</Words>
      {showFull && <Words>{item.tool ? [item.tool.status, item.tool.input, item.detail].filter(Boolean).join(' · ') : item.text}</Words>}
      {showFull && (item.tool || item.cleared) && <Action label={expanded === item.address ? 'Hide source' : 'View source'} onPress={() => setExpanded(expanded === item.address ? undefined : item.address)} />}
      {(!showFull || expanded === item.address) && <ItemText key={item.address} address={item.address} />}
    </Card>)}</>;
  }}</Read></Page>;
}

export function WorkspacePanel({ workspaceId, host }: PluginWorkspacePanelProps): ReactElement {
  const directory = useWorkspace(workspaceId, workspace => workspace.directory);
  const { openScreen } = useBoard();
  const query = useBoardQuery(boardWorkspace, { directory: directory ?? '', serverId: host.id }, directory !== null);
  return <Page><Read query={query}>{projects => projects.length ? projects.map(p => <View key={p.id} style={{ gap: 10 }}>
    <ProjectBrief project={p} />
    {p.current_milestone && <Words>Current milestone · {p.current_milestone.title}</Words>}
    <Action label="Open project" onPress={() => openScreen({ screenId: 'project', params: { id: p.id } })} />
    <Words tone="heading">Open tasks · {p.open_todos.length}</Words>{p.open_todos.map(t => <LedgerEntry key={t.id} entry={t} title={t.title} status={t.status} />)}
    <Words tone="heading">Blockers · {blockingNow(p).length}</Words>{blockingNow(p).map(b => <LedgerEntry key={b.id} entry={b} title={b.text} />)}
  </View>) : <Words>No projects are linked to this workspace yet.</Words>}</Read></Page>;
}
