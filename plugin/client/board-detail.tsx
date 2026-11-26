import { useRpc, useWorkspace, type PluginScreenProps, type PluginWorkspacePanelProps } from '@getpaseo/plugin/client';
import { useState, type ReactElement, type ReactNode } from 'react';
import { View } from 'react-native';

import { entityNames } from '../../src/shared/operation-labels.ts';
import { actorLabel, entityLabel, opLabel, stageLabels } from './labels.ts';
import { boardEvidence, boardItem, boardProject, boardSession, boardTurn, boardWorkspace, type BoardProjectCard } from '../shared/board.ts';
import { boardOperate } from '../shared/board-writes.ts';
import { ItemEditor, ProjectEditor, QuestionActions, StageEditor, WriteButton } from './board-controls.tsx';
import { useOpenSteward } from './steward.tsx';
import { LinkEditor } from './board-links.tsx';
import { MergeEditor } from './board-merge.tsx';
import { Action, BoardTime, Card, openAddress, Page, Provenance, Read, Tabs, row, useBoard, useBoardQuery, Words } from './board-ui.tsx';

function Reference({ address }: { address: string }) {
  const { openScreen } = useBoard();
  const [isOpen, setOpen] = useState(false);
  const evidence = useBoardQuery(boardEvidence, { ref: address }, isOpen);
  return <View style={{ gap: 6 }}><Action label={address.startsWith('event:') ? 'View change' : address.startsWith('question:') ? 'View question' : address} onPress={() => address.startsWith('s:') ? openAddress(openScreen, address) : setOpen(!isOpen)} />
    {isOpen && <Read query={evidence}>{source => !source ? <Words tone="muted">Evidence unavailable</Words> : 'text' in source ? <Card>
      <Words>{source.kind === 'event' ? opLabel(source.text, 'Project update') : source.text}</Words>{source.detail && <Words>{source.detail}</Words>}<BoardTime prefix="Recorded · " at={source.at} />
      {source.project_id && <Action label="Open source project" onPress={() => openAddress(openScreen, source.project_id!)} />}
    </Card> : <Card>
      {source.digest?.topics?.map((t, index) => <Words key={index}>{t.label} · {t.summary}</Words>)}
      <BoardTime prefix={(source.digest ? 'Inferred' : 'Recorded') + ' · as of '} at={source.ts_end} />
      {source.chunks.map(c => <Words key={c.id}>{c.text}{c.truncated ? '…' : ''}</Words>)}
      {source.session && <Action label="Open source session" onPress={() => openAddress(openScreen, 's:' + source.session!.short_id)} />}
    </Card>}</Read>}
  </View>;
}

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

export function ProjectScreen({ params }: PluginScreenProps): ReactElement {
  const ask = useOpenSteward();
  const operate = useRpc(boardOperate);
  const sections = ['Work', 'Sessions', 'History', 'Manage'] as const;
  const [section, setSection] = useState<typeof sections[number]>('Work');
  const project = useBoardQuery(boardProject, { id: params.id });
  const { openScreen } = useBoard();
  return <Page><Read query={project}>{p => {
    if (!p) return <Words>Project not found.</Words>;
    const names = entityNames([], p);
    const sessions = new Map(p.contributions.flatMap(c => c.session ? [[c.session.short_id, c.session] as const] : []));
    return <>
      <ProjectBrief project={p} showFields={section === 'Work'} action={<Action label="Ask Steward" primary onPress={() => ask({ projectId: p.id, projectTitle: p.title })} />}>
        <Tabs options={sections} value={section} change={setSection} />
      </ProjectBrief>
      {section === 'Manage' && <><ProjectEditor project={p} /><StageEditor project={p} />{p.stage !== 'merged' && <MergeEditor project={p} />}</>}
      {section === 'Work' && <>
        <Words tone="heading">Needs your input · {p.pending_questions.length + p.open_blockers.filter(b => b.kind === 'user').length}</Words>
        {p.pending_questions.map(q => <Card key={q.id}><Words>{q.prompt}</Words>{q.context && <Words>{q.context}</Words>}
          <Provenance actor={q.created_by} at={q.created_at} />{q.evidence.map(ref => <Reference key={ref} address={ref} />)}<QuestionActions question={q} project={p} /></Card>)}
        {p.open_blockers.filter(b => b.kind === 'user').map(b => <LedgerEntry key={b.id} entry={b} title={b.text} />)}
        <Words tone="heading">Milestones · {p.milestones.length}</Words>
        <ItemEditor project={p} kind="milestone" />
        {p.milestones.map(m => <LedgerEntry key={m.id} entry={m} title={m.title} status={m.status}>
          <ItemEditor project={p} kind="milestone" item={m} /></LedgerEntry>)}
        <Words tone="heading">Tasks · {p.todos.length}</Words><ItemEditor project={p} kind="todo" />
        {p.todos.map(t => <LedgerEntry key={t.id} entry={t} title={t.title} status={t.status}>
          <ItemEditor project={p} kind="todo" item={t} /></LedgerEntry>)}
        <Words tone="heading">Decisions · {p.decisions.length}</Words><ItemEditor project={p} kind="decision" />
        {p.decisions.map(d => <LedgerEntry key={d.id} entry={d} title={d.text} evidence={d.evidence}>
          <ItemEditor project={p} kind="decision" item={d} /></LedgerEntry>)}
        <Words tone="heading">Blockers · {p.blockers.length}</Words><ItemEditor project={p} kind="blocker" />
        {p.blockers.map(b => <LedgerEntry key={b.id} entry={b} title={b.text} status={b.status}>
          <ItemEditor project={p} kind="blocker" item={b} /></LedgerEntry>)}
      </>}
      {section === 'Sessions' && <><Words tone="heading">Linked sessions · {sessions.size}</Words><LinkEditor project={p} />{[...sessions.values()].map(s => <Card key={s.short_id}>
        <Action label={s.title || s.short_id} onPress={() => openAddress(openScreen, 's:' + s.short_id)} /><Words tone="muted">{s.machine} · {statusLabel[s.effective_status] ?? s.effective_status}</Words>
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
    <Words tone="title">{s.title || s.address}</Words><Words tone="muted">{s.address} · {s.machine} · {statusLabel[s.status] ?? s.status} · {s.projects.join(', ') || 'No linked project'}</Words>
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
  const [expanded, setExpanded] = useState<string | undefined>(params.item);
  const query = useBoardQuery(boardTurn, { address: params.address });
  return <Page><Read query={query}>{turn => <><Words tone="title">Turn {turn.address.split('#')[1]}</Words><Words tone="muted">Recorded · {turn.address}</Words>
    {turn.items.map(item => <Card key={item.address}><Words tone="heading">{item.tool?.name ?? statusLabel[item.kind] ?? item.kind}</Words>
      <Words tone="muted">{item.address}{item.refused ? ' · Digest previously refused' : ''}</Words>
      <Words>{item.tool ? [item.tool.status, item.tool.input, item.detail].filter(Boolean).join(' · ') : item.text}</Words>
      {(item.tool || item.cleared) && <Action label={expanded === item.address ? 'Hide source' : 'View tool source'} onPress={() => setExpanded(expanded === item.address ? undefined : item.address)} />}
      {expanded === item.address && <ItemText key={item.address} address={item.address} />}
    </Card>)}</>}</Read></Page>;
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
    <Words tone="heading">Blockers · {p.open_blockers.length}</Words>{p.open_blockers.map(b => <LedgerEntry key={b.id} entry={b} title={b.text} />)}
  </View>) : <Words>No projects are linked to this workspace yet.</Words>}</Read></Page>;
}
