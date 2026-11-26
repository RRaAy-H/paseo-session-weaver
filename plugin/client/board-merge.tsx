import { useRpc } from '@getpaseo/plugin/client';
import { useMutation } from '@tanstack/react-query';
import { useState, type ReactElement } from 'react';
import { View } from 'react-native';

import { boardProjects, type BoardDetail } from '../shared/board.ts';
import { boardApplyMerge, boardMergePreview, boardPreview } from '../shared/board-writes.ts';
import { Choices, Disclosure, WriteButton } from './board-controls.tsx';
import { Action, BoardTime, Card, row, useBoardQuery, Words } from './board-ui.tsx';

const labels = { title: 'Title', summary: 'Summary', why: 'Purpose', done_criteria: 'Success criteria' } as const;
const coverageLabels: Record<string, string> = { read: 'Read', partial: 'Partially read', ignored: 'Ignored', refused: 'Refused', empty: 'No source text' };
const linkLabels: Record<string, string> = { add: 'Add', keep: 'Keep', restore: 'Restore', restore_vetoed: 'Restore removed link' };

export function MergeEditor({ project }: { project: BoardDetail }): ReactElement {
  const [id, setId] = useState('');
  return <Disclosure label="Merge projects">{close => <MergeForm project={project} id={id} setId={setId} close={close} />}</Disclosure>;
}
function MergeForm({ project, id, setId, close }: { project: BoardDetail; id: string; setId(id: string): void; close(): void }): ReactElement {
  const projects = useBoardQuery(boardProjects, {});
  const [target, setTarget] = useState('');
  const [partial, setPartial] = useState(false);
  const [sessions, setSessions] = useState<string[]>([]);
  const [overwrite, setOverwrite] = useState<string[]>([]);
  const start = useRpc(boardPreview);
  const build = useMutation({ mutationFn: async () => {
    const preview = await start({ source: project.id, target, ...(partial ? { sessions } : {}) });
    if (preview.status === 'rejected') throw new Error(preview.message);
    return preview;
  },
    onSuccess: preview => { setId(preview.id); setOverwrite([]); }, retry: false });
  const query = useBoardQuery(boardMergePreview, { id }, !!id);
  const apply = useRpc(boardApplyMerge);
  if (!id) {
    if (projects.isError) return <Words tone="warning">{projects.error.message}</Words>;
    if (!projects.data) return <Words>Loading projects…</Words>;
    if ('reason' in projects.data) return <Words tone="warning">{projects.data.reason}</Words>;
    return <>
      <Choices label="Destination project" value={target} choose={setTarget} choices={projects.data.value.filter(p => p.id !== project.id && p.stage !== 'merged')
        .map(p => ({ value: p.id, label: p.title }))} />
      <View style={row}><Action label="Entire project" selected={!partial} onPress={() => setPartial(false)} />
        <Action label="Selected sessions" selected={partial} onPress={() => setPartial(true)} /></View>
      {partial && <View style={row}>{project.contributions.map(c => <Action key={c.id} label={c.session?.title || c.session_key}
        selected={sessions.includes(c.session_key)} onPress={() => setSessions(previous => previous.includes(c.session_key)
          ? previous.filter(key => key !== c.session_key) : [...previous, c.session_key])} />)}</View>}
      <Action label={build.isPending ? 'Preparing preview…' : 'Preview merge'} disabled={!target || (partial && !sessions.length) || build.isPending}
        onPress={() => build.mutate()} />
      {build.isError && <Words tone="warning">{build.error.message}</Words>}
    </>;
  }
  if (query.isError) return <><Words tone="warning">{query.error.message}</Words><Action label="Back to selection" onPress={() => setId('')} /></>;
  const preview = query.data;
  if (!preview || preview.status === 'generating') return <Words>Reading evidence and preparing preview…</Words>;
  return <><Words tone="heading">{preview.source.title} → {preview.target.title}</Words>
    {preview.error && <Words tone="warning">{preview.error}</Words>}
    {preview.stale && <Words tone="warning">The evidence changed. Generate a new preview.</Words>}
    {preview.draft && <Card><BoardTime prefix="Inferred as of " at={preview.created_at} />
      {(Object.keys(labels) as (keyof typeof labels)[]).map(field => <Words key={field}>{labels[field]} · {preview.draft![field]}</Words>)}
      {preview.draft.title_change_reason && <Words>Reason for rename · {preview.draft.title_change_reason}</Words>}
      {preview.draft.unknowns.map((unknown, i) => <Words key={i}>Needs verification · {unknown}</Words>)}
      {preview.draft.evidence.map((e, i) => <Words key={i} tone="muted">{e.field} · {e.chunk_ids.map(n => 'chunk:' + n).join(', ')}</Words>)}
    </Card>}
    {preview.coverage?.sessions.map(s => <Words key={s.session_key} tone="muted">{preview.session_labels[s.session_key]} · {coverageLabels[s.status]} · {s.chunks_read}/{s.chunks_total} chunks{s.truncated_chunks > 0 && ' · Truncated · ' + s.truncated_chunks}{s.excerpted_chunks > 0 && ' · Excerpted · ' + s.excerpted_chunks}</Words>)}
    {preview.changes && <>
      <Words>{preview.changes.source_merged ? 'The source project will be marked as merged.' : 'Selected sessions will move to the destination. The source project stays open.'}</Words>
      {preview.changes.links.map(link => <Words key={link.session}>{preview.session_labels[link.session]} · Destination link · {linkLabels[link.target]}</Words>)}
      {preview.changes.fields.map(f => <Card key={f.field}><Words>{labels[f.field]} · {f.before || 'Empty'} → {f.after}</Words>
        {f.locked && <Action label={'Allow overwrite of locked field · ' + labels[f.field]} selected={overwrite.includes(f.field)}
          onPress={() => setOverwrite(previous => previous.includes(f.field) ? previous.filter(k => k !== f.field) : [...previous, f.field])} />}</Card>)}
      <WriteButton label="Apply merge" confirm={'Apply the preview to “' + preview.target.title + '”?'}
        run={() => apply({ id, overwrite_locked: overwrite })} onSaved={() => { setId(''); close(); }} />
    </>}
    {preview.status === 'applied' && <Words>This preview has been applied.</Words>}
    <Action label="Change selection" onPress={() => setId('')} />
  </>;
}
