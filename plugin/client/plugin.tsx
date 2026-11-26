import type { PluginClientContext } from '@getpaseo/plugin/client';
import { SettingsEntry, SettingsScreen } from './settings-screen.tsx';
import { DetailNavigation } from './detail-navigation.tsx';
import { StewardHost } from './steward.tsx';
import { BoardScreen, BoardSidebar, openBoard } from './board.tsx';
import { ProjectScreen, SessionScreen, TurnScreen, WorkspacePanel } from './board-detail.tsx';
import { BoardSurface } from './board-ui.tsx';

export default function contribute(client: PluginClientContext) {
  const links = { openScreen: client.openScreen, openSettings: client.openSettings };
  const registrations = [
    client.addSettingsScreen({ id: 'collection', title: 'Task Manager', icon: 'ListTodo', Component: props =>
      <SettingsEntry theme={props.theme} onOpen={() => client.openScreen({ screenId: 'settings', params: { from: 'catalog' } })} /> }),
    client.addSidebarHeaderItem({ id: 'board', title: 'Task Manager', Component: props =>
      <BoardSurface surface={{ ...props, ...links }}><BoardSidebar {...props} /></BoardSurface> }),
    client.addScreen({ id: 'board', title: 'Task Manager', Component: props =>
      <BoardSurface surface={{ ...props, ...links }}><BoardScreen key={props.params.entry} stewardRequest={props.params.steward} /></BoardSurface> }),
    ...([{ id: 'project', title: 'Project', Screen: ProjectScreen }, { id: 'session', title: 'Session', Screen: SessionScreen },
      { id: 'turn', title: 'Turn', Screen: TurnScreen }, { id: 'settings', title: 'Settings', Screen: SettingsScreen }] as const).map(({ id, title, Screen }) =>
      client.addScreen({ id, title, Component: props => <BoardSurface surface={{ ...props, ...links }}>
        <StewardHost key={JSON.stringify(props.params)}><DetailNavigation origin={title} returnTo={id === 'settings' && props.params.from === 'catalog' ? 'catalog' : 'board'}><Screen {...props} /></DetailNavigation></StewardHost></BoardSurface> })),
    client.addScreen({ id: 'ask-steward', title: 'Ask Steward', Component: props =>
      <BoardSurface surface={{ ...props, ...links }}><BoardScreen stewardRequest="open" projectId={props.params.projectId}
        projectTitle={props.params.projectTitle} /></BoardSurface> }),
    client.addWorkspacePanel({ id: 'project-brief', title: 'Project Brief', icon: 'ListTodo', Component: props =>
      <BoardSurface surface={{ ...props, ...links }}><StewardHost key={props.workspaceId}>
        <DetailNavigation origin="Project Brief"><WorkspacePanel {...props} /></DetailNavigation>
      </StewardHost></BoardSurface> }),
    client.addCommandCenterItem({ id: 'ask-steward', title: 'Ask Steward', context: 'global', icon: 'MessageCircle',
      onSelect: ({ openScreen }) => openScreen({ screenId: 'board', params: { steward: String(Date.now()) } }) }),
    client.addCommandCenterItem({ id: 'open-board', title: 'Open Task Manager', context: 'global', icon: 'Columns3',
      onSelect: ({ openScreen }) => openBoard(openScreen) }),
  ];
  return async () => { for (const remove of registrations.reverse()) await remove(); };
}
