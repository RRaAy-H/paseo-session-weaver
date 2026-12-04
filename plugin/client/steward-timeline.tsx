import { useAgent, type PluginClientContext, type PluginTimelineItemProps } from '@getpaseo/plugin/client';
import { Markdown } from '@getpaseo/plugin/client/ui';
import { z } from 'zod';

import { BaseProvider } from './base/data.ts';
import { StewardAnswer } from './steward-answer.tsx';
import { stewardCitations } from './steward-citations.ts';

const kind = 'steward-answer';
const schema = z.object({ text: z.string() });
type Links = Pick<PluginClientContext, 'openScreen' | 'openSettings'>;

function NativeAnswer({ agentId, item, host, layout, theme, links }: PluginTimelineItemProps<z.output<typeof schema>> & { links: Links }) {
  const steward = useAgent(agentId, agent => agent.labels['task-manager/role'] === 'steward');
  // 0.17 passes the agent identity to the renderer, not to the synchronous transformer.
  if (!steward) return <Markdown>{item.data.text}</Markdown>;
  const openSource: Links['openScreen'] = input => links.openScreen({
    ...input, params: { ...input.params, stewardAgentId: agentId },
  });
  return <BaseProvider value={{ host, layout, theme, ...links }}>
    <StewardAnswer text={item.data.text} openScreen={openSource} />
  </BaseProvider>;
}

export function stewardTimeline(client: PluginClientContext) {
  const links = { openScreen: client.openScreen, openSettings: client.openSettings };
  return [
    client.addTimelineRenderer({ kind, version: 1, schema, Component: props => <NativeAnswer {...props} links={links} /> }),
    client.addTimelineTransformer({
      id: 'steward-answer-sources', query: { itemType: 'assistant_message' },
      transform: ({ item, phase }) => {
        if (phase !== 'complete' || !stewardCitations(item.text).some(part => typeof part !== 'string')) return;
        return { items: [{ type: 'plugin', kind, version: 1, data: { text: item.text } }] };
      },
    }),
  ];
}
