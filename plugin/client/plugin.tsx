import type { PluginClientContext } from '@getpaseo/plugin/client';
import { SESSION_WEAVER_ICON } from './brand.ts';
import { SettingsScreen } from './settings-screen.tsx';
import { stewardTimeline } from './steward-timeline.tsx';
import { BoardSurface } from './board-ui.tsx';
import { StewardHost, StewardThreads } from './steward.tsx';
import { BaseSurface } from './base/data.ts';
import { HomeSidebarRow } from './base/home.tsx';
import { registerBaseScreens } from './base/index.tsx';
import { WorkspacePanel } from './base/workspace.tsx';

export default function contribute(client: PluginClientContext) {
  const links = { openScreen: client.openScreen, openSettings: client.openSettings };
  const registrations = [
    ...stewardTimeline(client),
    ...registerBaseScreens(client),
    client.addSettingsScreen({ id: 'collection', title: 'Session Weaver', icon: SESSION_WEAVER_ICON, Component: props =>
      <SettingsScreen {...props} embedded /> }),
    client.addSidebarHeaderItem({ id: 'board', title: 'Session Weaver', Component: props =>
      <BaseSurface surface={{ ...props, ...links }}><HomeSidebarRow {...props} /></BaseSurface> }),
    client.addWorkspacePanel({ id: 'project-brief', title: 'Project Brief', icon: SESSION_WEAVER_ICON, Component: props => {
      const surface = { ...props, ...links };
      return <BaseSurface surface={surface}><BoardSurface surface={surface}><StewardThreads>
        <StewardHost active openSource={client.openScreen}><WorkspacePanel {...props} /></StewardHost>
      </StewardThreads></BoardSurface></BaseSurface>;
    } }),
  ];
  return async () => { for (const remove of registrations.reverse()) await remove(); };
}
