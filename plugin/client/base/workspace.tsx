import { useWorkspace, type PluginWorkspacePanelProps } from '@getpaseo/plugin/client';
import type { ReactElement } from 'react';
import { ScrollView, View } from 'react-native';

import { baseWorkspace } from '../../shared/base.ts';
import { useOpenSteward } from '../steward.tsx';

import { projectRoute } from './address.ts';
import { useBase, useBaseQuery, useNow } from './data.ts';
import { ago } from './layout.ts';
import { Box, Button, HEALTH_LABELS, HealthBar, Loaded, PriorityTag, SESSION_STATES, SessionMarks, Spacer, TemplateLabel, ToneChip, Txt } from './ui.tsx';

const LANGUAGE = 'en' as const;

/** The workspace's Project Brief panel: each open project linked to this workspace, in the new base's language. */
export function WorkspacePanel({ workspaceId, host }: Pick<PluginWorkspacePanelProps, 'workspaceId' | 'host'>): ReactElement {
  const directory = useWorkspace(workspaceId, (workspace) => workspace.directory);
  const { openScreen, theme: { colors } } = useBase();
  const openSteward = useOpenSteward();
  const now = useNow();
  const query = useBaseQuery(baseWorkspace, { directory: directory ?? '', serverId: host.id, language: LANGUAGE }, directory !== null);
  return <ScrollView style={{ flex: 1, backgroundColor: colors.surface0 }} contentContainerStyle={{ padding: 12, gap: 12 }}>
    <Loaded query={query}>{(projects) => projects.length === 0
      ? <Txt tone="muted">No open projects are linked to this workspace yet.</Txt>
      : projects.map((line) => {
          const hasSessions = SESSION_STATES.some((state) => line.sessions[state] > 0);
          return <Box key={line.project_id}>
            <View style={{ padding: 12, gap: 8 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <HealthBar health={line.health} />
                <Txt isBold lines={2} style={{ flex: 1, minWidth: 120 }}>{line.title}</Txt>
                <Txt size="small" tone="muted">{ago(line.last_activity_at, now)}</Txt>
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                {line.template && <TemplateLabel template={line.template} />}
                {line.area && <ToneChip label={line.area} />}
                {line.priority && <PriorityTag priority={line.priority} />}
                <Txt size="small" tone="muted">{HEALTH_LABELS[line.health]}</Txt>
              </View>
              {line.position && <Txt size="row" isBold>{line.position}</Txt>}
              {line.sentence && <Txt size="row">{line.sentence}</Txt>}
              {line.next_step && <Txt size="row" tone="muted">Next · {line.next_step}</Txt>}
              {hasSessions && <SessionMarks counts={line.sessions} />}
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 2 }}>
                <Button label="Open project" kind="line" size="small" onPress={() => openScreen(projectRoute(line.project_id))} />
                <Button label="Ask Steward" kind="plain" size="small" onPress={() => openSteward({ projectId: line.project_id, projectTitle: line.title })} />
                <Spacer />
              </View>
            </View>
          </Box>;
        })}</Loaded>
  </ScrollView>;
}
