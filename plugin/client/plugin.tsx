import type { PluginClientContext } from '@getpaseo/plugin/client';
import { SettingsScreen } from './settings-screen.tsx';
import { DetailNavigation } from './detail-navigation.tsx';
import { SourceScreen } from './board-source.tsx';
import { BoardScreen, openBoard } from './board.tsx';
import { ProjectScreen, SessionScreen, TurnScreen, WorkspacePanel } from './board-detail.tsx';
import { stewardTimeline } from './steward-timeline.tsx';
import { BoardSurface } from './board-ui.tsx';
import { BaseSurface } from './base/data.ts';
import { HomeSidebarRow } from './base/home.tsx';
import { registerBaseScreens } from './base/index.tsx';

export default function contribute(client: PluginClientContext) {
  const links = { openScreen: client.openScreen, openSettings: client.openSettings };
  const registrations = [
    ...stewardTimeline(client),
    ...registerBaseScreens(client),
    client.addSettingsScreen({ id: 'collection', title: 'Task Manager', icon: 'ListTodo', Component: props =>
      <SettingsScreen {...props} embedded /> }),
    client.addSidebarHeaderItem({ id: 'board', title: 'Task Manager', Component: props =>
      <BaseSurface surface={{ ...props, ...links }}><HomeSidebarRow {...props} /></BaseSurface> }),
    client.addScreen({ id: 'board', title: 'Task Manager', Component: props =>
      <BoardSurface surface={{ ...props, ...links }}><BoardScreen key={props.params.entry} stewardRequest={props.params.steward} /></BoardSurface> }),
    ...([{ id: 'project', title: 'Project', Screen: ProjectScreen }, { id: 'session', title: 'Session', Screen: SessionScreen },
      { id: 'turn', title: 'Turn', Screen: TurnScreen }, { id: 'source', title: 'Source', Screen: SourceScreen }, { id: 'settings', title: 'Settings', Screen: SettingsScreen }] as const).map(({ id, title, Screen }) =>
      client.addScreen({ id, title, Component: props => <BoardSurface surface={{ ...props, ...links }}>
        <DetailNavigation key={JSON.stringify(props.params)} origin={title} returnAgent={props.params.stewardAgentId} returnTo={id === 'settings' && props.params.from === 'catalog' ? 'catalog' : 'board'}><Screen {...props} /></DetailNavigation></BoardSurface> })),
    client.addScreen({ id: 'ask-steward', title: 'Ask Steward', Component: props =>
      <BoardSurface surface={{ ...props, ...links }}><BoardScreen stewardRequest="open" projectId={props.params.projectId}
        projectTitle={props.params.projectTitle} /></BoardSurface> }),
    client.addWorkspacePanel({ id: 'project-brief', title: 'Project Brief', icon: 'ListTodo', Component: props =>
      <BoardSurface surface={{ ...props, ...links }}><DetailNavigation key={props.workspaceId} origin="Project Brief"><WorkspacePanel {...props} /></DetailNavigation>
      </BoardSurface> }),
    client.addCommandCenterItem({ id: 'ask-steward', title: 'Ask Steward', context: 'global', icon: 'MessageCircle',
      onSelect: ({ openScreen }) => openScreen({ screenId: 'board', params: { steward: String(Date.now()) } }) }),
    client.addCommandCenterItem({ id: 'open-board', title: 'Open Task Manager (classic)', context: 'global', icon: 'Columns3',
      onSelect: ({ openScreen }) => openBoard(openScreen) }),
  ];
  return async () => { for (const remove of registrations.reverse()) await remove(); };
}
