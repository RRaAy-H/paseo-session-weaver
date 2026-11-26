import { useRpc, type PluginScreenProps } from '@getpaseo/plugin/client';
import { useMutation } from '@tanstack/react-query';
import { useRef, useState, type ReactElement } from 'react';

import { askSteward } from '../shared/models.ts';
import { Input } from './board-controls.tsx';
import { View } from 'react-native';
import { Action, Card, Page, row, Words } from './board-ui.tsx';

export function StewardScreen({ params, navigation }: PluginScreenProps): ReactElement {
  const [question, setQuestion] = useState('');
  const create = useRpc(askSteward);
  const attempt = useRef<{ question: string; key: string } | null>(null);
  const launch = useMutation({ mutationFn: () => {
    // A lost RPC reply can leave a live agent. Retrying the same form should open that agent.
    if (attempt.current?.question !== question) {
      attempt.current = { question, key: 'steward-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) };
    }
    return create({ question, projectId: params.projectId, requestKey: attempt.current.key });
  }, onSuccess: ref => { attempt.current = null; setQuestion(''); navigation?.openAgent(ref); }, retry: false });
  const suggestions = params.projectId
    ? ['What is blocking this project?', 'What changed recently?', 'What should I do next?']
    : ['Which projects need my input?', 'Summarize recent decisions.', 'What should I prioritize today?'];
  return <Page>
    <Words tone="title">Ask Steward</Words>
    <Card>
      <Words tone="heading">{params.projectTitle ?? params.projectId ?? 'All projects'}</Words>
      <Words tone="muted">Start a conversation using the latest project records and session evidence.</Words>
      <View style={row}>{suggestions.map(prompt => <Action key={prompt} label={prompt}
        selected={prompt === question} disabled={launch.isPending} onPress={() => setQuestion(prompt)} />)}</View>
      <Input label="Your question" value={question} change={setQuestion} multiline />
      <Action primary label={launch.isPending ? 'Opening Steward…' : question.trim() ? 'Ask question' : 'Get a briefing'}
        disabled={!navigation || launch.isPending} onPress={() => launch.mutate()} />
      {launch.isError && <Words tone="warning">{launch.error.message}</Words>}
    </Card>
  </Page>;
}
