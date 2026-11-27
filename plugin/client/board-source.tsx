import type { PluginScreenProps } from '@getpaseo/plugin/client';
import type { ReactElement } from 'react';
import { View } from 'react-native';

import { boardEvidence } from '../shared/board.ts';
import { Reference } from './board-reference.tsx';
import { BoardTime, Card, Page, Read, useBoardQuery, Words } from './board-ui.tsx';
import { actorLabel, opLabel } from './labels.ts';

const kindLabel = { task: 'Task', milestone: 'Milestone', blocker: 'Blocker', decision: 'Decision', question: 'Question',
  event: 'Project change', chunk: 'Source excerpt', digest: 'Session digest', turn: 'Turn' };
const digestSections = { decisions: 'Decisions', progress: 'Progress', todos_added: 'New tasks', todos_done: 'Completed tasks', blockers: 'Blockers' } as const;
const statusLabel: Record<string, string> = { todo: 'To do', doing: 'In progress', done: 'Done', open: 'Open', cleared: 'Cleared',
  pending: 'Pending', answered: 'Answered', withdrawn: 'Withdrawn', expired: 'Expired' };

export function SourceScreen({ params }: PluginScreenProps): ReactElement {
  const address = params.address;
  const source = useBoardQuery(boardEvidence, { ref: address });
  return <Page><Read query={source}>{entry => {
    if (!entry) return <Card><Words tone="heading">Source unavailable</Words><Words tone="muted">{address}</Words></Card>;
    const session = entry.session;
    const digest = 'digest' in entry ? entry.digest : null;
    const sections = digest ? (Object.keys(digestSections) as (keyof typeof digestSections)[])
      .filter(key => digest[key]?.length) : [];
    return <>
      <Words tone="muted">{kindLabel[entry.kind]} · {address}</Words>
      {'text' in entry ? <>
        <Words tone="title">{entry.kind === 'event' ? opLabel(entry.text, 'Project change') : entry.text}</Words>
        {entry.status && <Words>{statusLabel[entry.status] ?? entry.status}</Words>}
        {entry.detail && <Words>{entry.detail}</Words>}
        <BoardTime prefix={'Recorded · ' + actorLabel(entry.actor) + ' · '} at={entry.at} />
        {entry.checked_at && <BoardTime prefix="Verified · " at={entry.checked_at} />}
        {entry.project_id && <Reference address={entry.project_id} label={'Project · ' + (entry.project_title || entry.project_id)} />}
        {entry.evidence.length > 0 && <><Words tone="heading">Related records</Words>
          {entry.evidence.map(ref => <Reference key={ref} address={ref} />)}</>}
      </> : <>
        <Words tone="title">{kindLabel[entry.kind]}</Words>
        <BoardTime prefix={entry.kind === 'digest' ? 'Inferred · ' : 'Recorded · '} at={entry.ts_end} />
        {entry.cited_lines !== undefined && <Card><Words tone="heading">Cited lines · {address.split('#')[1]}</Words>
          <Words>{entry.cited_lines ?? 'These lines are unavailable in the recorded excerpt.'}</Words></Card>}
        {entry.digest?.topics?.map((topic, index) => <Card key={index}><Words tone="heading">{topic.label}</Words><Words>{topic.summary}</Words></Card>)}
        {sections.map(key => <Card key={key}><Words tone="heading">{digestSections[key]}</Words>
          {digest?.[key]?.map((point, i) => {
            const refs = typeof point === 'string' ? [] : [...new Set([...(point.quote_ref ? [point.quote_ref] : []),
              ...(session ? (point.turns ?? []).map(turn => 's:' + session.short_id + '#' + turn) : [])])];
            return <View key={i} style={{ gap: 4 }}><Words>{typeof point === 'string' ? point : point.text}</Words>
              {refs.map(ref => <Reference key={ref} address={ref} />)}</View>;
          })}
        </Card>)}
        {entry.chunks.map(chunk => <Card key={chunk.id}>
          {entry.kind === 'digest' && <Reference address={'chunk:' + chunk.id} label={'Source excerpt · ' + chunk.id} />}
          <Words>{chunk.text || 'No excerpt text is available.'}{chunk.truncated ? '…' : ''}</Words>
        </Card>)}
        {!entry.chunks.length && !entry.digest?.topics?.length && !sections.length && <Words tone="muted">No source text is available.</Words>}
      </>}
      {session && <Reference address={'s:' + session.short_id} label={'Session · ' + (session.title || session.short_id)} />}
    </>;
  }}</Read></Page>;
}
