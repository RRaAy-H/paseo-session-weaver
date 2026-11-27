import { useRpc } from '@getpaseo/plugin/client';
import { useState, type ReactElement } from 'react';
import { View } from 'react-native';

import { boardDirectory, boardProjects, type BoardDetail } from '../shared/board.ts';
import { boardOperate } from '../shared/board-writes.ts';
import { Choices, Disclosure, WriteButton } from './board-controls.tsx';
import { Action, Read, row, useBoardQuery, Words } from './board-ui.tsx';

type Link = { id: string; title: string };
export function LinkEditor({ project, sessionKey, links = [], ignored = false }: {
  project?: BoardDetail; sessionKey?: string; links?: Link[]; ignored?: boolean;
}): ReactElement {
  return <Disclosure label={project ? 'Manage linked sessions' : 'Manage project links'}>{close =>
    <LinkForm project={project} sessionKey={sessionKey} links={links} ignored={ignored} close={close} />}</Disclosure>;
}
function LinkForm({ project, sessionKey, links, ignored, close }: {
  project?: BoardDetail; sessionKey?: string; links: Link[]; ignored: boolean; close(): void;
}): ReactElement {
  const projects = useBoardQuery(boardProjects, {}, !project);
  const directory = useBoardQuery(boardDirectory, {}, !!project);
  const [selected, setSelected] = useState('');
  const [chosenMilestone, setMilestone] = useState<string>();
  function select(id: string) {
    setSelected(id);
    setMilestone(undefined);
  }
  const operate = useRpc(boardOperate);
  const existing = project ? project.contributions.map(c => ({ id: c.session_key, title: c.session?.title || c.session_key })) : links;
  const target = project?.id ?? selected;
  const session = sessionKey ?? selected;
  const isIgnored = sessionKey ? ignored : directory.data && 'value' in directory.data && directory.data.value.find(s => s.key === selected)?.ignored;
  const isLinked = existing.some(link => link.id === selected);
  const linkedMilestone = project?.contributions.find(c => c.session_key === selected)?.milestone_id ?? '';
  const milestone = chosenMilestone ?? linkedMilestone;
  return <>
    {project ? <Read query={directory}>{sessions => <Choices label="Session" value={selected} choose={select}
      choices={sessions.map(s => ({ value: s.key, label: (s.title || s.short_id) + ' · ' + s.machine + ' · ' + s.short_id }))} />}</Read>
      : <Read query={projects}>{cards => <Choices label="Project" value={selected} choose={select}
        choices={cards.filter(p => p.stage !== 'merged').map(p => ({ value: p.id, label: p.title }))} />}</Read>}
    {project && selected && <Choices label="Link to milestone" value={milestone} choose={setMilestone}
      choices={[{ value: '', label: 'Entire project' }, ...project.milestones.map(m => ({ value: m.id, label: m.title }))]} />}
    {(!isLinked || (project && milestone !== linkedMilestone)) && <WriteButton label={isLinked ? 'Save link' : 'Link'} disabled={!selected} onSaved={close}
      run={() => operate({ op: 'link_session', args: { project: target, session, ...(project ? { milestone_id: milestone || null } : {}) } })} />}
    {isLinked && <WriteButton label="Unlink" onSaved={close} confirm="Remove the link between this project and session?"
      run={() => operate({ op: 'unlink_session', args: { project: target, session } })} />}
    {existing.length > 0 && <><Words tone="muted">Existing links</Words><View style={row}>{existing.map(link =>
      <Action key={link.id} label={link.title} onPress={() => select(link.id)} selected={selected === link.id} />)}</View></>}
    {session && <WriteButton label={isIgnored ? 'Resume tracking' : 'Ignore session'} confirm={isIgnored ? undefined : 'Stop tracking this session?'} onSaved={close}
      run={() => operate({ op: 'ignore_session', args: { session, ignored: !isIgnored } })} />}
  </>;
}
